import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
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

/** What the tests change in the mocks below. */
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
// The real wording can still be a draft, which nobody can sign.
vi.mock("./lib/consent", async (original) => ({
  ...(await original<object>()),
  checkedWording: async () => ({
    ...{ version: "v1", wording: "TEST", sha256: await sha256Hex("TEST") },
  }),
}));

type Signed = Awaited<ReturnType<typeof person>>;
type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;

const PASSWORD = "a-long-enough-password";
const STATEMENT = "I received the example.";
const CONTENT = "A made-up paper.";

let t: T;
let hr: Signed;
/** The two accounts that run signing. HR isn't one. */
let owner: Signed;
let developer: Signed;
/** An employee without a work type, who was given nothing yet. */
let worker: Signed;
beforeEach(async () => {
  Object.assign(fake, { videos: false });
  vi.mocked(askToReadFiles).mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  t = setup();
  hr = await person(t, "hr");
  owner = await person(t, "owner");
  developer = await person(t, "developer");
  worker = await person(t, "employee");
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer.id);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A document with a real file. One to sign is approved too. */
const make = (
  title: string,
  kind: "sign" | "acknowledge" = "acknowledge",
  audience: Audience = "both",
): Promise<TaskId> =>
  t.run(async (ctx) => {
    const blob = new Blob([CONTENT]);
    const key = await ctx.storage.store(blob);
    const sha256 = await sha256Hex(CONTENT);
    const taskId = await saveDocument(ctx, owner.id, {
      ...{ title, kind, audience },
      files: { bucket: "signing", file: { key, sha256, bytes: blob.size } },
    });
    const versionId = (await ctx.db.get(taskId))?.currentVersion;
    if (kind === "sign" && versionId) {
      await ctx.db.insert("signVersions", {
        ...{ versionId, act: "received", statement: STATEMENT },
        ...{ editionLabel: "1.0", editionDate: 0, pages: 1 },
        ...(await approvedConsent()),
      });
    }
    return taskId;
  });
const makePaper = () => make("Example paper", "sign", "contractor");
/** As `w9Task.make` saves it, but with another file than the official form. */
async function makeW9(): Promise<TaskId> {
  const taskId = await make("W-9", "acknowledge", "contractor");
  await t.run((ctx) => ctx.db.patch(taskId, { kind: "taxform" }));
  return taskId;
}
/** A video in Resources, shared with nobody. */
async function makeVideo(name: string): Promise<TaskId> {
  const { token } = developer;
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
const versionOf = (taskId: TaskId) =>
  t.run(async (ctx) => {
    const id = (await ctx.db.get(taskId))?.currentVersion;
    const version = id && (await ctx.db.get(id));
    if (!version) throw new Error("no version");
    return version;
  });
/** As if the server had read the video's file. */
async function read(taskId: TaskId) {
  const { file } = await versionOf(taskId);
  await t.run((ctx) =>
    ctx.db.insert("onboardingFiles", {
      ...{ key: file.key, state: "ready", etag: "e", size: 9 },
      ...{ readAt: 1, lengthMs: 61_000 },
    }),
  );
}

const list = (role: Role, workType: WorkType, taskIds: TaskId[]) =>
  t.run((ctx) =>
    ctx.db.insert("onboardingDefaults", {
      ...{ role, workType, taskIds, updatedAt: 0 },
    }),
  );
const change = (id: UserId, fields: Partial<Doc<"adminUsers">>) =>
  t.run((ctx) => ctx.db.patch(id, fields));
const rows = <N extends "onboardingAssignments" | "auditLog" | "adminUsers">(
  name: N,
) => t.run((ctx: MutationCtx) => ctx.db.query(name).collect());
const tasksOf = async (userId: UserId) =>
  (await rows("onboardingAssignments"))
    .filter((row) => row.userId === userId)
    .sort((a, b) => a.order - b.order);
const idsOf = async (userId: UserId) =>
  (await tasksOf(userId)).map(({ taskId }) => taskId);

const NEW = { email: "sam@example.com", name: "Sam Example" };
const invite = (
  role: Role = "employee",
  workType: WorkType = "contractor",
  by = hr,
) => t.action(api.people.invite, { ...NEW, token: by.token, role, workType });
const invited = async () => {
  const user = (await rows("adminUsers")).find((u) => u.email === NEW.email);
  if (!user) throw new Error("nobody was invited");
  return user._id;
};
const setType = (workType: WorkType, by = hr) =>
  t.mutation(api.people.setWorkType, {
    ...{ token: by.token, userId: worker.id, workType },
  });
const setRole = (role: Role, by = owner) =>
  t.mutation(api.people.setRole, {
    ...{ token: by.token, userId: worker.id, role },
  });
const turnOn = () =>
  t.action(api.accounts.turnOn, { token: hr.token, userId: worker.id });

describe("the four places", () => {
  test("an invite gives the list in its order, required and without a date", async () => {
    const [first, second] = [await make("First"), await make("Second")];
    await list("employee", "contractor", [second, first]);
    await list("employee", "employee", [first]);
    const extra = { taskIds: [first] };
    await expect(
      t.action(api.people.invite, {
        ...{ ...NEW, ...extra, token: hr.token },
        ...{ role: "employee", workType: "contractor" },
      }),
    ).rejects.toThrow();

    expect(await invite()).toEqual({
      ...{ emailed: false, email: "refused", given: 2 },
    });
    const userId = await invited();
    const saved = await tasksOf(userId);
    expect(saved).toEqual(
      [second, first].map((taskId, index) => ({
        ...{ _id: expect.any(String), _creationTime: expect.any(Number) },
        ...{ userId, taskId, versionId: expect.any(String) },
        ...{ kind: "acknowledge", order: index + 1, assignedBy: hr.id },
        ...{ assignedAt: expect.any(Number), state: "open" },
      })),
    );
    const audit = await rows("auditLog");
    expect(
      audit.filter(({ action }) => action === "onboarding.assigned"),
    ).toMatchObject(
      saved.map(({ _id, taskId, versionId }) => ({
        ...{ actorId: hr.id, targetId: userId },
        after: {
          ...{ assignmentId: _id, taskId, versionId },
          ...{ from: "defaultList", role: "hr" },
        },
      })),
    );
  });

  test("HR invites an HR, and a video on the list comes too", async () => {
    fake.videos = true;
    const [page, video] = [await make("Page"), await makeVideo("Clip")];
    await read(video);
    await list("hr", "employee", [page, video]);
    expect(await invite("hr", "employee")).not.toHaveProperty("notGiven");
    expect(await idsOf(await invited())).toEqual([page, video]);
  });

  test("a work type gives only what they never had, and closes nothing", async () => {
    const [open, closed, fresh] = [
      await make("Open"),
      await make("Closed"),
      await make("Fresh"),
    ];
    await list("employee", "employee", [open, closed]);
    await list("employee", "contractor", [closed, fresh, open]);
    await setType("employee");
    const shut = (await tasksOf(worker.id))[1];
    if (!shut) throw new Error("nothing was given");
    await t.mutation(api.onboarding.closeTask, {
      ...{ token: hr.token, assignmentId: shut._id, reason: "Not needed" },
    });
    const before = await tasksOf(worker.id);

    expect(await setType("contractor")).toEqual({ given: 1, notGiven: [] });
    const after = await tasksOf(worker.id);
    expect(after.slice(0, 2)).toEqual(before);
    expect(after.slice(2)).toMatchObject([{ taskId: fresh, order: 3 }]);
  });

  test("a role gives the list of the new role, with the work type it fills in", async () => {
    const [page, other] = [await make("Page"), await make("Other")];
    await list("manager", "contractor", [page]);
    await list("employee", "contractor", [other]);
    expect(await setRole("manager")).toEqual({ given: 1, notGiven: [] });
    expect(await idsOf(worker.id)).toEqual([page]);
  });

  test("the same role or work type again gives nothing, a real change does", async () => {
    const page = await make("Page");
    await change(worker.id, { workType: "contractor" });
    await list("employee", "contractor", [page]);
    await setType("contractor");
    await setRole("employee");
    expect(await idsOf(worker.id)).toEqual([]);
    await setRole("manager");
    await setRole("employee");
    expect(await idsOf(worker.id)).toEqual([page]);
  });

  test("an account that is off gets nothing until it is turned on", async () => {
    const page = await make("Page");
    await list("employee", "contractor", [page]);
    await change(worker.id, { status: "deactivated" });
    expect(await setType("contractor")).toEqual({ notGiven: [] });
    expect(await idsOf(worker.id)).toEqual([]);
    expect(await turnOn()).toEqual({ on: "now", email: "refused", given: 1 });
    expect(await idsOf(worker.id)).toEqual([page]);
  });

  test("says 0 for no saved list, and nothing when none is meant for them", async () => {
    expect(await invite()).toMatchObject({ given: 0 });
    // An owner without a work type gets no list.
    expect(await setRole("owner")).toEqual({ notGiven: [] });
  });
});

describe("what can't be given now", () => {
  test("is skipped and named, and the invite goes through", async () => {
    const [retired, paper, w9, video, page] = [
      await make("Retired"),
      await make("Not approved", "sign", "contractor"),
      await makeW9(),
      await makeVideo("Clip"),
      await make("Page"),
    ];
    const payroll = await make("Payroll page", "acknowledge", "employee");
    const { _id: versionId } = await versionOf(paper);
    await t.run(async (ctx) => {
      await ctx.db.patch(retired, { active: false });
      const row = await ctx.db
        .query("signVersions")
        .filter((q) => q.eq(q.field("versionId"), versionId))
        .unique();
      if (row) await ctx.db.delete(row._id);
    });
    await list("employee", "contractor", [
      ...[retired, paper, w9, video, payroll, page],
    ]);
    const answer = await invite();
    expect(answer).toMatchObject({
      given: 1,
      notGiven: [
        { taskId: retired, title: "Retired", reason: "notInUse" },
        { taskId: paper, title: "Not approved", reason: "notApproved" },
        { taskId: w9, title: "W-9", reason: "w9Off" },
        { taskId: video, title: "Clip", reason: "videosOff" },
        { taskId: payroll, title: "Payroll page", reason: "workType" },
      ],
    });
    expect(await tasksOf(await invited())).toMatchObject([
      { taskId: page, order: 1 },
    ]);
    // No file is asked for while videos are refused.
    expect(vi.mocked(askToReadFiles).mock.calls.map(([, v]) => v)).toEqual([
      [],
    ]);
  });

  test("turning an account on names it too", async () => {
    const w9 = await makeW9();
    await list("employee", "contractor", [w9]);
    await change(worker.id, { status: "deactivated", workType: "contractor" });
    expect(await turnOn()).toMatchObject({
      ...{ on: "now", email: "refused", given: 0 },
      notGiven: [{ taskId: w9, reason: "w9Off" }],
    });
  });

  test("a video waits until its file was read, and only who sees it gets its name", async () => {
    fake.videos = true;
    const [ready, waiting] = [
      await makeVideo("Ready"),
      await makeVideo("Clip"),
    ];
    await read(ready);
    await list("employee", "contractor", [waiting, ready]);
    await list("employee", "employee", [waiting]);
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        ...{ userId: hr.id, permission: "resources.manage", effect: "deny" },
        ...{ reason: "Example", grantedBy: developer.id, createdAt: 1 },
      }),
    );
    // HR may not give a video by hand now. The list still gives it.
    expect(await setType("contractor")).toEqual({
      given: 1,
      notGiven: [{ taskId: waiting, reason: "notReady" }],
    });
    expect(await idsOf(worker.id)).toEqual([ready]);
    const versions = [await versionOf(waiting), await versionOf(ready)];
    expect(vi.mocked(askToReadFiles).mock.calls).toEqual([
      [expect.anything(), versions, hr.id],
    ]);
    expect(await setType("employee", owner)).toEqual({
      given: 0,
      notGiven: [{ taskId: waiting, title: "Clip", reason: "notReady" }],
    });
  });

  test("any other error stops the invite, and nothing is left of it", async () => {
    const [page, broken] = [await make("Page"), await make("Broken")];
    await t.run((ctx) => ctx.db.patch(broken, { currentVersion: undefined }));
    await list("employee", "contractor", [page, broken]);
    const before = await rows("auditLog");
    await expect(invite()).rejects.toThrow("No current version for task");
    await expect(invited()).rejects.toThrow("nobody was invited");
    expect(await rows("onboardingAssignments")).toEqual([]);
    expect(await rows("auditLog")).toEqual(before);
  });

  test("an error while a task is checked isn't taken for a refusal", async () => {
    const w9 = await makeW9();
    await list("employee", "contractor", [w9]);
    // There is only ever one row, so reading the setting fails.
    const row = { w9On: true, updatedBy: owner.id, updatedAt: 1 };
    await t.run(async (ctx) => {
      await ctx.db.insert("signSettings", row);
      await ctx.db.insert("signSettings", row);
    });
    await expect(setType("contractor")).rejects.toThrow(/unique/);
    const user = await t.run((ctx) => ctx.db.get(worker.id));
    expect(user).not.toHaveProperty("workType");
    expect(await idsOf(worker.id)).toEqual([]);
  });
});

