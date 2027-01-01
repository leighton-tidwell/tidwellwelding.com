import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import { isRequired } from "./lib/onboarding";
import { isStarted } from "./lib/onboardingAssign";
import {
  addVersion,
  makeTask,
  saveResourceTask,
  type TaskFiles,
} from "./lib/onboardingCatalog";
import { askToReadFiles } from "./lib/onboardingFiles";
import type { Permission } from "./lib/permissions";
import { RESOURCE_MAX, type ResourceFile } from "./lib/resources";
import { person, setup, type T } from "./testing.setup";

/** The onboarding task of a video in Resources. */

vi.mock(import("./lib/onboardingFiles"), async (original) => ({
  ...(await original()),
  askToReadFiles: vi.fn(),
}));

type Person = Awaited<ReturnType<typeof person>>;
type ResourceId = Id<"resources">;

let t: T;
let hr: Person;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.mocked(askToReadFiles).mockReset();
  t = setup();
  hr = await person(t, "hr");
});
afterEach(() => {
  vi.useRealTimers();
});

const FORM = {
  name: "How do I clock in and out?",
  description: "",
  topic: "Time clock" as const,
  credit: "",
  roles: [],
  people: [],
};

/** An upload that is there, and the key of its file. */
async function upload(what: ResourceFile, { token } = hr) {
  const id = await t.mutation(api.resources.startUpload, {
    token,
    what,
    size: 9,
  });
  await t.mutation(api.resources.finishUpload, { token, id });
  const row = await t.run((ctx) => ctx.db.get(id));
  return { id, key: row?.key as string };
}

/** Saves a new video with all three files, and gives their keys. */
async function newVideo(form: { name?: string } = {}, who = hr) {
  const [file, captions, cover] = [
    await upload("video", who),
    await upload("captions", who),
    await upload("cover", who),
  ];
  const id = await t.mutation(api.resources.create, {
    token: who.token,
    kind: "video",
    ...FORM,
    file: file.id,
    captions: captions.id,
    cover: cover.id,
    seconds: 57,
    ...form,
  });
  const keys = { file: file.key, captions: captions.key, cover: cover.key };
  return { id, keys };
}

/** Saves the form of a resource a moment later, as its page does. */
async function save(id: ResourceId, form: object = {}, { token } = hr) {
  const page = await t.query(api.resources.get, { token, id });
  vi.setSystemTime(Date.now() + 1000);
  await t.mutation(api.resources.update, {
    token,
    id,
    seen: page?.manage?.updatedAt ?? 0,
    ...FORM,
    ...form,
  });
}

/** The server's time of the latest save. */
const savedAt = async (id: ResourceId) =>
  (await t.run((ctx) => ctx.db.get(id)))?.updatedAt;

const stored = () =>
  t.run(async (ctx) => ({
    tasks: await ctx.db.query("onboardingTasks").collect(),
    versions: await ctx.db.query("onboardingVersions").collect(),
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    audit: (await ctx.db.query("auditLog").collect()).filter((row) =>
      row.action.startsWith("onboarding."),
    ),
  }));
const numbers = async () =>
  (await stored()).versions.map(({ number }) => number);
const onlyTask = async () => {
  const { tasks } = await stored();
  expect(tasks).toHaveLength(1);
  return tasks[0] as Doc<"onboardingTasks">;
};

const override = (
  permission: Permission,
  effect: "grant" | "deny",
  userId = hr.id,
) =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      userId,
      permission,
      effect,
      reason: "test",
      grantedBy: hr.id,
      createdAt: 1,
    }),
  );

const pin = (key: string) => ({ key, sha256: "a".repeat(64), bytes: 1000 });
const make = (kind: "video" | "sign", files: TaskFiles) =>
  t.run(async (ctx) =>
    makeTask(ctx, await requireSession(ctx, hr.token), {
      kind,
      title: "Made by hand",
      audience: kind === "sign" ? "both" : undefined,
      files,
    }),
  );

