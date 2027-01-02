import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession, requireSessionEvenLocked } from "./lib/access";
import { makeTask } from "./lib/onboardingCatalog";
import type { ResourceFile } from "./lib/resources";
import {
  person,
  saveDocument,
  saveDocumentVersion,
  setup,
  type T,
} from "./testing.setup";

/** Starting a video task, and which version its person does. */

vi.mock("./lib/access", { spy: true });

const NOT_OPEN = "That task is not open for you.";
const UPDATED = "This video was just updated. Try again in a minute.";
const TELL_HR = "This video can't be started yet. Tell HR.";
const PLAY_LATER = "Start this task before you play its video.";
const REASONS = [
  "notMp4",
  "unsupported",
  "damaged",
  "unclear",
  "tooShort",
  "tooLong",
  "tooLarge",
  "overLimit",
  "empty",
  "missing",
  "changed",
  "changedWhileReading",
  "notSetUp",
  "timeout",
  "badAnswer",
  "noResult",
] as const;

type Person = Awaited<ReturnType<typeof person>>;
type AssignmentId = Id<"onboardingAssignments">;
type VersionId = Id<"onboardingVersions">;
type FileRow = Omit<Doc<"onboardingFiles">, "_id" | "_creationTime" | "key">;
type Part = "file" | "captions" | "cover";

let t: T;
let hr: Person;
let worker: Person;
beforeEach(async () => {
  // The reads that a save plans stay planned: `readAll` says what was read.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  t = setup();
  hr = await person(t, "hr");
  worker = await person(t, "employee");
});
afterEach(() => {
  vi.useRealTimers();
});

const later = (ms = 1000) => vi.setSystemTime(Date.now() + ms);

const FORM = {
  name: "Clocking in",
  description: "",
  topic: "Time clock" as const,
  credit: "",
  roles: [],
  people: [],
};

async function upload(what: ResourceFile) {
  const { token } = hr;
  const id = await t.mutation(api.resources.startUpload, {
    token,
    what,
    size: 9,
  });
  await t.mutation(api.resources.finishUpload, { token, id });
  return id;
}

/** The newest version of all. */
const newest = () =>
  t.run(async (ctx) => {
    const version = await ctx.db
      .query("onboardingVersions")
      .order("desc")
      .first();
    return version as Doc<"onboardingVersions">;
  });

/** A video saved in Resources, with the version that made. */
async function newVideo(parts: Part[] = ["file"]) {
  const id = await t.mutation(api.resources.create, {
    token: hr.token,
    kind: "video",
    ...FORM,
    file: await upload("video"),
    captions: parts.includes("captions") ? await upload("captions") : undefined,
    cover: parts.includes("cover") ? await upload("cover") : undefined,
    seconds: 57,
  });
  return { id, version: await newest() };
}

/** Saves the video a moment later with another name and other files, and gives
 * the version that made. */
async function update(id: Id<"resources">, parts: Part[] = ["file"]) {
  const { token } = hr;
  const page = await t.query(api.resources.get, { token, id });
  later();
  await t.mutation(api.resources.update, {
    token,
    id,
    seen: page?.manage?.updatedAt ?? 0,
    ...FORM,
    name: "Clocking in and out",
    file: await upload("video"),
    captions: parts.includes("captions") ? await upload("captions") : undefined,
    cover: parts.includes("cover") ? await upload("cover") : undefined,
    seconds: 80,
  });
  return newest();
}

/** Gives the video another name and keeps its files, and gives the version that
 * made. */
async function rename(id: Id<"resources">, name: string) {
  const { token } = hr;
  const page = await t.query(api.resources.get, { token, id });
  later();
  await t.mutation(api.resources.update, {
    token,
    id,
    seen: page?.manage?.updatedAt ?? 0,
    ...FORM,
    name,
  });
  return newest();
}

const READY: FileRow = {
  state: "ready",
  etag: "0123456789abcdef",
  size: 424_242,
  lengthMs: 61_000,
  readAt: 1,
};

/** Saves what was read of a file, over what was there. */
const readFile = (key: string, row: FileRow = READY) =>
  t.run(async (ctx) => {
    const old = await ctx.db
      .query("onboardingFiles")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (old) await ctx.db.delete(old._id);
    await ctx.db.insert("onboardingFiles", { key, ...row });
  });

/** All files of a version are read, except where `rows` says something else.
 * With null there is no row. */
