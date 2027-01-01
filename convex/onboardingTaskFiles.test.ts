import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import { assignVersion, isFileStarted } from "./lib/onboardingAssign";
import type { ResourceFile } from "./lib/resources";
import { person, saveDocument, setup, type T } from "./testing.setup";

/** The files of a video in Resources, while tasks need them. */

let t: T;
let hr: Awaited<ReturnType<typeof person>>;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  t = setup();
  hr = await person(t, "hr");
});
afterEach(() => {
  vi.useRealTimers();
});

const PARTS = ["file", "captions", "cover"] as const;
type Part = (typeof PARTS)[number];
const FORM = {
  name: "How do I clock in and out?",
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
  const row = await t.run((ctx) => ctx.db.get(id));
  return { id, key: row?.key as string };
}
const uploadPart = (part: Part) => upload(part === "file" ? "video" : part);

/** A new video with all three files, their keys, and its task. */
async function newVideo() {
  const [file, captions, cover] = await Promise.all(PARTS.map(uploadPart));
  if (!file || !captions || !cover) throw new Error("an upload is missing");
  const id = await t.mutation(api.resources.create, {
    token: hr.token,
    kind: "video",
    ...FORM,
    file: file.id,
    captions: captions.id,
    cover: cover.id,
  });
  const task = await t.run((ctx) =>
    ctx.db
      .query("onboardingTasks")
      .withIndex("by_resource", (q) => q.eq("resourceId", id))
      .unique(),
  );
  const keys = { file: file.key, captions: captions.key, cover: cover.key };
  return { id, keys, taskId: task?._id as Id<"onboardingTasks"> };
}

/** Saves the form a moment later, as its page does. */
async function save(id: Id<"resources">, form: object) {
  const { token } = hr;
  const page = await t.query(api.resources.get, { token, id });
  vi.setSystemTime(Date.now() + 1000);
  const seen = page?.manage?.updatedAt ?? 0;
  await t.mutation(api.resources.update, { token, id, seen, ...FORM, ...form });
}
/** Replaces these files, and gives the keys of the new ones. */
async function replace(id: Id<"resources">, parts: readonly Part[]) {
  const next = await Promise.all(parts.map(uploadPart));
  await save(
    id,
    Object.fromEntries(next.map((file, at) => [parts[at], file.id])),
  );
  return next.map(({ key }) => key);
}
const remove = (id: Id<"resources">, typedName = FORM.name) =>
  t.mutation(api.resources.remove, { token: hr.token, id, typedName });

/** What the server is told to delete from the bucket, which it then does. */
async function deleted() {
  vi.setSystemTime(Date.now() + 1);
  const { token } = hr;
  const due = await t.mutation(api.resources.looseFiles, { token, gone: [] });
  const gone = due.map(({ id }) => id);
  await t.mutation(api.resources.looseFiles, { token, gone });
  return due.map(({ key }) => key);
}
/** Lets go of a file by hand, whoever needs it. */
const letGo = (key: string) =>
  t.run((ctx) =>
    ctx.db.insert("looseFiles", { key, deleteAt: Date.now() - 1 }),
  );
const looseKeys = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("looseFiles").collect()).map(({ key }) => key),
  );

type Given = Partial<Doc<"onboardingAssignments">> & { watched?: boolean };
/** Gives somebody new the task's current version, by hand. */
const give = (
  taskId: Id<"onboardingTasks">,
  { watched, ...fields }: Given = {},
) =>
  t.run(async (ctx) => {
    const task = await ctx.db.get(taskId);
    const userId = await ctx.db.insert("adminUsers", {
      email: `someone-${Math.random()}@example.com`,
      role: "employee",
      status: "active",
      createdAt: 1,
    });
    const assignmentId = await ctx.db.insert("onboardingAssignments", {
      userId,
      taskId,
      versionId: task?.currentVersion as Id<"onboardingVersions">,
      kind: "video",
      order: 1,
      assignedBy: hr.id,
      assignedAt: 1,
      state: "open",
      ...fields,
    });
    if (watched) {
      await ctx.db.insert("onboardingWatches", {
        assignmentId,
        userId,
        playing: false,
        furthestMs: 0,
        play: 1,
        report: 0,
        positionMs: 0,
        reportedAt: 1,
      });
    }
    return assignmentId;
  });
const change = (
  id: Id<"onboardingAssignments">,
  fields: Partial<Doc<"onboardingAssignments">>,
) => t.run((ctx) => ctx.db.patch(id, fields));

const DONE = { state: "done", finishedAt: 6 } as const;
const waived = () =>
  ({ state: "waived", ended: { by: hr.id, at: 6, reason: "Left" } }) as const;

