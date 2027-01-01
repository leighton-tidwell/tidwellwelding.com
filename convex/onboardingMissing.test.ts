import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import type { Audience, WorkType } from "./lib/onboarding";
import { askToReadFiles } from "./lib/onboardingFiles";
import type { Role } from "./lib/permissions";
import {
  approvedConsent,
  person,
  saveDocument,
  saveGiven,
  setup,
  type T,
} from "./testing.setup";

/** What the tests change in the mock below. */
const fake = vi.hoisted(() => ({ videos: false }));
vi.mock("./lib/videosCanBeGiven", async (original) => {
  const real = await original<typeof import("./lib/videosCanBeGiven")>();
  return {
    requireVideosCanBeGiven: () =>
      fake.videos ? undefined : real.requireVideosCanBeGiven(),
  };
});
vi.mock("./lib/onboardingFiles", async (original) => ({
  ...(await original<object>()),
  askToReadFiles: vi.fn(),
}));

type Signed = Awaited<ReturnType<typeof person>>;
type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;

const NO_ACCESS = "You do not have access to that.";
const NOT_MISSING =
  "This isn't on their default list any more, or they had it already.";
const HIDDEN = "Somebody who can see this video in Resources has to give it.";

let t: T;
let hr: Signed;
let owner: Signed;
/** An employee who works as a contractor and was given nothing yet. */
let worker: Signed;
beforeEach(async () => {
  Object.assign(fake, { videos: false });
  vi.mocked(askToReadFiles).mockReset();
  t = setup();
  hr = await person(t, "hr");
  owner = await person(t, "owner");
  worker = await person(t, "employee");
  await change(worker.id, { workType: "contractor" });
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** A document, each with a file of its own. One to sign is approved too. */
const make = (
  title: string,
  kind: "sign" | "acknowledge" = "acknowledge",
  audience: Audience = "both",
): Promise<TaskId> =>
  t.run(async (ctx) => {
    const sha256 = await sha256Hex(title);
    const taskId = await saveDocument(ctx, owner.id, {
      ...{ title, kind, audience },
      files: { bucket: "signing", file: { key: title, sha256, bytes: 9 } },
    });
    const versionId = (await ctx.db.get(taskId))?.currentVersion;
    if (kind === "sign" && versionId) {
      await ctx.db.insert("signVersions", {
        ...{ versionId, act: "received", statement: "I received it." },
        ...{ editionLabel: "1.0", editionDate: 0, pages: 1 },
        ...(await approvedConsent()),
      });
    }
    return taskId;
  });
const makePay = () => make("Example pay agreement", "sign", "contractor");
/** A video in Resources, shared with nobody. */
async function makeVideo(name: string): Promise<TaskId> {
  const { token } = owner;
  const what = "video" as const;
  const file = await t.mutation(api.resources.startUpload, {
    ...{ token, what, size: 9 },
  });
  await t.mutation(api.resources.finishUpload, { token, id: file });
  const resourceId = await t.mutation(api.resources.create, {
    ...{ token, name, kind: what, file, topic: "Time clock" },
    ...{ description: "", credit: "", roles: [], people: [] },
  });
  const task = await t.run((ctx) =>
    ctx.db
      .query("onboardingTasks")
      .withIndex("by_resource", (q) => q.eq("resourceId", resourceId))
      .unique(),
  );
  if (!task) throw new Error("no task for the video");
  // Saving it asked for its file too.
  vi.mocked(askToReadFiles).mockClear();
  return task._id;
}
/** HR sees only the videos that are shared with them. */
const hideVideos = () =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      ...{ userId: hr.id, permission: "resources.manage", effect: "deny" },
      ...{ reason: "Example", grantedBy: owner.id, createdAt: 1 },
    }),
  );

const list = (role: Role, workType: WorkType, taskIds: TaskId[]) =>
  t.run((ctx) =>
    ctx.db.insert("onboardingDefaults", {
      ...{ role, workType, taskIds, updatedAt: 0 },
    }),
  );
const change = (id: UserId, fields: Partial<Doc<"adminUsers">>) =>
  t.run((ctx) => ctx.db.patch(id, fields));
const given = () =>
  t.run((ctx) => ctx.db.query("onboardingAssignments").collect());
const missing = (by = hr) =>
  t.query(api.onboardingMissing.list, { token: by.token });