async function readAll(
  version: Doc<"onboardingVersions">,
  rows: Partial<Record<Part, FileRow | null>> = {},
) {
  const { lengthMs: _, ...other } = READY;
  for (const part of ["file", "captions", "cover"] as const) {
    const key = version[part]?.key;
    const row = rows[part] ?? (part === "file" ? READY : other);
    if (key && rows[part] !== null) await readFile(key, row);
  }
}

/** Puts a version on somebody's list. */
const give = (
  { taskId, _id }: Doc<"onboardingVersions">,
  fields: Partial<Doc<"onboardingAssignments">> = {},
): Promise<AssignmentId> =>
  t.run(async (ctx) => {
    const userId = fields.userId ?? worker.id;
    const assignmentId = await ctx.db.insert("onboardingAssignments", {
      userId,
      taskId,
      versionId: _id,
      kind: "video",
      order: 1,
      assignedBy: hr.id,
      assignedAt: 1,
      state: "open",
      ...fields,
    });
    await ctx.db.insert("auditLog", {
      at: 1,
      actorId: hr.id,
      action: "onboarding.assigned",
      targetId: userId,
      after: { assignmentId, taskId, versionId: _id },
    });
    return assignmentId;
  });

const watched = (assignmentId: AssignmentId, furthestMs: number) =>
  t.run((ctx) =>
    ctx.db.insert("onboardingWatches", {
      assignmentId,
      userId: worker.id,
      playing: false,
      furthestMs,
      play: 1,
      report: 1,
      positionMs: furthestMs,
      reportedAt: 1,
    }),
  );

const start = (assignmentId: AssignmentId, { token } = worker) =>
  t.mutation(api.onboarding.start, { token, assignmentId });
const play = (assignmentId: AssignmentId, { token } = worker) =>
  t.mutation(api.onboardingVideos.start, { token, assignmentId });
const mine = async ({ token } = worker) =>
  (await t.query(api.onboarding.mine, { token })).tasks;

/** Everything a start could write. */
const stored = () =>
  t.run(async (ctx) => ({
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    watches: await ctx.db.query("onboardingWatches").collect(),
    files: await ctx.db.query("onboardingFiles").collect(),
    audit: await ctx.db.query("auditLog").collect(),
    scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
  }));

/** Refused with exactly this, and nothing is written or scheduled. */
async function refused(call: () => Promise<unknown>, message: string) {
  const before = await stored();
  await expect(call()).rejects.toMatchObject({ data: message });
  expect(await stored()).toEqual(before);
}