describe("the versions of a video's task", () => {
  test("a new video makes its task and version 1, and the log holds ids and a number", async () => {
    const { id, keys } = await newVideo();
    const { tasks, versions, audit } = await stored();
    const row = { _id: expect.any(String), _creationTime: expect.any(Number) };
    const now = await savedAt(id);
    expect(tasks).toEqual([
      {
        ...row,
        kind: "video",
        title: FORM.name,
        resourceId: id,
        active: true,
        currentVersion: versions[0]?._id,
        createdBy: hr.id,
        updatedAt: now,
      },
    ]);
    expect(versions).toEqual([
      {
        ...row,
        taskId: tasks[0]?._id,
        number: 1,
        title: FORM.name,
        bucket: "resources",
        file: { key: keys.file },
        captions: { key: keys.captions },
        cover: { key: keys.cover },
        seconds: 57,
        resourceId: id,
        createdBy: hr.id,
        createdAt: now,
      },
    ]);
    expect(audit).toEqual([
      {
        ...row,
        at: now,
        actorId: hr.id,
        action: "onboarding.task.created",
        recordId: tasks[0]?._id,
        after: { resourceId: id, versionId: versions[0]?._id, number: 1 },
      },
    ]);
  });

  type Change = Partial<Record<"file" | "captions" | "cover", "new" | null>> & {
    name?: string;
  };
  test.each<[string, Change]>([
    ["another name", { name: "Clocking in" }],
    ["another video", { file: "new" }],
    ["other captions", { captions: "new" }],
    ["another cover", { cover: "new" }],
    [
      "all four at once",
      { name: "Clocking in", file: "new", captions: "new", cover: "new" },
    ],
    ["the captions taken away", { captions: null }],
    ["the cover taken away", { cover: null }],
  ])("%s: one more version, which holds all four", async (_, change) => {
    const { id, keys } = await newVideo();
    const first = await stored();
    const form: Record<string, unknown> = { name: change.name ?? FORM.name };
    const now: Record<string, string | undefined> = { ...keys };
    for (const part of ["file", "captions", "cover"] as const) {
      if (change[part] === null) {
        form[part] = null;
        now[part] = undefined;
      } else if (change[part]) {
        const next = await upload(part === "file" ? "video" : part);
        form[part] = next.id;
        now[part] = next.key;
      }
    }
    await save(id, form);

    const { tasks, versions, audit } = await stored();
    const [one, two] = versions;
    expect(versions).toHaveLength(2);
    expect(one).toEqual(first.versions[0]);
    expect(two).toMatchObject({ number: 2, title: form.name, resourceId: id });
    expect({
      file: two?.file.key,
      captions: two?.captions?.key,
      cover: two?.cover?.key,
    }).toEqual(now);
    expect(tasks).toEqual([
      {
        ...first.tasks[0],
        title: form.name,
        currentVersion: two?._id,
        updatedAt: await savedAt(id),
      },
    ]);
    expect(audit).toHaveLength(2);
    expect(audit[1]).toEqual({
      _id: expect.any(String),
      _creationTime: expect.any(Number),
      at: await savedAt(id),
      actorId: hr.id,
      action: "onboarding.task.versioned",
      recordId: tasks[0]?._id,
      before: { versionId: one?._id, number: 1 },
      after: { resourceId: id, versionId: two?._id, number: 2 },
    });
  });

  test("a save that changes none of the four makes none", async () => {
    const { id } = await newVideo();
    const before = await stored();
    expect(before.versions).toHaveLength(1);
    const worker = await person(t, "employee");
    for (const form of [
      {},
      { roles: ["employee"] },
      { people: [worker.id] },
      { topic: "Billing" },
      { credit: "Us" },
      { description: "At the kiosk" },
      { name: ` ${FORM.name} ` },
    ]) {
      await save(id, form);
      expect(await stored(), JSON.stringify(form)).toEqual(before);
    }
  });

  test("a video from before gets its task at its next save, changed or not", async () => {
    const id = await t.run((ctx) =>
      ctx.db.insert("resources", {
        kind: "video",
        name: FORM.name,
        topic: "Time clock",
        file: "old-file",
        roles: [],
        people: [],
        createdBy: hr.id,
        updatedAt: 1,
      }),
    );
    expect((await stored()).tasks).toEqual([]);
    await save(id);
    expect((await onlyTask()).resourceId).toBe(id);
    const { versions } = await stored();
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ number: 1, file: { key: "old-file" } });
    expect(versions[0]).not.toHaveProperty("captions");
    expect(versions[0]).not.toHaveProperty("cover");
  });

  test("a retired task gets the version too, and stays retired", async () => {
    const { id } = await newVideo();
    const { _id: taskId } = await onlyTask();
    const { token } = hr;
    await t.mutation(api.onboarding.retireTask, { token, taskId });
    await save(id, { name: "Clocking in" });
    const { versions } = await stored();
    expect(versions).toHaveLength(2);
    expect(await onlyTask()).toMatchObject({
      title: "Clocking in",
      active: false,
      currentVersion: versions[1]?._id,
    });
  });

  test("two makes for one video give one task, and each video has its own", async () => {
    const [one, two] = [await newVideo(), await newVideo()];
    // As they were before they had a task.
    await t.run(async (ctx) => {
      for (const table of ["onboardingTasks", "onboardingVersions"] as const) {
        for (const { _id } of await ctx.db.query(table).collect()) {
          await ctx.db.delete(_id);
        }
      }
    });
    const again = (id: ResourceId) =>
      t.run((ctx) => saveResourceTask(ctx, hr.id, id));
    await Promise.all([again(one.id), again(one.id), again(two.id)]);
    const { tasks } = await stored();
    expect(tasks.map(({ resourceId }) => resourceId).sort()).toEqual(
      [one.id, two.id].sort(),
    );
    expect(await numbers()).toEqual([1, 1]);
  });
});