/** The names of who is listed. */
const names = async (by = hr) => (await missing(by)).map(({ name }) => name);
const give = (taskId: TaskId, userId = worker.id, by = hr) =>
  t.mutation(api.onboardingMissing.giveNow, {
    ...{ token: by.token, userId, taskId },
  });

describe("what somebody misses", () => {
  test("comes with why it can't be given now, and giving it says the same", async () => {
    const page = await make("Page");
    const retired = await make("Retired");
    const withdrawn = await make("Withdrawn");
    const w9 = await make("W-9", "acknowledge", "contractor");
    const payroll = await make("Payroll page", "acknowledge", "employee");
    const video = await makeVideo("Clip");
    const paper = await make("Not approved", "sign", "contractor");
    await t.run(async (ctx) => {
      await ctx.db.patch(retired, { active: false });
      await ctx.db.patch(w9, { kind: "taxform" });
      const sha256 = await sha256Hex("Withdrawn");
      await ctx.db.insert("signWithdrawals", { sha256, at: 1 });
      for (const row of await ctx.db.query("signVersions").collect()) {
        await ctx.db.patch(row._id, { consentVersion: "older" });
      }
    });
    const stopped = [
      { taskId: retired, title: "Retired", reason: "notInUse" },
      { taskId: withdrawn, title: "Withdrawn", reason: "withdrawn" },
      { taskId: w9, title: "W-9", reason: "w9Off" },
      { taskId: payroll, title: "Payroll page", reason: "workType" },
      { taskId: video, title: "Clip", reason: "videosOff" },
      { taskId: paper, title: "Not approved", reason: "notApproved" },
    ];
    await list("employee", "contractor", [
      ...stopped.map(({ taskId }) => taskId),
      page,
    ]);

    expect(await missing()).toEqual([
      {
        ...{ userId: worker.id, name: "employee" },
        ...{ role: "employee", workType: "contractor" },
        tasks: [...stopped, { taskId: page, title: "Page" }],
      },
    ]);
    for (const task of stopped) {
      expect(await give(task.taskId)).toEqual({ notGiven: [task] });
    }
    expect(await given()).toEqual([]);
  });

  test("a video whose files weren't read isn't ready, and pressing asks for them", async () => {
    fake.videos = true;
    const video = await makeVideo("Clip");
    await list("employee", "contractor", [video]);
    const task = { taskId: video, title: "Clip", reason: "notReady" };
    expect(await missing()).toMatchObject([{ tasks: [task] }]);
    expect(askToReadFiles).not.toHaveBeenCalled();
    expect(await give(video)).toEqual({ notGiven: [task] });
    expect(vi.mocked(askToReadFiles).mock.calls).toEqual([
      [expect.anything(), [expect.objectContaining({ taskId: video })], hr.id],
    ]);
  });

  test("a video the caller can't see has no title, and they can't give it", async () => {
    fake.videos = true;
    const video = await makeVideo("Clip");
    await list("employee", "contractor", [video]);
    await hideVideos();
    const task = { taskId: video, reason: "notReady" };
    expect((await missing())[0]?.tasks).toEqual([task]);
    expect(await give(video)).toEqual({ notGiven: [task] });

    const file = await t.run(async (ctx) => {
      const version = await ctx.db
        .query("onboardingVersions")
        .withIndex("by_task", (q) => q.eq("taskId", video))
        .unique();
      if (!version) throw new Error("no version");
      return version.file;
    });
    await t.run((ctx) =>
      ctx.db.insert("onboardingFiles", {
        ...{ key: file.key, state: "ready", etag: "e", size: 9 },
        ...{ readAt: 1, lengthMs: 61_000 },
      }),
    );
    // Nothing else stands in the way now.
    expect((await missing())[0]?.tasks).toEqual([{ taskId: video }]);
    await expect(give(video)).rejects.toThrow(HIDDEN);
    expect(await given()).toEqual([]);
    expect(await give(video, worker.id, owner)).toEqual({ notGiven: [] });
    expect(await given()).toMatchObject([{ taskId: video }]);
  });

  test("a video that was deleted in Resources isn't in use, for everybody", async () => {
    fake.videos = true;
    const video = await makeVideo("Clip");
    await list("employee", "contractor", [video]);
    const id = (await t.run((ctx) => ctx.db.get(video)))?.resourceId;
    if (!id) throw new Error("not in Resources");
    await t.mutation(api.resources.remove, {
      ...{ token: owner.token, id, typedName: "Clip" },
    });
    const task = { taskId: video, reason: "notInUse" };
    for (const by of [hr, owner]) {
      expect((await missing(by))[0]?.tasks).toEqual([task]);
      expect(await give(video, worker.id, by)).toEqual({ notGiven: [task] });
    }
  });

  test("people on one task each get the reason that is theirs", async () => {
    const pay = await makePay();
    const payroll = await make("Payroll page", "acknowledge", "employee");
    for (const workType of ["contractor", "employee"] as const) {
      await list("employee", workType, [pay, payroll]);
    }
    await list("manager", "contractor", [pay, payroll]);
    // Counts as a contractor, but nobody saved that: no document to sign.
    const unsaved = await person(t, "manager");
    const payee = await t.run((ctx) =>
      ctx.db.insert("adminUsers", {
        ...{ email: "payee@example.com", role: "employee", createdAt: 0 },
        ...{ workType: "employee", status: "active" },
      }),
    );
    const found = await missing();
    const reasons = (id: UserId) =>
      found
        .find(({ userId }) => userId === id)
        ?.tasks.map(({ reason }) => reason);
    expect(reasons(worker.id)).toEqual([undefined, "workType"]);
    expect(reasons(unsaved.id)).toEqual(["workType", "workType"]);
    expect(reasons(payee)).toEqual(["workType", undefined]);
  });

  test("leaves out what they ever had, and who misses nothing", async () => {
    const open = await make("Open");
    const done = await make("Done");
    const closed = await make("Closed");
    const never = await make("Never");
    const all = [closed, never, open, done];
    await list("employee", "contractor", all);
    await t.run(async (ctx) => {
      await saveGiven(ctx, owner.id, worker.id, open);
      const finished = await saveGiven(ctx, owner.id, worker.id, done);
      await ctx.db.patch(finished, { state: "done", finishedAt: 1 });
      const shut = await saveGiven(ctx, owner.id, worker.id, closed);
      await ctx.db.patch(shut, { state: "waived" });
    });
    expect((await missing())[0]?.tasks).toEqual([
      { taskId: never, title: "Never" },
    ]);
    for (const taskId of [open, done, closed]) {
      await expect(give(taskId)).rejects.toThrow(NOT_MISSING);
    }
    expect(await give(never)).toEqual({ notGiven: [] });
    expect(await missing()).toEqual([]);
    expect(await given()).toHaveLength(4);
  });
});