describe("the version a person does", () => {
  test("their first start takes the version of now, and saves it with the server's time and one audit row", async () => {
    const { id, version } = await newVideo();
    const assignmentId = await give(version);
    const second = await update(id);
    await readAll(second);
    const before = await stored();
    later();

    expect(await start(assignmentId)).toEqual({ versionId: second._id });
    const after = await stored();
    expect(after).toEqual({
      ...before,
      assignments: [
        {
          ...before.assignments[0],
          versionId: second._id,
          startedAt: Date.now(),
        },
      ],
      audit: [
        ...before.audit,
        {
          _id: expect.any(String),
          _creationTime: expect.any(Number),
          at: Date.now(),
          actorId: worker.id,
          action: "onboarding.started",
          targetId: worker.id,
          after: {
            assignmentId,
            taskId: version.taskId,
            versionId: second._id,
          },
        },
      ],
    });
  });

  test("a later start gives the same version and changes nothing, also after an update", async () => {
    const { id, version } = await newVideo();
    await readAll(version);
    const assignmentId = await give(version);
    await start(assignmentId);
    const before = await stored();
    await readAll(await update(id));
    const updated = await stored();

    expect(await start(assignmentId)).toEqual({ versionId: version._id });
    expect(await stored()).toEqual(updated);
    expect(updated.assignments).toEqual(before.assignments);
    expect(updated.audit).toEqual(expect.arrayContaining(before.audit));
  });

  test("an update after finishing opens nothing again", async () => {
    const { id, version } = await newVideo();
    await readAll(version, { file: { ...READY, lengthMs: 30_000 } });
    const assignmentId = await give(version);
    await start(assignmentId);
    const { play: number } = await play(assignmentId);
    later(30_000);
    await t.mutation(api.onboardingVideos.report, {
      token: worker.token,
      assignmentId,
      play: number,
      report: 1,
      positionMs: 30_000,
    });
    const { assignments } = await stored();
    expect(assignments[0]?.state).toBe("done");

    await readAll(await update(id));
    expect((await stored()).assignments).toEqual(assignments);
    expect(await mine()).toMatchObject([
      { state: "done", title: "Clocking in", seconds: 30 },
    ]);
    await refused(() => start(assignmentId), NOT_OPEN);
  });

  test("a video that was waived before its start keeps the version it was given with", async () => {
    const { id, version } = await newVideo();
    const assignmentId = await give(version, {
      state: "waived",
      ended: { by: hr.id, at: 2, reason: "Example reason" },
    });
    await readAll(await update(id));

    expect(await mine()).toMatchObject([
      { state: "waived", title: "Clocking in", seconds: 57 },
    ]);
    await refused(() => start(assignmentId), NOT_OPEN);
  });

  test("a new video and new captions come from one version, before and after the start", async () => {
    const both: Part[] = ["file", "captions"];
    const { id, version } = await newVideo(both);
    const assignmentId = await give(version);
    const second = await update(id, both);
    await readAll(second);
    const parts = async () => {
      const { versionId } = await start(assignmentId);
      const row = await t.run((ctx) => ctx.db.get(versionId));
      return [row?.file.key, row?.captions?.key];
    };
    expect(second.file.key).not.toBe(version.file.key);
    expect(second.captions?.key).not.toBe(version.captions?.key);
    expect(await parts()).toEqual([second.file.key, second.captions?.key]);
    await readAll(await update(id, both));
    expect(await parts()).toEqual([second.file.key, second.captions?.key]);
  });

  test.each([0, 20_000])(
    "a video already watched to %i ms, without a start time, stays on its version",
    async (furthestMs) => {
      const { id, version } = await newVideo();
      const assignmentId = await give(version);
      await watched(assignmentId, furthestMs);
      const shown = await mine();
      expect(shown).toMatchObject([{ title: "Clocking in", seconds: 57 }]);
      await readAll(await update(id));
      const before = await stored();

      expect(await start(assignmentId)).toEqual({ versionId: version._id });
      expect(await stored()).toEqual(before);
      expect(await mine()).toEqual(shown);
      expect(await play(assignmentId)).toMatchObject({ play: 2 });
    },
  );

  test("a retired task that is still open starts the newest version", async () => {
    const { id, version } = await newVideo();
    const assignmentId = await give(version);
    const second = await update(id);
    await readAll(second);
    await t.mutation(api.onboarding.retireTask, {
      token: hr.token,
      taskId: version.taskId,
    });
    expect(await start(assignmentId)).toEqual({ versionId: second._id });
  });

  test("once the video is deleted, a started task goes on and one that isn't started is refused", async () => {
    const { id, version } = await newVideo();
    await readAll(version);
    const other = await person(t, "owner");
    const started = await give(version);
    const fresh = await give(version, { userId: hr.id });
    const retired = await give(version, { userId: other.id });
    await start(started);
    await t.run((ctx) => ctx.db.patch(version.taskId, { active: false }));
    // Stopping the task alone refuses nothing.
    expect(await start(retired, other)).toEqual({ versionId: version._id });
    await t.run((ctx) => ctx.db.delete(id));

    await refused(() => start(fresh, hr), NOT_OPEN);
    expect(await start(started)).toEqual({ versionId: version._id });
    expect(await play(started)).toMatchObject({ lengthMs: READY.lengthMs });
    const ask = { token: worker.token, id: started, part: "file" };
    expect(await t.mutation(api.onboardingOpenFile.openFile, ask)).toEqual({
      ...{ key: version.file.key, type: "video/mp4", name: version.title },
      ...{ etag: READY.etag, size: READY.size },
    });
  });
});