describe("saving a resource still works", () => {
  test("for somebody who may manage resources and not onboarding", async () => {
    const manager = await person(t, "manager");
    await override("resources.manage", "grant", manager.id);
    const { id } = await newVideo();
    await save(id, { name: "Clocking in" }, manager);
    await newVideo({}, manager);
    const { versions, audit } = await stored();
    // Each names whoever saved it, not whoever made the video.
    const savedBy = [hr.id, manager.id, manager.id];
    expect(versions.map(({ createdBy }) => createdBy)).toEqual(savedBy);
    expect(audit.map(({ actorId }) => actorId)).toEqual(savedBy);
    await expect(
      t.query(api.onboarding.tasks, { token: manager.token }),
    ).rejects.toThrow("You do not have access to that.");
  });

  test.each([
    ["an emoji", "Clock in 👩‍🏭"],
    ["no letter or digit", "?!"],
    ["the most characters", "n".repeat(RESOURCE_MAX.name)],
  ])("with %s in the name, which is the title as it is", async (_, name) => {
    const { id } = await newVideo({ name });
    expect((await onlyTask()).title).toBe(name);
    await save(id, { name: "Plain" });
    await save(id, { name });
    expect((await stored()).versions.map(({ title }) => title)).toEqual([
      name,
      "Plain",
      name,
    ]);
  });

  test("a PDF and a link are saved as before, and only a video gets a task", async () => {
    const { token } = hr;
    const pdf = await t.mutation(api.resources.create, {
      token,
      kind: "pdf",
      ...FORM,
      file: (await upload("pdf")).id,
    });
    const url = "https://example.com/clock";
    const link = await t.mutation(api.resources.create, {
      token,
      kind: "link",
      ...FORM,
      url,
    });
    await save(pdf, { name: "The PDF", file: (await upload("pdf")).id });
    await save(link, { name: "The link", url });
    const { rows } = await t.query(api.resources.list, { token });
    expect(rows.map(({ name }) => name).sort()).toEqual([
      "The PDF",
      "The link",
    ]);
    const { id } = await newVideo();
    expect((await onlyTask()).resourceId).toBe(id);
    expect(await numbers()).toEqual([1]);
  });

  test("a refused save leaves no task and no version", async () => {
    const { id } = await newVideo();
    const before = await stored();
    expect(before.versions).toHaveLength(1);
    await expect(newVideo({ name: " " })).rejects.toThrow("Not saved.");
    await expect(
      t.mutation(api.resources.create, {
        token: hr.token,
        kind: "video",
        ...FORM,
      }),
    ).rejects.toThrow("Not saved.");
    await expect(
      t.mutation(api.resources.update, {
        token: hr.token,
        id,
        seen: 0,
        ...FORM,
        name: "Too late",
      }),
    ).rejects.toThrow("Not saved.");
    expect(await stored()).toEqual(before);
  });
});

test("reading the files is asked for once for each version, once it is saved", async () => {
  const seen: unknown[] = [];
  vi.mocked(askToReadFiles).mockImplementation(async (ctx, asked) => {
    for (const version of asked) {
      const task = await ctx.db.get(version.taskId);
      seen.push([await ctx.db.get(version._id), task?.currentVersion]);
    }
  });
  const { id } = await newVideo();
  expect(askToReadFiles).toHaveBeenCalledTimes(1);
  await save(id);
  await save(id, { description: "At the kiosk" });
  expect(askToReadFiles).toHaveBeenCalledTimes(1);
  await save(id, { name: "Clocking in", captions: null });
  expect(askToReadFiles).toHaveBeenCalledTimes(2);

  const { versions } = await stored();
  expect(versions).toHaveLength(2);
  expect(vi.mocked(askToReadFiles).mock.calls.map((call) => call[1])).toEqual(
    versions.map((version) => [version]),
  );
  for (const [, , askedBy] of vi.mocked(askToReadFiles).mock.calls) {
    expect(askedBy).toBe(hr.id);
  }
  expect(seen).toEqual(versions.map((version) => [version, version._id]));
});