describe("a video they have only as optional", () => {
  beforeEach(() => {
    fake.videos = true;
  });
  const have = (
    taskId: TaskId,
    fields: Partial<Doc<"onboardingAssignments">> = {},
    userId = worker.id,
  ) =>
    t.run(async (ctx) => {
      const id = await saveGiven(ctx, owner.id, userId, taskId);
      await ctx.db.patch(id, { required: false, ...fields });
      return id;
    });
  /** As if the server had read the file of the video's current version. */
  const read = (taskId: TaskId) =>
    t.run(async (ctx) => {
      const id = (await ctx.db.get(taskId))?.currentVersion;
      const version = id && (await ctx.db.get(id));
      if (!version) throw new Error("no version");
      await ctx.db.insert("onboardingFiles", {
        ...{ key: version.file.key, state: "ready", etag: "e", size: 9 },
        ...{ readAt: 1, lengthMs: 61_000 },
      });
    });

  test("is missing while open or closed, and giving it agrees in every state", async () => {
    const titles = ["Open", "Closed", "Done", "Required"];
    const [open, closed, done, required] = [
      await makeVideo("Open"),
      await makeVideo("Closed"),
      await makeVideo("Done"),
      await makeVideo("Required"),
    ];
    const all = [open, closed, done, required];
    for (const taskId of all) await read(taskId);
    const row = await have(open);
    await have(closed, { state: "waived" });
    await have(done, { state: "done", finishedAt: 1 });
    await have(required, { state: "waived", required: undefined });
    await list("employee", "contractor", all);

    expect((await missing())[0]?.tasks).toEqual([
      { taskId: open, title: titles[0] },
      { taskId: closed, title: titles[1] },
    ]);
    for (const taskId of [open, closed]) {
      expect(await give(taskId)).toEqual({ notGiven: [] });
    }
    expect(await missing()).toEqual([]);
    const after = await given();
    expect(after).toHaveLength(5);
    expect(after.find(({ _id }) => _id === row)).not.toHaveProperty("required");
    for (const taskId of all) {
      await expect(give(taskId)).rejects.toThrow(NOT_MISSING);
    }
    expect(await given()).toEqual(after);
  });

  test("who started it keeps that version, so its files count for them and not for others", async () => {
    const clip = await makeVideo("Clip");
    await read(clip);
    const manager = await person(t, "manager");
    await change(manager.id, { workType: "contractor" });
    const unstarted = await t.run((ctx) =>
      ctx.db.insert("adminUsers", {
        ...{ email: "sam@example.com", role: "employee", createdAt: 0 },
        ...{ workType: "contractor", status: "active" },
      }),
    );
    await have(clip, { startedAt: 5 });
    // From before `startedAt`: only the row of their place says so.
    const older = await have(clip, {}, manager.id);
    await have(clip, {}, unstarted);
    await t.run(async (ctx) => {
      await ctx.db.insert("onboardingWatches", {
        ...{ assignmentId: older, userId: manager.id, playing: true },
        ...{ furthestMs: 1, positionMs: 1, play: 1, report: 1, reportedAt: 1 },
      });
      // New files that weren't read yet.
      const task = await ctx.db.get(clip);
      const current =
        task?.currentVersion && (await ctx.db.get(task.currentVersion));
      if (!current) throw new Error("no version");
      const { _id, _creationTime, ...fields } = current;
      const currentVersion = await ctx.db.insert("onboardingVersions", {
        ...{ ...fields, number: 2, file: { key: "new-file" } },
      });
      await ctx.db.patch(clip, { currentVersion });
    });
    await list("employee", "contractor", [clip]);
    await list("manager", "contractor", [clip]);

    const notReady = { taskId: clip, title: "Clip", reason: "notReady" };
    const found = await missing();
    const tasksOf = (id: UserId) =>
      found.find(({ userId }) => userId === id)?.tasks;
    expect(tasksOf(unstarted)).toEqual([notReady]);
    for (const id of [worker.id, manager.id]) {
      expect(tasksOf(id)).toEqual([{ taskId: clip, title: "Clip" }]);
      expect(await give(clip, id)).toEqual({ notGiven: [] });
    }
    expect(await give(clip, unstarted)).toEqual({ notGiven: [notReady] });
    expect((await given()).map(({ required }) => required)).toEqual([
      ...[undefined, undefined, false],
    ]);
  });

  test("isn't made required by somebody who can't see it", async () => {
    const clip = await makeVideo("Clip");
    await read(clip);
    await have(clip);
    const before = await given();
    await list("employee", "contractor", [clip]);
    await hideVideos();
    expect((await missing())[0]?.tasks).toEqual([{ taskId: clip }]);
    await expect(give(clip)).rejects.toThrow(HIDDEN);
    expect(await given()).toEqual(before);
  });
});