describe("a video they have only as optional", () => {
  beforeEach(() => {
    fake.videos = true;
  });
  const have = (
    taskId: TaskId,
    fields: Partial<Doc<"onboardingAssignments">>,
  ) =>
    t.run(async (ctx) => {
      const id = await saveGiven(ctx, owner.id, worker.id, taskId);
      await ctx.db.patch(id, { required: false, ...fields });
      return id;
    });
  /** A video whose file was read. */
  const ready = async (name: string) => {
    const taskId = await makeVideo(name);
    await read(taskId);
    return taskId;
  };
  const watches = () =>
    t.run((ctx) => ctx.db.query("onboardingWatches").collect());
  const audited = async (action: string) =>
    (await rows("auditLog")).filter((row) => row.action === action);

  test("open becomes required, closed comes again, and finished counts as had", async () => {
    const [started, done, open, closed] = [
      await ready("Started"),
      await ready("Done"),
      await ready("Open"),
      await ready("Closed"),
    ];
    const begun = await have(started, { startedAt: 5 });
    await have(done, { state: "done", finishedAt: 1 });
    await have(open, {});
    await have(closed, { state: "waived" });
    await t.run((ctx) =>
      ctx.db.insert("onboardingWatches", {
        ...{ assignmentId: begun, userId: worker.id, playing: true },
        ...{ furthestMs: 40_000, positionMs: 40_000 },
        ...{ play: 1, report: 4, reportedAt: 9 },
      }),
    );
    const [before, watched] = [await tasksOf(worker.id), await watches()];
    const all = [started, closed, done, open];
    await list("employee", "contractor", all);
    await list("manager", "contractor", all);

    expect(await setType("contractor")).toEqual({ given: 3, notGiven: [] });
    const after = await tasksOf(worker.id);
    const nowRequired = ({
      required: _,
      ...row
    }: Doc<"onboardingAssignments">) => ({
      ...row,
      requiredSince: expect.any(Number),
    });
    expect(after.slice(0, 4)).toEqual(
      before.map((row) => (row.state === "open" ? nowRequired(row) : row)),
    );
    expect(after.slice(4)).toMatchObject([
      { taskId: closed, state: "open", order: 5, assignedBy: hr.id },
    ]);
    expect(after[4]).not.toHaveProperty("required");
    expect(await watches()).toEqual(watched);
    const from = { from: "defaultList", role: "hr" };
    expect(
      (await audited("onboarding.madeRequired")).map(
        ({ actorId, targetId, after }) => ({ actorId, targetId, after }),
      ),
    ).toEqual(
      [before[0], before[2]].map((row) => ({
        ...{ actorId: hr.id, targetId: worker.id },
        after: {
          ...{ assignmentId: row?._id, taskId: row?.taskId },
          ...{ versionId: row?.versionId, ...from },
        },
      })),
    );
    expect(await audited("onboarding.assigned")).toMatchObject([
      { after: { taskId: closed, ...from } },
    ]);

    // The same list again changes nothing.
    expect(await setRole("manager")).toEqual({ given: 0, notGiven: [] });
    expect(await tasksOf(worker.id)).toEqual(after);
  });

  test.each([
    ["a role", () => setRole("manager")],
    ["a work type", () => setType("contractor")],
    ["turning on", () => turnOn()],
  ])("becomes required after %s, and counts as given", async (how, go) => {
    const clip = await ready("Clip");
    const row = await have(clip, {});
    await list("employee", "contractor", [clip]);
    await list("manager", "contractor", [clip]);
    if (how === "turning on") {
      await change(worker.id, { status: "deactivated" });
    }
    expect(await go()).toMatchObject({ given: 1 });
    const [now, ...others] = await tasksOf(worker.id);
    expect(others).toEqual([]);
    expect(now).toMatchObject({ _id: row, state: "open" });
    expect(now).not.toHaveProperty("required");
  });

  test("stays optional and is named when it can't be required now", async () => {
    const [retired, clip, page] = [
      await ready("Retired"),
      await ready("Clip"),
      await make("Page"),
    ];
    await t.run((ctx) => ctx.db.patch(retired, { active: false }));
    await have(retired, {});
    await have(clip, {});
    const before = await tasksOf(worker.id);
    await list("employee", "contractor", [retired, clip, page]);
    fake.videos = false;
    expect(await setType("contractor")).toEqual({
      given: 1,
      notGiven: [
        { taskId: retired, title: "Retired", reason: "notInUse" },
        { taskId: clip, title: "Clip", reason: "videosOff" },
      ],
    });
    const after = await tasksOf(worker.id);
    expect(after.slice(0, 2)).toEqual(before);
    expect(after.slice(2)).toMatchObject([{ taskId: page, order: 3 }]);
  });

  test("waits for its files, which are asked for", async () => {
    const clip = await makeVideo("Clip");
    await have(clip, {});
    const before = await tasksOf(worker.id);
    await list("employee", "contractor", [clip]);
    expect(await setType("contractor")).toEqual({
      given: 0,
      notGiven: [{ taskId: clip, title: "Clip", reason: "notReady" }],
    });
    expect(await tasksOf(worker.id)).toEqual(before);
    expect(vi.mocked(askToReadFiles).mock.calls).toEqual([
      [expect.anything(), [await versionOf(clip)], hr.id],
    ]);
  });
});