describe("a start needs every file read", () => {
  const { etag: _etag, ...noEtag } = READY;
  const { size: _size, ...noSize } = READY;
  const { lengthMs: _length, ...noLength } = READY;
  const waiting: FileRow = { ...READY, state: "waiting" };
  const failed: FileRow = { state: "failed", reason: "damaged" };

  test.each<[string, Partial<Record<Part, FileRow | null>>, string]>([
    ["no row for the video", { file: null }, UPDATED],
    ["a waiting video", { file: waiting }, UPDATED],
    ["a failed video", { file: failed }, TELL_HR],
    ["a video without an etag", { file: noEtag }, UPDATED],
    ["a video without a size", { file: noSize }, UPDATED],
    ["a video without a length", { file: noLength }, UPDATED],
    ["a length below 0", { file: { ...READY, lengthMs: -500 } }, UPDATED],
    [
      "a length that isn't whole",
      { file: { ...READY, lengthMs: 0.5 } },
      UPDATED,
    ],
    ["no row for the captions", { captions: null }, UPDATED],
    ["waiting captions", { captions: waiting }, UPDATED],
    ["failed captions", { captions: failed }, TELL_HR],
    ["captions without an etag", { captions: noEtag }, UPDATED],
    ["captions without a size", { captions: noSize }, UPDATED],
    ["no row for the cover", { cover: null }, UPDATED],
    ["a waiting cover", { cover: waiting }, UPDATED],
    ["a failed cover", { cover: failed }, TELL_HR],
    ["a cover without an etag", { cover: noEtag }, UPDATED],
    ["a cover without a size", { cover: noSize }, UPDATED],
    [
      "a waiting video and a failed cover",
      { file: waiting, cover: failed },
      TELL_HR,
    ],
  ])(
    "%s: refused, and nothing is saved or scheduled",
    async (_, rows, message) => {
      const { version } = await newVideo(["file", "captions", "cover"]);
      await readAll(version, rows);
      const assignmentId = await give(version);
      const { scheduled } = await stored();
      await refused(() => start(assignmentId), message);
      await readAll(version);
      expect(await start(assignmentId)).toEqual({ versionId: version._id });
      expect((await stored()).scheduled).toEqual(scheduled);
    },
  );

  test("the files of the version of now count, not those of the one that was given", async () => {
    const { id, version } = await newVideo();
    await readAll(version);
    const assignmentId = await give(version);
    const second = await update(id);
    await refused(() => start(assignmentId), UPDATED);
    await readAll(second, { file: failed });
    await refused(() => start(assignmentId), TELL_HR);
  });

  test("a started task gives its version while its file is read again or has failed", async () => {
    const { version } = await newVideo();
    await readAll(version);
    const assignmentId = await give(version);
    await start(assignmentId);
    for (const file of [waiting, failed]) {
      await readAll(version, { file });
      expect(await start(assignmentId)).toEqual({ versionId: version._id });
    }
  });
});

describe("whose task it is", () => {
  test("anything but the caller's own open video of a resource gets one refusal", async () => {
    const { version } = await newVideo();
    await readAll(version);
    const make = (kind: "video" | "sign") =>
      t.run(async (ctx) => {
        const file = {
          key: `by-hand-${kind}`,
          sha256: "a".repeat(64),
          bytes: 9,
        };
        const title = "Made by hand";
        const taskId =
          kind === "sign"
            ? await saveDocument(ctx, hr.id, {
                kind,
                title,
                audience: "both",
                files: { bucket: "signing", file },
              })
            : await makeTask(ctx, await requireSession(ctx, hr.token), {
                kind,
                title,
                audience: undefined,
                files: { bucket: "resources", file, seconds: 9 },
              });
        const task = await ctx.db.get(taskId);
        return (await ctx.db.get(
          task?.currentVersion as VersionId,
        )) as Doc<"onboardingVersions">;
      });
    const byHand = await make("video");
    await readAll(byHand);
    const gone = await give(version);
    await t.run((ctx) => ctx.db.delete(gone));

    for (const [what, id] of Object.entries({
      done: await give(version, { state: "done", finishedAt: 2 }),
      paper: await give(await make("sign"), { kind: "sign" }),
      "no resource": await give(byHand),
      "no resource, started": await give(byHand, { startedAt: 1 }),
      missing: gone,
      "somebody else's": await give(version, { userId: hr.id }),
    })) {
      await refused(() => start(id), NOT_OPEN).catch((error) => {
        throw new Error(`${what}: ${error}`);
      });
    }
    const theirs = await give(version);
    for (const role of ["developer", "owner"] as const) {
      const who = await person(t, role);
      await refused(() => start(theirs, who), NOT_OPEN);
    }
  });

  test("a paper keeps the version it was given with, also after a refused start", async () => {
    const pin = (key: string) => ({ key, sha256: "a".repeat(64), bytes: 9 });
    const paper = await t.run(async (ctx) => {
      const taskId = await saveDocument(ctx, hr.id, {
        kind: "acknowledge",
        title: "Handbook",
        audience: "both",
        files: { bucket: "signing", file: pin("one") },
      });
      const task = await ctx.db.get(taskId);
      const first = await ctx.db.get(task?.currentVersion as VersionId);
      return first as Doc<"onboardingVersions">;
    });
    const assignmentId = await give(paper, { kind: "acknowledge" });
    await t.run((ctx) =>
      saveDocumentVersion(ctx, hr.id, paper.taskId, {
        title: "Handbook, new edition",
        files: { bucket: "signing", file: pin("two") },
      }),
    );
    await refused(() => start(assignmentId), NOT_OPEN);
    expect((await stored()).assignments[0]?.versionId).toBe(paper._id);
    expect(await mine()).toMatchObject([{ title: "Handbook" }]);
  });

  test("it asks only for the sign-in check that lets a locked person in", async () => {
    const { version } = await newVideo();
    await readAll(version);
    const assignmentId = await give(version);
    vi.mocked(requireSession).mockClear();
    vi.mocked(requireSessionEvenLocked).mockClear();
    await start(assignmentId);
    expect(requireSessionEvenLocked).toHaveBeenCalledTimes(1);
    expect(requireSession).not.toHaveBeenCalled();
  });
});