describe("who can be given something", () => {
  test("only people below the caller whose account is on", async () => {
    const page = await make("Page");
    const manager = await person(t, "manager");
    const developer = await person(t, "developer");
    for (const role of ["employee", "manager", "hr", "owner"] as const) {
      await list(role, "contractor", [page]);
    }
    for (const { id } of [hr, owner, manager]) {
      await change(id, { workType: "contractor" });
    }
    expect(await names()).toEqual(["employee", "manager"]);
    expect(await names(developer)).toEqual([
      ...["employee", "hr", "manager", "owner"],
    ]);

    await change(manager.id, { status: "deactivated" });
    expect(await names()).toEqual(["employee"]);
    const gone = worker.id;
    for (const id of [hr.id, owner.id, manager.id]) {
      await expect(give(page, id)).rejects.toThrow(NO_ACCESS);
    }
    // Another HR isn't below this one.
    await change(gone, { role: "hr" });
    expect(await names()).toEqual([]);
    await expect(give(page, gone)).rejects.toThrow(NO_ACCESS);
    await t.run((ctx) => ctx.db.delete(gone));
    await expect(give(page, gone)).rejects.toThrow(NO_ACCESS);
    expect(await given()).toEqual([]);
  });

  test("nobody without the right to manage onboarding sees or gives anything", async () => {
    const page = await make("Page");
    await list("employee", "contractor", [page]);
    const manager = await person(t, "manager");
    await expect(missing(manager)).rejects.toThrow(NO_ACCESS);
    await expect(give(page, worker.id, manager)).rejects.toThrow(NO_ACCESS);
    expect(await names()).toEqual(["employee"]);
  });
});