describe("somebody who may not see the person's tasks", () => {
  /** One that is given and one that can't be, on the list of this role. */
  let page: TaskId;
  const listFor = async (role: Role) => {
    page = await make("Page");
    await list(role, "contractor", [page, await makeW9()]);
  };
  /** They got the page, with its audit row. */
  const expectGiven = async (userId: UserId) => {
    const saved = await tasksOf(userId);
    expect(saved).toMatchObject([{ taskId: page, assignedBy: hr.id }]);
    const audit = (await rows("auditLog")).filter(
      ({ action, targetId }) =>
        action === "onboarding.assigned" && targetId === userId,
    );
    expect(audit).toMatchObject([
      {
        actorId: hr.id,
        after: {
          ...{ assignmentId: saved[0]?._id, taskId: page },
          ...{ from: "defaultList", role: "hr" },
        },
      },
    ]);
  };

  test.each(["hr", "owner", "developer"] as const)(
    "turns on an account with the role %s and hears only that it is on",
    async (role) => {
      await listFor(role);
      const userId = await t.run((ctx) =>
        ctx.db.insert("adminUsers", {
          ...{ ...NEW, role, workType: "contractor", createdAt: 0 },
          status: "deactivated",
        }),
      );
      const { token } = hr;
      expect(
        await t.action(api.accounts.turnOn, {
          ...{ token, userId, password: PASSWORD },
        }),
      ).toStrictEqual({ on: "now", email: "refused" });
      await expectGiven(userId);
    },
  );

  test("invites somebody of their own role and hears only about the email", async () => {
    await listFor("hr");
    expect(await invite("hr")).toStrictEqual({
      ...{ emailed: false, email: "refused" },
    });
    await expectGiven(await invited());
  });

  test("hears nothing either when no list is saved", async () => {
    expect(await invite("hr")).toStrictEqual({
      ...{ emailed: false, email: "refused" },
    });
  });

  test("gives somebody their own role and hears nothing about tasks", async () => {
    await listFor("hr");
    expect(await setRole("hr", hr)).toStrictEqual({ notGiven: [] });
    await expectGiven(worker.id);
  });

  test("changes a work type without the right to Onboarding and hears nothing about tasks", async () => {
    await listFor("employee");
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        ...{ userId: hr.id, permission: "onboarding.manage", effect: "deny" },
        ...{ reason: "Example", grantedBy: developer.id, createdAt: 1 },
      }),
    );
    expect(await setType("contractor")).toStrictEqual({ notGiven: [] });
    await expectGiven(worker.id);
  });
});