/** Everything these functions could write. */
const stored = () =>
  t.run(async (ctx) => ({
    resources: await ctx.db.query("resources").collect(),
    loose: await ctx.db.query("looseFiles").collect(),
    tasks: await ctx.db.query("onboardingTasks").collect(),
    versions: await ctx.db.query("onboardingVersions").collect(),
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    watches: await ctx.db.query("onboardingWatches").collect(),
    audit: await ctx.db.query("auditLog").collect(),
  }));
async function refused(call: () => Promise<unknown>, message: string) {
  const before = await stored();
  await expect(call()).rejects.toMatchObject({ data: message });
  expect(await stored()).toEqual(before);
}

const isActive = async (taskId: Id<"onboardingTasks">) => {
  const rows = await t.query(api.onboarding.tasks, { token: hr.token });
  return rows.find((row) => row.taskId === taskId)?.active;
};
const retire = (taskId: Id<"onboardingTasks">) =>
  t.mutation(api.onboarding.retireTask, { token: hr.token, taskId });
const unretire = (taskId: Id<"onboardingTasks">) =>
  t.mutation(api.onboarding.unretireTask, { token: hr.token, taskId });
const GONE = `${FORM.name} can't be brought back. Its video was deleted in Resources.`;

/** Who has the version, and whether that keeps its files. */
const people = (): [string, Given | null, boolean][] => [
  ["nobody", null, false],
  ["given, not started", {}, false],
  ["waived, never started", waived(), false],
  ["started", { startedAt: 5 }, true],
  ["started, with only a row of watching", { watched: true }, true],
  ["finished", { startedAt: 5, ...DONE }, true],
  ["finished, with only a row of watching", { watched: true, ...DONE }, true],
  ["waived after a start", { startedAt: 5, ...waived() }, true],
];

describe("replacing a video's files", () => {
  test.each(PARTS)(
    "the old %s goes only when nobody ever started it",
    async (part) => {
      for (const [who, given, kept] of people()) {
        const { id, keys, taskId } = await newVideo();
        if (given) await give(taskId, given);
        const [next] = await replace(id, [part]);
        expect(await looseKeys(), who).toEqual(kept ? [] : [keys[part]]);
        expect(await deleted(), who).toEqual(kept ? [] : [keys[part]]);
        const now = await t.mutation(api.resources.openFile, {
          token: hr.token,
          id,
          part,
        });
        expect(now?.key, who).toBe(next);
      }
    },
  );

  test("captions and a cover that are taken off stay for who started", async () => {
    const { id, keys, taskId } = await newVideo();
    const other = await newVideo();
    await give(taskId, { startedAt: 5 });
    await save(id, { captions: null, cover: null });
    await save(other.id, { captions: null, cover: null });
    expect(await deleted()).toEqual([other.keys.captions, other.keys.cover]);
    expect(await looseKeys()).not.toContain(keys.captions);
  });

  test("a file two versions share stays when either was started, and one of only the other goes", async () => {
    for (const first of [true, false]) {
      const { id, keys, taskId } = await newVideo();
      await give(taskId, first ? { startedAt: 5 } : {});
      const [captions] = await replace(id, ["captions"]);
      await give(taskId, first ? {} : { startedAt: 5 });
      await replace(id, PARTS);
      expect(await deleted()).toEqual([first ? captions : keys.captions]);
    }
  });
});