test("the person who saves a video is the one who asks, not who added it", async () => {
  const other = await person(t, "developer");
  const { id } = await newVideo();
  await save(id, { name: "Clocking in" }, other);
  const { calls } = vi.mocked(askToReadFiles).mock;
  expect(calls.map(([, , askedBy]) => askedBy)).toEqual([hr.id, other.id]);
});

test("a resource's task changes only in Resources, and isn't given before its files are read", async () => {
  await newVideo();
  const { _id: taskId } = await onlyTask();
  const files: TaskFiles = { bucket: "resources", file: pin("other") };
  const other = await make("video", files);
  const { token } = hr;
  const worker = await person(t, "employee");
  const rename = (id: Id<"onboardingTasks">) =>
    t.mutation(api.onboarding.renameTask, { token, taskId: id, title: "New" });
  const add = (id: Id<"onboardingTasks">, key: string) =>
    t.run(async (ctx) =>
      addVersion(ctx, await requireSession(ctx, token), id, {
        title: "New",
        files: { ...files, file: pin(key) },
      }),
    );
  const before = await stored();
  const THERE =
    "This task is a video in Resources. Change its name or its files there.";
  await expect(rename(taskId)).rejects.toMatchObject({ data: THERE });
  await expect(add(taskId, "next")).rejects.toMatchObject({ data: THERE });
  const ask = { token, userId: worker.id, taskIds: [taskId] };
  expect(await t.mutation(api.onboarding.assign, ask)).toMatchObject({
    ...{ given: 0, notReady: [{ taskId, state: "waiting" }] },
  });
  expect(await stored()).toEqual(before);

  // Any other video task still takes both.
  await rename(other);
  await add(other, "next");
  expect((await stored()).versions).toHaveLength(before.versions.length + 1);
});

test("a document needs the hash and size that a resource's video goes without", async () => {
  await newVideo();
  const { versions } = await stored();
  expect(versions[0]?.file).toEqual({ key: expect.any(String) });
  const { key, sha256, bytes } = pin("doc");
  for (const file of [{ key }, { key, sha256 }, { key, bytes }]) {
    await expect(make("sign", { bucket: "signing", file })).rejects.toThrow(
      "A pinned file needs its key, SHA-256 and size",
    );
  }
  expect((await stored()).versions).toEqual(versions);
});

describe("an assignment", () => {
  /** One saved as before `startedAt` and `required`, with those given. */
  const assignment = async (fields: Partial<Doc<"onboardingAssignments">>) => {
    const files: TaskFiles = { bucket: "resources", file: pin("old") };
    const taskId = await make("video", files);
    return t.run(async (ctx) => {
      const task = await ctx.db.get(taskId);
      const id = await ctx.db.insert("onboardingAssignments", {
        userId: hr.id,
        taskId,
        versionId: task?.currentVersion as Id<"onboardingVersions">,
        kind: "video",
        order: 1,
        assignedBy: hr.id,
        assignedAt: 1,
        state: "open",
        ...fields,
      });
      return (await ctx.db.get(id)) as Doc<"onboardingAssignments">;
    });
  };

  test("is started with its own time, or with only a row of watching", async () => {
    const started = (row: Doc<"onboardingAssignments">) =>
      t.run((ctx) => isStarted(ctx, row));
    expect(await started(await assignment({ startedAt: 5 }))).toBe(true);
    const old = await assignment({});
    expect(await started(old)).toBe(false);
    await t.run((ctx) =>
      ctx.db.insert("onboardingWatches", {
        assignmentId: old._id,
        userId: hr.id,
        playing: false,
        furthestMs: 0,
        play: 1,
        report: 0,
        positionMs: 0,
        reportedAt: 1,
      }),
    );
    expect(await started(old)).toBe(true);
    expect(await started(await assignment({}))).toBe(false);
  });

  test("is required unless it says it isn't", async () => {
    const required = async (fields: { required?: boolean }) =>
      isRequired(await assignment(fields));
    expect(await required({})).toBe(true);
    expect(await required({ required: true })).toBe(true);
    expect(await required({ required: false })).toBe(false);
  });
});