describe("a document to sign", () => {
  test("an invited contractor gets it, and can open and sign it once the account is active", async () => {
    const paper = await makePaper();
    await list("employee", "contractor", [paper]);
    const { link, userId } = await t.mutation(internal.people.prepareInvite, {
      ...{ ...NEW, token: hr.token, role: "employee", workType: "contractor" },
    });
    const [task] = await tasksOf(userId);
    if (!task) throw new Error("nothing was given");
    const assignmentId = task._id;
    expect(task).toMatchObject({ taskId: paper, assignedBy: hr.id });
    const audit = await rows("auditLog");
    const user = await t.run((ctx) => ctx.db.get(userId));
    expect(
      audit.find((r) => r.action === "onboarding.assigned")?.after,
    ).toEqual({
      ...{ assignmentId, taskId: paper, versionId: task.versionId },
      ...{ from: "defaultList", role: "hr", email: NEW.email },
      ...{ accountCreatedAt: user?.createdAt, invitedBy: { userId: hr.id } },
    });

    // Nobody can sign in to it yet.
    const signIn = { email: NEW.email, password: PASSWORD };
    expect(await t.mutation(api.auth.login, signIn)).toMatchObject({
      ok: false,
    });
    const secret = new URL(link).searchParams.get("token") ?? "";
    await t.mutation(api.auth.setPassword, {
      ...{ token: secret, password: PASSWORD },
    });
    const { token } = await t.mutation(api.auth.login, signIn);
    if (!token) throw new Error("not signed in");
    // Only an active account opens it, also with a session.
    await change(userId, { status: "invited" });
    await expect(
      t.action(api.papers.open, { token, assignmentId }),
    ).rejects.toThrow(ConvexError);
    await change(userId, { status: "active" });
    await t.action(api.papers.open, { token, assignmentId });
    await t.mutation(api.signing.confirmPassword, {
      ...{ token, assignmentId, password: PASSWORD },
    });
    await t.action(api.papers.sign, {
      ...{ token, assignmentId, typedName: "Sam Example", act: "received" },
      shownSha256: await sha256Hex(CONTENT),
      statementSha256: await sha256Hex(STATEMENT),
      ...{ consentVersion: "v1", consentSha256: await sha256Hex("TEST") },
    });
    expect(await tasksOf(userId)).toMatchObject([{ state: "done" }]);
  });

  test("isn't given to somebody on payroll, also when it is marked for both", async () => {
    const both = await make("For both", "sign", "both");
    const paper = await makePaper();
    await list("employee", "employee", [both, paper]);
    expect(await setType("employee")).toEqual({
      given: 0,
      notGiven: [
        { taskId: both, title: "For both", reason: "workType" },
        { taskId: paper, title: "Example paper", reason: "workType" },
      ],
    });
    expect(await idsOf(worker.id)).toEqual([]);
  });

  test("one that was closed isn't given again", async () => {
    const [paper, page] = [await makePaper(), await make("Page")];
    await list("employee", "contractor", [paper]);
    await list("manager", "contractor", [paper, page]);
    await setType("contractor");
    const [task] = await tasksOf(worker.id);
    if (!task) throw new Error("nothing was given");
    await t.mutation(api.onboarding.closeTask, {
      ...{ token: owner.token, assignmentId: task._id, reason: "A mistake" },
    });
    await setRole("manager");
    expect(await tasksOf(worker.id)).toMatchObject([
      { taskId: paper, state: "waived" },
      { taskId: page, state: "open" },
    ]);
  });

  test("HR can't bring back a stopped one, so the list goes without it, and the two accounts can", async () => {
    const [paper, film] = [await makePaper(), await makeVideo("How to")];
    await list("employee", "contractor", [paper]);
    const bringBack = (taskId: TaskId, { token }: Signed) =>
      t.mutation(api.onboarding.unretireTask, { token, taskId });
    const stop = (taskId: TaskId, { token }: Signed) =>
      t.mutation(api.onboarding.retireTask, { token, taskId });
    const saved = async () => ({
      task: await t.run((ctx) => ctx.db.get(paper)),
      audit: await rows("auditLog"),
    });

    await stop(paper, owner);
    const before = await saved();
    await expect(bringBack(paper, hr)).rejects.toMatchObject({
      data: "Only an account that runs signing can bring this document back.",
    });
    expect(await saved()).toEqual(before);
    expect(await invite()).toMatchObject({
      notGiven: [{ taskId: paper, title: "Example paper", reason: "notInUse" }],
    });
    expect(await idsOf(await invited())).toEqual([]);

    // HR stops and brings back a video as before.
    await stop(film, hr);
    await bringBack(film, hr);
    expect(await t.run((ctx) => ctx.db.get(film))).toMatchObject({
      active: true,
    });

    for (const by of [owner, developer]) {
      await stop(paper, hr);
      await bringBack(paper, by);
      expect((await saved()).task).toMatchObject({ active: true });
    }
    await setType("contractor");
    expect(await idsOf(worker.id)).toEqual([paper]);
  });
});