describe("files that wait to be deleted", () => {
  test("are not given out once somebody has started a task with them", async () => {
    const { id, keys, taskId } = await newVideo();
    const assignment = await give(taskId);
    await replace(id, PARTS);
    expect(await looseKeys()).toEqual(Object.values(keys));
    await change(assignment, { startedAt: 5 });
    expect(await deleted()).toEqual([]);
    expect(await looseKeys()).toEqual([]);
  });

  test("are not given out when a started version or a resource has them, and the others are", async () => {
    const { id, keys, taskId } = await newVideo();
    await give(taskId, { startedAt: 5, ...DONE });
    const now = await replace(id, PARTS);
    for (const key of [...Object.values(keys), ...now, "nobody's"]) {
      await letGo(key);
    }
    expect(await deleted()).toEqual(["nobody's"]);
    expect(await looseKeys()).toEqual([]);
  });

  test("a task's people are looked through once, however many versions have the file", async () => {
    const { id, keys, taskId } = await newVideo();
    const first = await give(taskId);
    await save(id, { name: "Clocking in" });
    await save(id, { name: "Clocking out" });
    await give(taskId);
    const look = () =>
      t.run(async (ctx) => {
        const query = vi.spyOn(ctx.db, "query");
        const started = await isFileStarted(ctx, keys.file);
        const tables = query.mock.calls.map(([table]) => table);
        query.mockRestore();
        const passes = tables.filter(
          (name) => name === "onboardingAssignments",
        );
        return { started, passes: passes.length };
      });

    expect(await look()).toEqual({ started: false, passes: 1 });
    await change(first, { startedAt: 5 });
    expect(await look()).toEqual({ started: true, passes: 1 });
    // Started in a version of the same task that has another file.
    await replace(id, ["file"]);
    const task = await t.run((ctx) => ctx.db.get(taskId));
    await change(first, { versionId: task?.currentVersion });
    expect(await look()).toEqual({ started: false, passes: 1 });
    // Started in another task that has the file too.
    const other = await newVideo();
    await give(other.taskId, { startedAt: 5 });
    await t.run(async (ctx) => {
      const given = await ctx.db.get(other.taskId);
      const version = await ctx.db.get(
        given?.currentVersion as Id<"onboardingVersions">,
      );
      if (!version?.file) throw new Error("no file");
      await ctx.db.patch(version._id, {
        file: { ...version.file, key: keys.file },
      });
    });
    expect(await look()).toEqual({ started: true, passes: 2 });
  });

  test("are looked at 50 at a time, so 300 people with the video stay inside Convex's limits", async () => {
    const { taskId } = await newVideo();
    const first = await give(taskId);
    await t.run(async (ctx) => {
      const row = await ctx.db.get(first);
      const version = row && (await ctx.db.get(row.versionId));
      if (!row || !version?.file) throw new Error("no file");
      const { _id, _creationTime, ...old } = version;
      for (let i = 0; i < 60; i++) {
        const key = `old-${i}`;
        const file = { ...version.file, key };
        await ctx.db.insert("onboardingVersions", { ...old, file });
        await ctx.db.insert("looseFiles", { key, deleteAt: 1 });
      }
      const { _id: _, _creationTime: __, ...given } = row;
      for (let i = 1; i < 300; i++) {
        await ctx.db.insert("onboardingAssignments", given);
      }
    });
    const { due, used } = await t.run(async (ctx) => ({
      due: await ctx.runMutation(api.resources.looseFiles, {
        ...{ token: hr.token, gone: [] },
      }),
      used: await ctx.meta.getTransactionMetrics(),
    }));
    expect(due).toHaveLength(50);
    expect(used.documentsRead.used).toBeLessThan(32_000 / 2);
    expect(await deleted()).toHaveLength(50);
    expect(await deleted()).toHaveLength(10);
  });

  test("a PDF's file goes as before when it is replaced or deleted, a link has none, and a file in use stays", async () => {
    const { token } = hr;
    const [first, second] = [await upload("pdf"), await upload("pdf")];
    const pdf = await t.mutation(api.resources.create, {
      token,
      kind: "pdf",
      ...FORM,
      file: first.id,
    });
    const url = "https://example.com/clock";
    const link = await t.mutation(api.resources.create, {
      token,
      kind: "link",
      ...FORM,
      url,
    });
    await letGo(first.key);
    expect(await deleted()).toEqual([]);
    await save(pdf, { file: second.id });
    expect(await deleted()).toEqual([first.key]);
    await save(link, { url, name: "The link" });
    await remove(link, "The link");
    expect(await deleted()).toEqual([]);
    await remove(pdf);
    expect(await deleted()).toEqual([second.key]);
    const { resources, tasks } = await stored();
    expect([...resources, ...tasks]).toEqual([]);
  });
});