describe("giving one", () => {
  test("HR gives the pay agreement from the list, and nothing else with it", async () => {
    const [page, pay] = [await make("Page"), await makePay()];
    await list("employee", "contractor", [page, pay]);
    expect(await give(pay)).toEqual({ notGiven: [] });
    const [row, ...others] = await given();
    expect(others).toEqual([]);
    expect(row).toEqual({
      ...{ _id: expect.any(String), _creationTime: expect.any(Number) },
      ...{ userId: worker.id, taskId: pay, versionId: expect.any(String) },
      ...{ kind: "sign", order: 1, assignedBy: hr.id },
      ...{ assignedAt: expect.any(Number), state: "open" },
    });
    const audit = await t.run((ctx) => ctx.db.query("auditLog").collect());
    expect(
      audit.filter(({ action }) => action === "onboarding.assigned"),
    ).toMatchObject([
      {
        ...{ actorId: hr.id, targetId: worker.id },
        after: {
          ...{ assignmentId: row?._id, taskId: pay },
          ...{ from: "defaultList", role: "hr" },
          email: "employee@example.com",
        },
      },
    ]);
    expect((await missing())[0]?.tasks).toMatchObject([{ taskId: page }]);
  });

  test("a document to sign that isn't on their list now is refused", async () => {
    const [page, pay] = [await make("Page"), await makePay()];
    // It is on other lists, and on theirs until somebody takes it off.
    await list("manager", "contractor", [pay]);
    await list("employee", "employee", [pay]);
    const theirs = await list("employee", "contractor", [pay, page]);
    expect((await missing())[0]?.tasks).toHaveLength(2);
    await t.run((ctx) => ctx.db.patch(theirs, { taskIds: [page] }));
    await expect(give(pay)).rejects.toThrow(NOT_MISSING);

    await t.run((ctx) => ctx.db.patch(theirs, { taskIds: [pay, page] }));
    await change(worker.id, { workType: "employee" });
    expect(await give(pay)).toMatchObject({
      notGiven: [{ taskId: pay, reason: "workType" }],
    });
    await expect(give(page)).rejects.toThrow(NOT_MISSING);
    // Without a list there is nothing to give.
    await change(worker.id, { role: "manager" });
    await expect(give(pay)).rejects.toThrow(NOT_MISSING);
    expect(await given()).toEqual([]);
  });

  test("two people pressing at once give it once", async () => {
    const pay = await makePay();
    await list("employee", "contractor", [pay]);
    const answers = await Promise.allSettled([
      give(pay),
      give(pay, worker.id, owner),
    ]);
    expect(answers.map(({ status }) => status).toSorted()).toEqual([
      ...["fulfilled", "rejected"],
    ]);
    expect(await given()).toHaveLength(1);
  });
});

test("100 people who miss 20 tasks each stay under half of what Convex allows", async () => {
  fake.videos = true;
  // The dearest kinds to look at, with other tasks on every list.
  for (const role of ["employee", "manager"] as const) {
    for (const workType of ["employee", "contractor"] as const) {
      const taskIds: TaskId[] = [];
      for (let i = 0; i < 20; i++) {
        const title = `${role} ${workType} ${i}`;
        taskIds.push(await (i % 2 ? makeVideo(title) : make(title, "sign")));
      }
      await list(role, workType, taskIds);
      await t.run(async (ctx) => {
        for (let i = 0; i < 25; i++) {
          const userId = await ctx.db.insert("adminUsers", {
            ...{ email: `${role}-${workType}-${i}@example.com`, role },
            ...{ workType, status: "active", createdAt: 0 },
          });
          // An open optional one is looked at for each person.
          for (const [order, taskId] of taskIds.entries()) {
            const task = await ctx.db.get(taskId);
            if (task?.kind !== "video" || !task.currentVersion) continue;
            await ctx.db.insert("onboardingAssignments", {
              ...{ userId, taskId, versionId: task.currentVersion, order },
              ...{ kind: "video", required: false, state: "open" },
              ...{ assignedBy: owner.id, assignedAt: 1 },
            });
          }
        }
      });
    }
  }
  await change(worker.id, { status: "deactivated" });
  const { people, used } = await t.run(async (ctx) => {
    const found = await ctx.runQuery(api.onboardingMissing.list, {
      token: hr.token,
    });
    return { people: found, used: await ctx.meta.getTransactionMetrics() };
  });
  expect(people).toHaveLength(100);
  expect(people.every(({ tasks }) => tasks.length === 20)).toBe(true);
  expect(used.documentsRead.used).toBeLessThan(32_000 / 2);
  expect(used.databaseQueries.used).toBeLessThan(4096 / 2);
});