describe("before and after the start", () => {
  test("the video plays only once its task is started", async () => {
    const { version } = await newVideo();
    await readAll(version);
    const assignmentId = await give(version);
    await refused(() => play(assignmentId), PLAY_LATER);
    expect((await stored()).watches).toEqual([]);
    await start(assignmentId);
    expect(await play(assignmentId)).toMatchObject({ play: 1 });
  });

  test("the own list shows the version of now until the start, and then theirs", async () => {
    const all: Part[] = ["file", "captions", "cover"];
    const { id, version } = await newVideo(all);
    const assignmentId = await give(version);
    const failed: FileRow = { ...READY, state: "failed", reason: "tooShort" };
    await readAll(version, { file: failed });
    const answers = [await mine()];
    expect(answers[0]).toMatchObject([{ title: "Clocking in", seconds: 57 }]);

    const second = await update(id, all);
    await readAll(second);
    answers.push(await mine());
    const theirs = [{ title: "Clocking in and out", seconds: 61 }];
    expect(answers[1]).toMatchObject(theirs);

    const started = await start(assignmentId);
    expect((await rename(id, "Third cut")).title).toBe("Third cut");
    answers.push(await mine());
    expect(answers[2]).toEqual(answers[1]);

    const said = JSON.stringify([answers, started]);
    const keys = [version, second].flatMap((row) =>
      all.map((p) => row[p]?.key),
    );
    for (const secret of [...keys, READY.etag, READY.size, "tooShort"]) {
      expect(secret).toBeTruthy();
      expect(said).not.toContain(String(secret));
    }
  });

  test("whoever gives the tasks sees the same title as the person", async () => {
    const { id, version } = await newVideo();
    await give(version);
    await give(version, { order: 2, startedAt: 1 });
    await update(id);
    const { tasks } = await t.query(api.onboarding.forPerson, {
      token: hr.token,
      userId: worker.id,
    });
    const titles = ["Clocking in and out", "Clocking in"];
    expect(tasks.map(({ title }) => title)).toEqual(titles);
    expect((await mine()).map(({ title }) => title)).toEqual(titles);
  });
});

test("a version is as long as its own video, for whoever started it", async () => {
  const { id, version } = await newVideo();
  const long = (lengthMs: number) => ({ file: { ...READY, lengthMs } });
  await readAll(version, long(30_000));
  /** Starts the newest version, and gives what plays it. */
  const starts = async (who: Person) => {
    const assignmentId = await give(version, { userId: who.id });
    await start(assignmentId, who);
    return { assignmentId, play: () => play(assignmentId, who) };
  };
  const first = await starts(worker);
  const renamed = await rename(id, "Clocking in, renamed");
  expect(renamed.file.key).toBe(version.file.key);
  const second = await starts(hr);
  await readAll(await update(id), long(45_000));
  const third = await starts(await person(t, "manager"));

  expect(await second.play()).toMatchObject({ lengthMs: 30_000 });
  expect(await third.play()).toMatchObject({ lengthMs: 45_000 });

  // The first ends at the end of their own video, not of the newest one.
  const { play: number, lengthMs } = await first.play();
  expect(lengthMs).toBe(30_000);
  const theirs = { token: worker.token, assignmentId: first.assignmentId };
  expect(await t.query(api.onboardingVideos.get, theirs)).toMatchObject({
    lengthMs: 30_000,
  });
  later(30_000);
  expect(
    await t.mutation(api.onboardingVideos.report, {
      ...theirs,
      play: number,
      report: 1,
      positionMs: 30_000,
    }),
  ).toMatchObject({ finished: true, lengthMs: 30_000 });
});

test("the table of files takes only the known reasons", async () => {
  const save = (fields: object) =>
    readFile("example-key", { ...READY, ...fields } as FileRow);
  await save({});
  await save({ run: 3 });
  for (const reason of REASONS) {
    await save({ state: "failed", run: 3, reason });
  }
  for (const wrong of [
    { reason: "Could not read example-key" },
    { state: "done" },
    { note: "anything else" },
  ]) {
    await expect(save(wrong), JSON.stringify(wrong)).rejects.toThrow();
  }
});