describe("deleting a video", () => {
  const still = (who: string) =>
    `Not deleted. ${who} this video open in their tasks.`;

  test.each<[string, Given]>([
    ["given and not started", {}],
    ["given as optional", { required: false }],
    ["started", { startedAt: 5 }],
    ["started, with only a row of watching", { watched: true }],
  ])("is refused with one %s, and writes nothing", async (_, given) => {
    const { id, taskId } = await newVideo();
    const assignment = await give(taskId, given);
    await refused(() => remove(id), still("1 person still has"));
    // Also when the task itself is retired.
    await retire(taskId);
    await refused(() => remove(id), still("1 person still has"));
    await change(assignment, waived());
    await remove(id);
    expect((await stored()).resources).toEqual([]);
  });

  test("counts everybody who has it open, in any version, and nobody else", async () => {
    const { id, taskId } = await newVideo();
    const other = await newVideo();
    await give(other.taskId);
    await give(taskId, { startedAt: 5 });
    await give(taskId, { startedAt: 5, ...DONE });
    await replace(id, ["file"]);
    await give(taskId);
    await give(taskId, { required: false });
    await give(taskId, waived());
    await refused(() => remove(id), still("3 people still have"));
  });

  test("finished by everybody: it goes, its task is retired, and their records and files stay", async () => {
    const { id, keys, taskId } = await newVideo();
    await give(taskId, { startedAt: 5, ...DONE });
    await give(taskId, { watched: true, ...DONE });
    const [file] = await replace(id, ["file"]);
    const before = await stored();
    vi.setSystemTime(Date.now() + 1000);
    const at = Date.now();
    await remove(id);

    // Nobody started the newest version, so its own file goes.
    expect(await deleted()).toEqual([file]);
    for (const key of Object.values(keys)) await letGo(key);
    expect(await deleted()).toEqual([]);

    const after = await stored();
    expect(after.resources).toEqual([]);
    for (const table of ["versions", "assignments", "watches"] as const) {
      expect(after[table]).toEqual(before[table]);
    }
    expect(after.tasks).toEqual([
      { ...before.tasks[0], active: false, updatedAt: at },
    ]);
    const added = after.audit.slice(before.audit.length);
    expect(added.map(({ action }) => action)).toEqual([
      "resource.deleted",
      "onboarding.task.updated",
    ]);
    expect(added[1]).toEqual({
      _id: expect.any(String),
      _creationTime: expect.any(Number),
      at,
      actorId: hr.id,
      action: "onboarding.task.updated",
      recordId: taskId,
      before: { active: true },
      after: { active: false },
    });
  });

  test("its task can't be renamed or brought back, and one that was retired before is not retired again", async () => {
    const { id, keys, taskId } = await newVideo();
    await give(taskId, waived());
    await retire(taskId);
    const before = await stored();
    await remove(id);
    expect(await deleted()).toEqual(Object.values(keys));
    const after = await stored();
    expect(after.tasks).toEqual(before.tasks);
    expect(after.audit).toHaveLength(before.audit.length + 1);
    await refused(() => unretire(taskId), GONE);
    await refused(
      () =>
        t.mutation(api.onboarding.renameTask, {
          token: hr.token,
          taskId,
          title: "New",
        }),
      "This task is a video in Resources. Change its name or its files there.",
    );
  });
});

describe("bringing back a video without resources.manage", () => {
  test("a hidden video gives the same answers as one they see", async () => {
    const [hidden, shared, used, gone] = [
      await newVideo(),
      await newVideo(),
      await newVideo(),
      await newVideo(),
    ];
    for (const { taskId } of [hidden, shared, gone]) await retire(taskId);
    await remove(gone.id);
    await t.run(async (ctx) => {
      await ctx.db.patch(shared.id, { people: [hr.id] });
      await ctx.db.insert("permissionOverrides", {
        ...{ userId: hr.id, permission: "resources.manage", effect: "deny" },
        ...{ reason: "test", grantedBy: hr.id, createdAt: 1 },
      });
    });
    const { token } = hr;
    const sees = (id: Id<"resources">) =>
      t.query(api.resources.get, { token, id });
    expect(await sees(hidden.id)).toBeNull();
    expect(await sees(shared.id)).not.toBeNull();
    for (const { taskId } of [hidden, shared]) {
      await refused(
        () => unretire(taskId),
        "Only somebody who manages Resources can bring this video back.",
      );
    }
    // As before, also for who may not bring one back.
    await refused(() => unretire(gone.taskId), GONE);
    const before = await stored();
    expect(await unretire(used.taskId)).toBeNull();
    expect(await stored()).toEqual(before);
    await retire(used.taskId);
    expect(await isActive(used.taskId)).toBe(false);
  });
});

describe("a task whose resource is already gone", () => {
  test("is retired everywhere, whatever its row says, and can't come back", async () => {
    const { id, taskId } = await newVideo();
    const other = await newVideo();
    await t.run((ctx) => ctx.db.delete(id));
    expect(await isActive(taskId)).toBe(false);
    expect(await isActive(other.taskId)).toBe(true);
    const before = await stored();
    await retire(taskId);
    expect(await stored()).toEqual(before);
    await refused(() => unretire(taskId), GONE);

    // One that is there still goes and comes back.
    await retire(other.taskId);
    expect(await isActive(other.taskId)).toBe(false);
    await unretire(other.taskId);
    expect(await isActive(other.taskId)).toBe(true);
  });

  test("can't be given", async () => {
    const { id } = await newVideo();
    // A document that points at a video, so no other rule for videos refuses it.
    const taskId = await t.run(async (ctx) => {
      const made = await saveDocument(ctx, hr.id, {
        kind: "acknowledge",
        title: "A page",
        audience: "both",
        files: {
          bucket: "signing",
          file: { key: "page", sha256: "a".repeat(64), bytes: 9 },
        },
      });
      await ctx.db.patch(made, { resourceId: id });
      await ctx.db.delete(id);
      return made;
    });
    await refused(
      () =>
        t.run(async (ctx) =>
          assignVersion(
            ctx,
            await requireSession(ctx, hr.token),
            hr.id,
            taskId,
          ),
        ),
      "A page is no longer in use. Untick it.",
    );
  });
});