describe("the job for videos from before tasks existed", () => {
  const missing = () => t.query(internal.resourceTasks.missing, {});
  const makeMissing = () => t.mutation(internal.resourceTasks.makeMissing, {});
  /** Puts a row in Resources without a save, as it was before tasks existed. */
  const old = (fields: Partial<Doc<"resources">> = {}) =>
    t.run((ctx) =>
      ctx.db.insert("resources", {
        kind: "video",
        name: FORM.name,
        topic: "Time clock",
        file: "old-file",
        roles: [],
        people: [],
        createdBy: hr.id,
        updatedAt: 1,
        ...fields,
      }),
    );
  /** All that the job could touch. */
  const everything = () =>
    t.run(async (ctx) => ({
      resources: await ctx.db.query("resources").collect(),
      tasks: await ctx.db.query("onboardingTasks").collect(),
      versions: await ctx.db.query("onboardingVersions").collect(),
      assignments: await ctx.db.query("onboardingAssignments").collect(),
      defaults: await ctx.db.query("onboardingDefaults").collect(),
      audit: await ctx.db.query("auditLog").collect(),
      scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
    }));
  const none = { notVideo: 0, noFile: 0 };

  test("an old video gets the task and version 1 of a save, and the log names nobody", async () => {
    const adder = await person(t, "manager");
    const files = { file: "f", captions: "c", cover: "p", seconds: 57 };
    const id = await old({ ...files, createdBy: adder.id });
    const before = await everything();
    vi.setSystemTime(Date.now() + 1000);
    const now = Date.now();
    expect(await makeMissing()).toEqual({
      made: 1,
      alreadyThere: 0,
      skipped: none,
    });
    const after = await everything();
    const row = { _id: expect.any(String), _creationTime: expect.any(Number) };
    const [task, version] = [after.tasks[0], after.versions[0]];
    // toEqual also holds the rest as it was: the video itself, and nothing
    // given, listed for a role or scheduled.
    expect(after).toEqual({
      ...before,
      tasks: [
        {
          ...row,
          kind: "video",
          title: FORM.name,
          resourceId: id,
          active: true,
          currentVersion: version?._id,
          createdBy: adder.id,
          updatedAt: now,
        },
      ],
      versions: [
        {
          ...row,
          taskId: task?._id,
          number: 1,
          title: FORM.name,
          bucket: "resources",
          file: { key: "f" },
          captions: { key: "c" },
          cover: { key: "p" },
          seconds: 57,
          resourceId: id,
          createdBy: adder.id,
          createdAt: now,
        },
      ],
      audit: [
        ...before.audit,
        {
          ...row,
          at: now,
          action: "onboarding.task.created",
          recordId: task?._id,
          after: { resourceId: id, versionId: version?._id, number: 1 },
        },
      ],
    });
    expect(after.audit.at(-1)).not.toHaveProperty("actorId");
  });

  test("the count beforehand says what the job will do and changes nothing, and a second run changes nothing", async () => {
    await newVideo();
    for (let i = 0; i < 12; i++) await old({ name: `Video ${i}` });
    await old({ kind: "pdf" });
    await old({ kind: "link", file: undefined, url: "https://example.com" });
    await old({ file: undefined });
    const skipped = { notVideo: 2, noFile: 1 };
    const before = await everything();
    expect(await missing()).toEqual({ made: 12, alreadyThere: 1, skipped });
    expect(await everything()).toEqual(before);

    expect(await makeMissing()).toEqual({ made: 12, alreadyThere: 1, skipped });
    const after = await everything();
    expect(after.tasks).toHaveLength(13);
    expect(after.versions).toHaveLength(13);
    const second = { made: 0, alreadyThere: 13, skipped };
    expect(await missing()).toEqual(second);
    expect(await makeMissing()).toEqual(second);
    expect(await everything()).toEqual(after);
  });

  test.each([true, false])(
    "a video with a task stays as it is, also when a save would add a version (in use: %s)",
    async (active) => {
      const { id } = await newVideo();
      const { _id: taskId } = await onlyTask();
      await t.run(async (ctx) => {
        await ctx.db.patch(taskId, { active });
        await ctx.db.patch(id, { name: "Clocking in", file: "another" });
      });
      const before = await everything();
      expect(await makeMissing()).toEqual({
        made: 0,
        alreadyThere: 1,
        skipped: none,
      });
      expect(await everything()).toEqual(before);
    },
  );
});
