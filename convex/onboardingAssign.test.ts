import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import type { Audience, TaskKind, WorkType } from "./lib/onboarding";
import { assignVersion } from "./lib/onboardingAssign";
import { addVersion, makeTask, type TaskFiles } from "./lib/onboardingCatalog";
import type { Permission, Role } from "./lib/permissions";
import {
  person,
  saveDocument,
  saveDocumentVersion,
  saveGiven,
  setup,
  type T,
} from "./testing.setup";

const NO_ACCESS = "You do not have access to that.";
const OFF = "This account is off. Tasks can't be added.";
/** Every file's size. No id or time has this many digits in a row, so finding it
 * in an answer means that a size was returned. */
const FILE_SIZE = 4_321_432_143_214_321;

type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;
type AssignmentId = Id<"onboardingAssignments">;
type Signed = { id: UserId; token: string };

const filesFor = (kind: TaskKind): TaskFiles => {
  const pin = (key: string, digit: string) => ({
    key: `secret/${key}`,
    sha256: digit.repeat(64),
    bytes: FILE_SIZE,
  });
  if (kind !== "video") return { bucket: "signing", file: pin("doc", "a") };
  return {
    bucket: "resources",
    file: pin("video", "a"),
    captions: pin("captions", "b"),
    cover: pin("cover", "c"),
    seconds: 90,
  };
};

let t: T;
let hr: Signed;
/** Somebody below HR, with no session. */
let worker: UserId;
beforeEach(async () => {
  t = setup();
  hr = await person(t, "hr");
  worker = await account({ role: "employee", name: "Pat Example" });
});

afterEach(() => vi.unstubAllEnvs());

const account = (fields: Partial<Doc<"adminUsers">>) =>
  t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      email: `someone-${Math.random()}@example.com`,
      status: "active",
      createdAt: 1,
      ...fields,
    }),
  );
const setAccount = (id: UserId, fields: Partial<Doc<"adminUsers">>) =>
  t.run((ctx) => ctx.db.patch(id, fields));

const make = (
  title: string,
  kind: TaskKind = "acknowledge",
  audience: Audience | undefined = kind === "video" ? undefined : "both",
): Promise<TaskId> =>
  t.run(async (ctx) => {
    const task = { title, audience, files: filesFor(kind) };
    if (kind === "sign" || kind === "acknowledge") {
      return saveDocument(ctx, hr.id, { ...task, kind });
    }
    const access = await requireSession(ctx, hr.token);
    return makeTask(ctx, access, { ...task, kind });
  });
const publish = (
  taskId: TaskId,
  title: string,
  kind: TaskKind = "acknowledge",
) =>
  t.run(async (ctx) => {
    const version = { title, files: filesFor(kind) };
    if (kind !== "video") {
      return saveDocumentVersion(ctx, hr.id, taskId, version);
    }
    const access = await requireSession(ctx, hr.token);
    return addVersion(ctx, access, taskId, version);
  });
/** Says what signing the task's newest version means. */
const means = (taskId: TaskId, act: "received" | "agreed") =>
  t.run(async (ctx) => {
    const version = await ctx.db
      .query("onboardingVersions")
      .withIndex("by_task", (q) => q.eq("taskId", taskId))
      .order("desc")
      .first();
    await ctx.db.insert("signVersions", {
      ...{ versionId: version?._id as Id<"onboardingVersions">, act },
      ...{ statement: "An example.", editionLabel: "1.0", editionDate: 1 },
      ...{ pages: 1, consentVersion: "1", consentSha256: "c".repeat(64) },
    });
  });
const retire = (taskId: TaskId) =>
  t.mutation(api.onboarding.retireTask, { token: hr.token, taskId });

/** Links a video's task to a resource, as saving the resource does. */
const putInResources = (taskId: TaskId): Promise<Id<"resources">> =>
  t.run(async (ctx) => {
    const id = await ctx.db.insert("resources", {
      ...{ kind: "video", name: "Clip", topic: "Time clock" },
      ...{ file: "clip-file", captions: "clip-captions", cover: "clip-cover" },
      ...{ roles: [], people: [], createdBy: hr.id, updatedAt: 1 },
    });
    await ctx.db.patch(taskId, { resourceId: id });
    return id;
  });

const assign = (
  taskIds: TaskId[],
  userId = worker,
  token = hr.token,
  resources?: { resourceId: Id<"resources">; required?: boolean }[],
) => t.mutation(api.onboarding.assign, { token, userId, taskIds, resources });
const direct = (taskId: TaskId, userId = worker, token = hr.token) =>
  t.run(async (ctx) =>
    assignVersion(ctx, await requireSession(ctx, token), userId, taskId),
  );
const mine = (token = hr.token) => t.query(api.onboarding.mine, { token });
const forPerson = (userId = worker, token = hr.token) =>
  t.query(api.onboarding.forPerson, { token, userId });

/** Saves documents as given by hand, for what a list shows of them: one to sign
 * isn't given here. Returns the ids of the new assignments. */
const giveByHand = (
  taskIds: TaskId[],
  userId = worker,
  by = hr.id,
): Promise<AssignmentId[]> =>
  t.run(async (ctx) => {
    const ids: AssignmentId[] = [];
    for (const taskId of taskIds) {
      ids.push(await saveGiven(ctx, by, userId, taskId));
    }
    return ids;
  });

/** Saves a video as given by hand, to HR and by HR unless `fields` say
 * otherwise: nothing gives one yet. */
const giveVideo = (
  taskId: TaskId,
  fields: Partial<Doc<"onboardingAssignments">> = {},
): Promise<AssignmentId> =>
  t.run(async (ctx) => {
    const task = await ctx.db.get(taskId);
    return await ctx.db.insert("onboardingAssignments", {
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
  });

/** Ends an open assignment by hand: nothing public does it yet. */
const end = (
  id: AssignmentId,
  fields: Partial<Doc<"onboardingAssignments">> = {
    state: "done",
    finishedAt: 2,
  },
) => t.run((ctx) => ctx.db.patch(id, fields));

/** Puts a refusal on an assignment by hand: nothing writes one yet. */
const refuse = (id: AssignmentId) =>
  t.run((ctx) =>
    ctx.db.patch(id, {
      refusal: {
        by: worker,
        at: 5,
        givenOn: 5,
        how: "paper",
        witness: { name: "Wanda Witness" },
      },
    }),
  );

/** Everything giving a task writes, in the order it was written. */
const stored = () =>
  t.run(async (ctx) => ({
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    audit: (await ctx.db.query("auditLog").collect()).filter(
      (row) => row.action === "onboarding.assigned",
    ),
  }));
const NOTHING = { assignments: [], audit: [] };
const given = async () =>
  (await stored()).assignments.map(({ userId, taskId }) => [userId, taskId]);

/** Refused with exactly this, and nothing is written. */
async function refused(call: () => Promise<unknown>, message: string) {
  const before = await stored();
  await expect(call()).rejects.toMatchObject({ data: message });
  expect(await stored()).toEqual(before);
}

const override = (
  userId: UserId,
  permission: Permission,
  effect: "grant" | "deny",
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

describe("giving tasks", () => {
  test("saves the current version, who gave it, the server's time and one audit row each", async () => {
    const [form, page] = [await make("Form"), await make("Page")];
    const from = Date.now();
    expect(await assign([page, form])).toEqual({ given: 2 });

    const { assignments, audit } = await stored();
    const versions = await t.run((ctx) =>
      Promise.all([page, form].map((id) => ctx.db.get(id))),
    );
    expect(assignments).toEqual(
      [page, form].map((taskId, i) => ({
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        userId: worker,
        taskId,
        versionId: versions[i]?.currentVersion,
        kind: "acknowledge",
        order: i + 1,
        assignedBy: hr.id,
        assignedAt: expect.any(Number),
        state: "open",
      })),
    );
    for (const { assignedAt } of assignments) {
      expect(assignedAt).toBeGreaterThanOrEqual(from);
      expect(assignedAt).toBeLessThanOrEqual(Date.now());
    }
    expect(audit).toEqual(
      assignments.map(({ _id, taskId, versionId }) => ({
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        at: expect.any(Number),
        actorId: hr.id,
        action: "onboarding.assigned",
        targetId: worker,
        after: { assignmentId: _id, taskId, versionId },
      })),
    );
  });

  test("gives the version of now, and one published later changes nothing", async () => {
    const taskId = await make("Page");
    const second = await publish(taskId, "Page, new edition");
    await assign([taskId]);
    const before = await stored();
    expect(before.assignments[0]?.versionId).toBe(second);
    await publish(taskId, "Page, newest edition");
    expect(await stored()).toEqual(before);
  });

  test("new ones come after the highest order, an ended one's too", async () => {
    const [a, b, c] = [await make("A"), await make("B"), await make("C")];
    await assign([a, b]);
    const [, last] = (await stored()).assignments;
    await end(last?._id as AssignmentId);
    await t.run((ctx) => ctx.db.patch(last?._id as AssignmentId, { order: 9 }));
    await assign([c, b]);
    const { assignments } = await stored();
    expect(assignments.map(({ taskId, order }) => [taskId, order])).toEqual([
      [a, 1],
      [b, 9],
      [c, 10],
      [b, 11],
    ]);
  });

  test.each<[string, Partial<Doc<"adminUsers">>]>([
    ["with no role", { role: undefined }],
    ["who was invited and never signed in", { status: "invited" }],
  ])("works for somebody %s", async (_, fields) => {
    await setAccount(worker, fields);
    const taskId = await make("Page");
    expect(await assign([taskId])).toEqual({ given: 1 });
    expect(await given()).toEqual([[worker, taskId]]);
    expect(await forPerson()).toMatchObject({
      canGive: true,
      tasks: [{ taskId, state: "open" }],
    });
  });

  test("0, 51 and repeated ids are refused, and 50 work", async () => {
    const ids: TaskId[] = [];
    for (let i = 0; i < 51; i++) ids.push(await make(`Page ${i}`));
    await refused(() => assign([]), "Tick at least one task.");
    await refused(() => assign(ids), "Give at most 50 tasks at a time.");
    const [first, second] = ids as [TaskId, TaskId];
    await refused(
      () => assign([first, second, first]),
      "A task is in the list twice.",
    );
    expect(await assign(ids.slice(0, 50))).toEqual({ given: 50 });
    expect(await given()).toHaveLength(50);
  });
});

describe("a task the person already has", () => {
  test("is skipped while open, next to a new one", async () => {
    const [a, b] = [await make("A"), await make("B")];
    await assign([a]);
    expect(await assign([a, b])).toEqual({ given: 1 });
    expect(await given()).toEqual([
      [worker, a],
      [worker, b],
    ]);
  });

  test("is skipped when an older version is open", async () => {
    const taskId = await make("Page");
    await assign([taskId]);
    const before = await stored();
    await publish(taskId, "Page, new edition");
    expect(await assign([taskId])).toEqual({ given: 0 });
    expect(await stored()).toEqual(before);
  });

  test("is given again once it has ended", async () => {
    const taskId = await make("Page");
    await assign([taskId]);
    const [first] = (await stored()).assignments;
    await end(first?._id as AssignmentId);
    expect(await assign([taskId])).toEqual({ given: 1 });
    const { assignments, audit } = await stored();
    expect(assignments.map(({ state }) => state)).toEqual(["done", "open"]);
    expect(audit).toHaveLength(2);
  });

  test.each<[string, (taskId: TaskId) => Promise<unknown>]>([
    ["was retired since", retire],
    ["no longer fits", () => setAccount(worker, { workType: "contractor" })],
  ])("is skipped when open and it %s", async (_, change) => {
    await setAccount(worker, { workType: "employee" });
    const [old, fresh] = [
      await make("Old", "acknowledge", "employee"),
      await make("Fresh"),
    ];
    await assign([old]);
    await change(old);
    const before = await stored();
    expect(await assign([old])).toEqual({ given: 0 });
    expect(await stored()).toEqual(before);
    expect(await assign([old, fresh])).toEqual({ given: 1 });
    expect(await given()).toEqual([
      [worker, old],
      [worker, fresh],
    ]);
  });

  test("two identical calls sent together give one set", async () => {
    const ids = [await make("A"), await make("B")];
    const answers = await Promise.all([assign(ids), assign(ids)]);
    expect(answers.map((answer) => answer.given).sort()).toEqual([0, 2]);
    const { assignments, audit } = await stored();
    expect(assignments.map(({ taskId }) => taskId)).toEqual(ids);
    expect(audit).toHaveLength(2);
  });
});

describe("a task that can't be given", () => {
  const onlyFor = (who: string) =>
    `Page is for ${who} only. Untick it, or change the work type.`;
  const NOT_SET = "Set the work type first to give Page, or untick it.";

  describe("to acknowledge", () => {
    test.each<[Audience, WorkType | undefined, string | null]>([
      ["employee", "employee", null],
      ["employee", "contractor", onlyFor("employees")],
      ["employee", undefined, onlyFor("employees")],
      ["contractor", "employee", onlyFor("contractors")],
      ["contractor", "contractor", null],
      ["contractor", undefined, null],
      ["both", "employee", null],
      ["both", "contractor", null],
      ["both", undefined, null],
    ])("for %s, person %s: %s", async (audience, workType, message) => {
      await setAccount(worker, { workType });
      const taskId = await make("Page", "acknowledge", audience);
      if (message) {
        await refused(() => assign([taskId]), message);
        await refused(() => direct(taskId), message);
      } else {
        expect(await assign([taskId])).toEqual({ given: 1 });
      }
    });

    test("in every role, with each work type and with none, which stays empty", async () => {
      const developer = await person(t, "developer");
      const [forEmployees, forContractors, forBoth] = [
        await make("Page", "acknowledge", "employee"),
        await make("Page", "acknowledge", "contractor"),
        await make("Page", "acknowledge", "both"),
      ];
      const [EMPLOYEES, CONTRACTORS] = [
        onlyFor("employees"),
        onlyFor("contractors"),
      ];
      // What is said for each of the three documents; null when it is given.
      const employee = [null, CONTRACTORS, null];
      const contractor = [EMPLOYEES, null, null];
      const neither = [NOT_SET, NOT_SET, null];
      const roles: [Role | undefined, (string | null)[]][] = [
        ["employee", contractor],
        ["manager", contractor],
        ["hr", contractor],
        [undefined, contractor],
        ["owner", neither],
        ["developer", neither],
      ];
      for (const [role, withNone] of roles) {
        for (const [workType, says] of [
          ["employee", employee],
          ["contractor", contractor],
          [undefined, withNone],
        ] as const) {
          for (const give of [
            (id: TaskId, to: UserId) => assign([id], to, developer.token),
            (id: TaskId, to: UserId) => direct(id, to, developer.token),
          ]) {
            const to = await account({ role, workType });
            const row = () => t.run((ctx) => ctx.db.get(to));
            const before = await row();
            const answers: (string | null)[] = [];
            for (const id of [forEmployees, forContractors, forBoth]) {
              const already = await stored();
              const answer = await give(id, to).then(
                () => null,
                (error) => error.data as string,
              );
              answers.push(answer);
              if (answer) expect(await stored()).toEqual(already);
              else expect((await given()).at(-1)).toEqual([to, id]);
            }
            expect(answers, `${role}, ${workType}`).toEqual(says);
            expect(await row()).toEqual(before);
          }
        }
      }
    });
  });

  test("a document that doesn't say who it is for", async () => {
    const taskId = await make("Page");
    await t.run((ctx) => ctx.db.patch(taskId, { audience: undefined }));
    await refused(
      () => assign([taskId]),
      "Page doesn't say who it is for. Untick it.",
    );
  });

  test("none to sign, for anybody and whoever asks, nor the papers beside it", async () => {
    const [owner, developer] = [
      await person(t, "owner"),
      await person(t, "developer"),
    ];
    vi.stubEnv("ADMIN_OWNER_ID", owner.id);
    const page = await make("Page");
    for (const audience of ["employee", "contractor", "both"] as const) {
      const form = await make("Form", "sign", audience);
      for (const [{ token }, message] of [
        [hr, NO_ACCESS],
        [developer, NO_ACCESS],
        [owner, "Form is given on its own, with your password. Untick it."],
      ] as const) {
        for (const workType of ["employee", "contractor", undefined] as const) {
          const to = await account({ role: "employee", workType });
          await refused(() => assign([form], to, token), message);
          await refused(() => assign([page, form], to, token), message);
          await refused(() => assign([form, page], to, token), message);
          await refused(() => direct(form, to, token), message);
        }
      }
    }
    expect(await stored()).toEqual(NOTHING);
  });

  test("no video, whoever asks and however it was made, nor the papers beside it", async () => {
    const [page, film] = [await make("Page"), await make("Film", "video")];
    const clip = await make("Clip", "video");
    const resourceId = await putInResources(clip);
    const NOT_YET = "Videos can't be given yet. Untick them.";
    const NO_RESOURCE = "Film isn't in Resources. Untick it.";
    const developer = await person(t, "developer");
    for (const { token } of [hr, developer]) {
      for (const [video, message] of [
        [clip, NOT_YET],
        [film, NO_RESOURCE],
      ] as const) {
        await refused(() => assign([video], worker, token), message);
        await refused(() => assign([page, video], worker, token), message);
        await refused(() => assign([video, page], worker, token), message);
        await refused(() => direct(video, worker, token), message);
      }
      for (const taskIds of [[], [page]]) {
        for (const required of [undefined, true, false]) {
          const resources = [{ resourceId, required }];
          await refused(
            () => assign(taskIds, worker, token, resources),
            NOT_YET,
          );
        }
      }
    }
    await retire(film);
    await refused(() => assign([film]), NO_RESOURCE);
    await t.run((ctx) => ctx.db.patch(clip, { active: false }));
    await refused(() => assign([clip]), "Clip is no longer in use. Untick it.");
    expect(await stored()).toEqual(NOTHING);
  });

  test("an open optional video doesn't become required either", async () => {
    const clip = await make("Clip", "video");
    const resourceId = await putInResources(clip);
    await t.run(async (ctx) => {
      const task = await ctx.db.get(clip);
      await ctx.db.insert("onboardingAssignments", {
        userId: worker,
        taskId: clip,
        versionId: task?.currentVersion as Id<"onboardingVersions">,
        kind: "video",
        required: false,
        order: 1,
        assignedBy: hr.id,
        assignedAt: 1,
        state: "open",
      });
    });
    const before = await stored();
    const message = "Videos can't be given yet. Untick them.";
    await refused(() => assign([clip]), message);
    await refused(
      () => assign([], worker, hr.token, [{ resourceId }]),
      message,
    );
    expect(await stored()).toEqual(before);
    expect(before.assignments).toHaveLength(1);
  });

  test("the task's title of now is the one named", async () => {
    const taskId = await make("Page");
    await publish(taskId, "Renamed");
    await retire(taskId);
    await refused(
      () => assign([taskId]),
      "Renamed is no longer in use. Untick it.",
    );
  });

  test("a task that isn't there", async () => {
    const [good, gone] = [await make("Good"), await make("Gone")];
    await t.run((ctx) => ctx.db.delete(gone));
    await refused(() => assign([good, gone]), "That task doesn't exist.");
    await refused(() => direct(gone), "That task doesn't exist.");
  });

  test("a task with no version is an error of ours, not a sentence for people", async () => {
    const taskId = await make("Page");
    await t.run((ctx) => ctx.db.patch(taskId, { currentVersion: undefined }));
    await expect(assign([taskId])).rejects.toThrow("No current version");
    expect(await stored()).toEqual(NOTHING);
  });

  test("a good one before it isn't given either, and the first bad one is named", async () => {
    const good = await make("Good");
    const retired = await make("Retired");
    await retire(retired);
    const misfit = await make("Misfit", "acknowledge", "employee");
    const RETIRED = "Retired is no longer in use. Untick it.";
    const MISFIT =
      "Misfit is for employees only. Untick it, or change the work type.";
    await refused(() => assign([good, retired]), RETIRED);
    await refused(() => assign([good, misfit]), MISFIT);
    await refused(() => assign([retired, misfit]), RETIRED);
    await refused(() => assign([misfit, retired]), MISFIT);
    expect(await stored()).toEqual(NOTHING);
  });
});

describe("a deactivated person", () => {
  test("gets nothing, whatever is sent", async () => {
    const [open, fresh] = [await make("Open"), await make("Fresh")];
    await assign([open]);
    await setAccount(worker, { status: "deactivated" });
    for (const ids of [[open], [fresh], []])
      await refused(() => assign(ids), OFF);
    await refused(() => direct(fresh), OFF);
  });

  test("still has a list that can be read", async () => {
    await assign([await make("Open")]);
    const before = await forPerson();
    expect(before.canGive).toBe(true);
    await setAccount(worker, { status: "deactivated" });
    expect(await forPerson()).toEqual({ ...before, canGive: false });
  });
});

describe("who may give them", () => {
  test.each(["hr", "owner", "developer"] as const)(
    "%s may, to themselves and to somebody below",
    async (role) => {
      const me = role === "hr" ? hr : await person(t, role);
      const taskId = await make("Page");
      expect(await assign([taskId], me.id, me.token)).toEqual({ given: 1 });
      expect(await assign([taskId], worker, me.token)).toEqual({ given: 1 });
      expect(await given()).toEqual([
        [me.id, taskId],
        [worker, taskId],
      ]);
    },
  );

  test("a developer may give them to anybody, another developer too", async () => {
    const taskId = await make("Page");
    const me = await person(t, "developer");
    await setAccount(me.id, { name: "Dana Example" });
    for (const role of ["owner", "developer"] as const) {
      const userId = await account({ role });
      expect(await assign([taskId], userId, me.token)).toEqual({ given: 1 });
      expect((await given()).at(-1)).toEqual([userId, taskId]);
      expect((await forPerson(userId, me.token)).tasks).toMatchObject([
        { givenBy: "Dana Example" },
      ]);
    }
  });

  test("not to anybody above them, of their own rank, or not there: one refusal, with the task open or not", async () => {
    const open = await make("Open");
    const others = await make("Other");
    const owner = await person(t, "owner");
    const targets: [Signed, UserId][] = [];
    for (const role of ["hr", "owner", "developer"] as const) {
      targets.push([hr, await account({ role })]);
    }
    for (const role of ["owner", "developer"] as const) {
      targets.push([owner, await account({ role })]);
    }
    const gone = await account({ role: "employee" });
    await t.run((ctx) => ctx.db.delete(gone));
    targets.push([hr, gone]);
    // Retired, so a check made too late would say so. Open for each of them.
    await retire(others);
    const versionId = await t.run(
      async (ctx) =>
        (await ctx.db.get(open))?.currentVersion as Id<"onboardingVersions">,
    );
    for (const [caller, target] of targets) {
      const read = () => forPerson(target, caller.token);
      await refused(read, NO_ACCESS);
      await t.run((ctx) =>
        ctx.db.insert("onboardingAssignments", {
          userId: target,
          taskId: open,
          versionId,
          kind: "acknowledge",
          order: 1,
          assignedBy: target,
          assignedAt: 1,
          state: "open",
        }),
      );
      for (const taskId of [open, others]) {
        await refused(() => assign([taskId], target, caller.token), NO_ACCESS);
        await refused(() => direct(taskId, target, caller.token), NO_ACCESS);
      }
      await refused(read, NO_ACCESS);
      // Before the list itself is looked at.
      await refused(() => assign([], target, caller.token), NO_ACCESS);
    }
  });

  test("not once the person has risen to the caller's rank", async () => {
    const taskId = await make("Page");
    await assign([taskId]);
    expect((await forPerson()).tasks).toHaveLength(1);
    await setAccount(worker, { role: "hr" });
    await refused(() => assign([taskId]), NO_ACCESS);
    await refused(() => forPerson(), NO_ACCESS);
  });

  test("not without the permission, nor without a session", async () => {
    const taskId = await make("Page");
    const manager = await person(t, "manager");
    for (const userId of [worker, manager.id]) {
      await refused(() => assign([taskId], userId, manager.token), NO_ACCESS);
      await refused(() => direct(taskId, userId, manager.token), NO_ACCESS);
      await refused(() => forPerson(userId, manager.token), NO_ACCESS);
    }
    await refused(() => assign([taskId], worker, "nobody"), "Not signed in.");
    await refused(() => forPerson(worker, "nobody"), "Not signed in.");
  });

  test("an override gives it for people below only, or takes it away", async () => {
    const taskId = await make("Page");
    const manager = await person(t, "manager");
    await override(manager.id, "onboarding.manage", "grant");
    const peer = await account({ role: "manager" });
    for (const above of [peer, hr.id]) {
      await refused(() => assign([taskId], above, manager.token), NO_ACCESS);
      await refused(() => forPerson(above, manager.token), NO_ACCESS);
    }
    expect(await assign([taskId], worker, manager.token)).toEqual({ given: 1 });
    expect((await forPerson(worker, manager.token)).tasks).toHaveLength(1);

    await override(hr.id, "onboarding.manage", "deny");
    for (const userId of [worker, hr.id]) {
      await refused(() => assign([taskId], userId), NO_ACCESS);
      await refused(() => forPerson(userId), NO_ACCESS);
    }
  });
});

describe("assignVersion, called by other server code", () => {
  test("returns the new assignment", async () => {
    const taskId = await make("Page");
    const made = await direct(taskId);
    expect((await stored()).assignments).toEqual([made]);
    expect((await stored()).audit).toHaveLength(1);
  });

  test("refuses a task that is retired, or open in any version", async () => {
    const [retired, open] = [await make("Retired"), await make("Open")];
    await retire(retired);
    await refused(
      () => direct(retired),
      "Retired is no longer in use. Untick it.",
    );
    await direct(open);
    await publish(open, "Open, new edition");
    await refused(
      () => direct(open),
      "Open, new edition is already open for this person.",
    );
  });
});

describe("the caller's own tasks", () => {
  /** Gives HR these tasks and returns the ids of the new assignments. */
  const giveMe = (...taskIds: TaskId[]) => giveByHand(taskIds, hr.id);
  /** Gives the version somebody has a video of its own, that long. */
  const measure = (id: AssignmentId, lengthMs: number) =>
    t.run(async (ctx) => {
      const row = await ctx.db.get(id);
      const versionId = row?.versionId as Id<"onboardingVersions">;
      const key = `measured-${id}`;
      const file = { key, sha256: "a".repeat(64), bytes: 1 };
      await ctx.db.patch(versionId, { file });
      await ctx.db.insert("onboardingFiles", {
        key,
        state: "ready",
        etag: "0123456789abcdef",
        size: 1,
        lengthMs,
      });
    });
  const watchedTo = (assignmentId: AssignmentId, furthestMs: number) =>
    t.run((ctx) =>
      ctx.db.insert("onboardingWatches", {
        assignmentId,
        userId: hr.id,
        playing: false,
        furthestMs,
        play: 1,
        report: 1,
        positionMs: furthestMs,
        reportedAt: 1,
      }),
    );
  const OPEN = {
    required: true,
    state: "open",
    givenAt: expect.any(Number),
    closedAt: null,
    closedBy: null,
    seconds: null,
    secondsLeft: null,
    misfit: null,
    act: null,
    askedAgain: null,
    sent: [],
  };

  test("exactly fourteen fields, in the order given, ended ones too, and reading writes nothing", async () => {
    const owner = await account({ role: "owner", name: "Olive Owner" });
    const [film, page, form, old] = [
      await make("Film", "video"),
      await make("Page", "acknowledge"),
      await make("Form", "sign"),
      await make("Old", "sign"),
    ];
    const [waived, done] = (await giveMe(old, form)) as [
      AssignmentId,
      AssignmentId,
    ];
    // Saved as optional, as required, and on the others not at all.
    const open = await giveVideo(film, { order: 3, required: false });
    const [refusedOne] = (await giveMe(page)) as [AssignmentId];
    await end(refusedOne, { required: true });
    await end(waived, {
      state: "waived",
      ended: { by: owner, at: 77, reason: "A private reason" },
    });
    await end(done, { state: "done", finishedAt: 88 });
    await refuse(refusedOne);
    await t.run((ctx) => ctx.db.patch(waived, { assignedAt: 44 }));
    const tables = [
      "onboardingAssignments",
      "onboardingWatches",
      "auditLog",
    ] as const;
    const everything = () =>
      t.run((ctx) =>
        Promise.all(tables.map((table) => ctx.db.query(table).collect())),
      );
    const before = await everything();

    const answer = await mine();
    expect(answer).toEqual({
      clockedIn: false,
      tasks: [
        {
          ...OPEN,
          assignmentId: waived,
          kind: "sign",
          title: "Old",
          state: "waived",
          givenAt: 44,
          closedAt: 77,
          closedBy: "Olive Owner",
        },
        {
          ...OPEN,
          assignmentId: done,
          kind: "sign",
          title: "Form",
          state: "done",
          closedAt: 88,
        },
        {
          ...OPEN,
          assignmentId: open,
          kind: "video",
          title: "Film",
          required: false,
          seconds: 90,
        },
        {
          ...OPEN,
          assignmentId: refusedOne,
          kind: "acknowledge",
          title: "Page",
        },
      ],
    });
    const text = JSON.stringify(answer);
    expect(text).not.toMatch(/private reason|Wanda|refus|secret|a{64}|@/i);
    expect(text).not.toContain(String(FILE_SIZE));
    expect(await everything()).toEqual(before);

    for (const role of ["owner", "developer"] as const) {
      const viewer = await person(t, role);
      const id = await giveVideo(film, {
        userId: viewer.id,
        assignedBy: viewer.id,
      });
      const ended = { by: worker, at: 99, reason: "A private reason" };
      await end(id, { state: "waived", ended });
      expect((await mine(viewer.token)).tasks, role).toEqual([
        {
          ...OPEN,
          assignmentId: id,
          kind: "video",
          title: "Film",
          state: "waived",
          closedAt: 99,
          closedBy: "Pat Example",
          seconds: 90,
        },
      ]);
    }
  });

  test("a refusal changes nothing in the answer", async () => {
    const [id] = await giveMe(await make("Form", "sign"));
    const before = await mine();
    await refuse(id as AssignmentId);
    expect(await mine()).toEqual(before);
  });

  test("somebody without the permission sees their own and nobody else's", async () => {
    const employee = await person(t, "employee");
    const [a, b] = [await make("A"), await make("B")];
    await assign([a], employee.id);
    await assign([b]);
    await giveMe(b);
    expect((await mine(employee.token)).tasks.map((x) => x.title)).toEqual([
      "A",
    ]);
    expect((await mine()).tasks.map((x) => x.title)).toEqual(["B"]);
    const other = { token: employee.token, userId: hr.id };
    await expect(t.query(api.onboarding.mine, other)).rejects.toThrow("userId");
    await expect(mine("nobody")).rejects.toMatchObject({
      data: "Not signed in.",
    });
  });

  test("the title and length are those of the version they got", async () => {
    const taskId = await make("Film", "video");
    await giveVideo(taskId);
    const before = await mine();
    await publish(taskId, "Film, new cut", "video");
    await t.mutation(api.onboarding.renameTask, {
      token: hr.token,
      taskId,
      title: "Renamed",
    });
    expect(await mine()).toEqual(before);
    expect(before.tasks[0]?.title).toBe("Film");
  });

  test("seconds and seconds left, with and without a measured length", async () => {
    const id = await giveVideo(await make("Film", "video"));
    const times = async () => {
      const [task] = (await mine()).tasks;
      return [task?.seconds, task?.secondsLeft];
    };
    expect(await times()).toEqual([90, null]);
    await watchedTo(id, 20_000);
    expect(await times(), "not measured").toEqual([90, null]);
    await measure(id, 60_500);
    expect(await times()).toEqual([60.5, 40.5]);
    await t.run(async (ctx) => {
      const watch = await ctx.db.query("onboardingWatches").unique();
      await ctx.db.patch(watch?._id as Id<"onboardingWatches">, {
        furthestMs: 70_000,
      });
    });
    expect(await times(), "past the end").toEqual([60.5, 0]);
    await end(id);
    expect(await times(), "ended").toEqual([60.5, null]);
  });

  test("no seconds left for a measured video that wasn't started, and no seconds when nobody knows", async () => {
    const [measured, unknown] = [
      await giveVideo(await make("Measured", "video")),
      await giveVideo(await make("Unknown", "video"), { order: 2 }),
    ];
    await measure(measured, 30_000);
    await t.run(async (ctx) => {
      const row = await ctx.db.get(unknown);
      await ctx.db.patch(row?.versionId as Id<"onboardingVersions">, {
        seconds: undefined,
      });
    });
    const { tasks } = await mine();
    expect(tasks.map((x) => [x.seconds, x.secondsLeft])).toEqual([
      [30, null],
      [null, null],
    ]);
  });

  test("misfit follows the work type of now, on open documents only", async () => {
    await setAccount(hr.id, { workType: "employee" });
    const [film, form, old, both] = [
      await make("Film", "video"),
      await make("Form", "sign", "employee"),
      await make("Old", "acknowledge", "employee"),
      await make("Both", "sign", "both"),
    ];
    await giveVideo(film);
    const [, oldId] = await giveMe(form, old, both);
    await end(oldId as AssignmentId);
    const misfits = async () => (await mine()).tasks.map((x) => x.misfit);
    expect(await misfits()).toEqual([null, null, null, null]);
    await setAccount(hr.id, { workType: "contractor" });
    expect(await misfits()).toEqual([null, "wrongWorkType", null, null]);
    await setAccount(hr.id, { workType: undefined });
    expect(await misfits()).toEqual([null, "wrongWorkType", null, null]);
    await setAccount(hr.id, { workType: "employee" });
    expect(await misfits()).toEqual([null, null, null, null]);
    await t.run((ctx) => ctx.db.patch(form, { audience: undefined }));
    expect(await misfits()).toEqual([null, "notMarked", null, null]);
  });

  describe("misfit of an open document", () => {
    let me: Signed;
    beforeEach(async () => {
      me = await person(t, "employee");
    });
    const misfits = async () =>
      (await mine(me.token)).tasks.map((x) => x.misfit);
    const myWorkType = async () =>
      (await t.run((ctx) => ctx.db.get(me.id)))?.workType;

    test("with no work type set, in every role", async () => {
      for (const audience of ["employee", "contractor", "both"] as const) {
        // Marked so that it can be given, and not marked any more afterwards.
        await setAccount(me.id, {
          workType: audience === "both" ? undefined : audience,
        });
        for (const kind of ["acknowledge", "sign"] as const) {
          await giveByHand([await make("Page", kind, audience)], me.id);
        }
      }
      await setAccount(me.id, { workType: undefined });

      const contractor = ["wrongWorkType", "wrongWorkType", null, null];
      const neither = Array(4).fill("workTypeNotSet");
      for (const [role, says] of [
        ["employee", contractor],
        ["manager", contractor],
        ["hr", contractor],
        ["owner", neither],
        ["developer", neither],
      ] as const) {
        await setAccount(me.id, { role });
        expect(await misfits(), role).toEqual([...says, null, null]);
        expect(await myWorkType()).toBeUndefined();
      }
    });

    test("somebody made an owner and moved back, with none set and as a contractor", async () => {
      await giveByHand([await make("Page", "sign", "contractor")], me.id);
      for (const [workType, asOwner] of [
        [undefined, "workTypeNotSet"],
        ["contractor", null],
      ] as const) {
        await setAccount(me.id, { workType });
        expect(await misfits()).toEqual([null]);
        await setAccount(me.id, { role: "owner" });
        expect(await misfits()).toEqual([asOwner]);
        await setAccount(me.id, { role: "employee" });
        expect(await misfits()).toEqual([null]);
        expect(await myWorkType()).toBe(workType);
      }
    });

    test("one for contractors stays open when the person is marked an employee", async () => {
      await giveByHand([await make("Page", "sign", "contractor")], me.id);
      const before = await stored();
      expect(await misfits()).toEqual([null]);
      await t.mutation(api.people.setWorkType, {
        token: (await person(t, "owner")).token,
        userId: me.id,
        workType: "employee",
      });
      const [task] = (await mine(me.token)).tasks;
      expect(task).toMatchObject({ state: "open", misfit: "wrongWorkType" });
      expect(await stored()).toEqual(before);
      // The change is recorded from what was stored: nothing.
      const changes = await t.run((ctx) => ctx.db.query("auditLog").collect());
      expect(
        changes.find(({ action }) => action === "user.workType"),
      ).toMatchObject({ before: null, after: "employee" });
    });
  });

  test("who closed it: a role for an account without a name, and nobody once it is gone", async () => {
    const closer = await account({ role: "owner", email: "hid@example.com" });
    const [id] = (await giveMe(await make("Page"))) as [AssignmentId];
    await end(id, {
      state: "waived",
      ended: { by: closer, at: 7, reason: "Knows it already" },
    });
    const answer = await mine();
    expect(answer.tasks[0]?.closedBy).toBe("Unnamed owner");
    expect(JSON.stringify(answer)).not.toContain("@");
    await t.run((ctx) => ctx.db.delete(closer));
    expect((await mine()).tasks[0]).toMatchObject({
      closedAt: 7,
      closedBy: null,
    });
  });

  test("says whether the caller is clocked in, not whether somebody else is", async () => {
    const shift = (userId: UserId, endedAt?: number) =>
      t.run((ctx) =>
        ctx.db.insert("shifts", { userId, startedAt: 1, endedAt }),
      );
    await shift(worker);
    await shift(hr.id, 2);
    expect(await mine()).toEqual({ clockedIn: false, tasks: [] });
    await shift(hr.id);
    expect(await mine()).toEqual({ clockedIn: true, tasks: [] });
  });
});

describe("one person's tasks, for whoever may give them", () => {
  /** Gives the worker these tasks and returns the ids of the assignments. */
  const giveWorker = (...taskIds: TaskId[]) => giveByHand(taskIds, worker);

  test("exactly fourteen fields, in the order given, ended ones too, and reading writes nothing", async () => {
    await setAccount(hr.id, { name: "Hana Example" });
    const owner = await account({ role: "owner", name: "Olive Owner" });
    const [film, page, form, old] = [
      await make("Film", "video"),
      await make("Page", "acknowledge"),
      await make("Form", "sign"),
      await make("Old", "sign"),
    ];
    const [waived, done] = (await giveWorker(old, form)) as [
      AssignmentId,
      AssignmentId,
    ];
    // Saved as optional, as required, and on the others not at all.
    const open = await giveVideo(film, {
      userId: worker,
      order: 3,
      required: false,
    });
    const [refusedOne] = (await giveWorker(page)) as [AssignmentId];
    await end(waived, {
      state: "waived",
      assignedAt: 44,
      ended: { by: owner, at: 77, reason: "A private reason" },
    });
    await end(done, { state: "done", assignedAt: 45, finishedAt: 88 });
    await end(open, { assignedAt: 46 });
    await end(refusedOne, { assignedAt: 47, required: true });
    await refuse(refusedOne);
    await giveVideo(film);
    const before = await stored();

    const answer = await forPerson();
    const OPEN = {
      required: true,
      state: "open",
      edition: null,
      givenBy: "Hana Example",
      closedAt: null,
      closedBy: null,
      misfit: null,
      act: null,
      mayEnd: null,
    };
    expect(answer).toEqual({
      canGive: true,
      tasks: [
        {
          ...OPEN,
          assignmentId: waived,
          taskId: old,
          kind: "sign",
          title: "Old",
          state: "waived",
          givenAt: 44,
          closedAt: 77,
          closedBy: "Olive Owner",
        },
        {
          ...OPEN,
          assignmentId: done,
          taskId: form,
          kind: "sign",
          title: "Form",
          state: "done",
          givenAt: 45,
          closedAt: 88,
        },
        {
          ...OPEN,
          assignmentId: open,
          taskId: film,
          kind: "video",
          title: "Film",
          required: false,
          givenAt: 46,
          mayEnd: { may: true },
        },
        {
          ...OPEN,
          assignmentId: refusedOne,
          taskId: page,
          kind: "acknowledge",
          title: "Page",
          givenAt: 47,
          mayEnd: { may: false, cause: "ownerDecides", why: "refused", at: 5 },
        },
      ],
    });
    // Only `mayEnd` tells that there is a refusal.
    const text = JSON.stringify(
      answer.tasks.map(({ mayEnd: _, ...rest }) => rest),
    );
    expect(text).not.toMatch(/private reason|Wanda|refus|secret|a{64}|@/i);
    expect(text).not.toContain(String(FILE_SIZE));
    expect(await stored()).toEqual(before);
  });

  test.each(["hr", "owner", "developer"] as const)(
    "%s on their own page: nobody as the giver, and the rest as in their own list",
    async (role) => {
      const me = role === "hr" ? hr : await person(t, role);
      await setAccount(me.id, { workType: "employee" });
      const [film, form] = [
        await make("Film", "video"),
        await make("Form", "sign", "employee"),
      ];
      await giveVideo(film, { userId: me.id, assignedBy: me.id });
      await giveByHand([form], me.id, worker);
      await setAccount(me.id, { workType: "contractor" });

      const own = (await mine(me.token)).tasks;
      expect(own.map((x) => x.misfit)).toEqual([null, "wrongWorkType"]);
      expect((await forPerson(me.id, me.token)).tasks).toEqual(
        own.map(({ seconds, secondsLeft, askedAgain, sent, ...both }, i) => ({
          ...both,
          taskId: [film, form][i],
          edition: null,
          givenBy: null,
          // Without the two settings nobody runs signing.
          mayEnd: { may: false, cause: i === 0 ? "own" : "signing" },
        })),
      );
    },
  );

  describe("the two accounts that run signing", () => {
    let owner: Signed;
    let developer: Signed;
    beforeEach(async () => {
      owner = await person(t, "owner");
      developer = await person(t, "developer");
      vi.stubEnv("ADMIN_OWNER_ID", owner.id);
      vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer.id);
    });

    test("the owner account gets only the documents to sign of the second account, gives nothing from there, and nobody else sees either's", async () => {
      const [form, page] = [await make("Form", "sign"), await make("Page")];
      const [paper] = await giveByHand([form, page], developer.id);
      expect(await forPerson(developer.id, owner.token)).toMatchObject({
        canGive: false,
        tasks: [{ assignmentId: paper, title: "Form", mayEnd: { may: true } }],
      });
      expect((await forPerson(developer.id, owner.token)).tasks).toHaveLength(
        1,
      );
      const other = await make("Other");
      await refused(
        () => assign([other], developer.id, owner.token),
        NO_ACCESS,
      );
      // The second account sees everything of the owner account.
      await giveByHand([form, page], owner.id);
      expect(await forPerson(owner.id, developer.token)).toMatchObject({
        ...{ canGive: true, tasks: [{ title: "Form" }, { title: "Page" }] },
      });
      const second = await person(t, "manager");
      for (const role of ["owner", "manager"] as const) {
        await setAccount(second.id, { role });
        for (const { id } of [owner, developer]) {
          await refused(() => forPerson(id, second.token), NO_ACCESS);
          await refused(() => forPerson(id), NO_ACCESS);
        }
      }
      // Nor does the owner account without the permission.
      await override(owner.id, "onboarding.manage", "deny");
      await refused(() => forPerson(developer.id, owner.token), NO_ACCESS);
    });

    test("only they are told that a document to sign was refused, and who decides", async () => {
      const [id] = await giveWorker(await make("Form", "sign"));
      const before = await forPerson();
      await refuse(id as AssignmentId);
      const mayEnd = async ({ token }: Signed) =>
        (await forPerson(worker, token)).tasks[0]?.mayEnd;
      expect(await mayEnd(owner)).toEqual({ may: true });
      expect(await mayEnd(developer)).toEqual({
        ...{ may: false, cause: "ownerDecides", why: "refused", at: 5 },
      });
      expect(await mayEnd(hr)).toEqual({ may: false, cause: "signing" });
      expect(await forPerson()).toEqual(before);
    });
  });

  test("who gave it and who closed it: a role for an account without a name, and nobody once it is gone", async () => {
    const giver = await person(t, "owner");
    const closer = await account({ role: "hr", email: "hid@example.com" });
    await setAccount(giver.id, { name: undefined });
    await assign([await make("Page")], worker, giver.token);
    const [row] = (await stored()).assignments;
    await end(row?._id as AssignmentId, {
      state: "waived",
      ended: { by: closer, at: 7, reason: "Knows it already" },
    });
    const answer = await forPerson();
    expect(answer.tasks[0]).toMatchObject({
      givenBy: "Unnamed owner",
      closedBy: "Unnamed HR",
    });
    expect(JSON.stringify(answer)).not.toContain("@");
    for (const id of [giver.id, closer])
      await t.run((ctx) => ctx.db.delete(id));
    expect((await forPerson()).tasks[0]).toMatchObject({
      givenBy: null,
      closedAt: 7,
      closedBy: null,
    });
  });

  test("misfit follows the person's work type of now, and an unmarked document still loads", async () => {
    await setAccount(hr.id, { workType: "contractor" });
    await setAccount(worker, { workType: "employee" });
    const form = await make("Form", "sign", "employee");
    await giveVideo(await make("Film", "video"), { userId: worker });
    await giveWorker(form);
    const misfits = async () => (await forPerson()).tasks.map((x) => x.misfit);
    expect(await misfits()).toEqual([null, null]);
    await setAccount(worker, { workType: "contractor" });
    expect(await misfits()).toEqual([null, "wrongWorkType"]);
    // With none saved: as for a contractor, except for an owner or developer.
    await setAccount(worker, { workType: undefined });
    expect(await misfits()).toEqual([null, "wrongWorkType"]);
    const developer = await person(t, "developer");
    for (const role of ["owner", "developer"] as const) {
      await setAccount(worker, { role });
      const { tasks } = await forPerson(worker, developer.token);
      expect(tasks.map((x) => x.misfit)).toEqual([null, "workTypeNotSet"]);
    }
    await setAccount(worker, { role: "employee" });
    await t.run((ctx) => ctx.db.patch(form, { audience: undefined }));
    expect(await misfits()).toEqual([null, "notMarked"]);
  });

  test("the title is that of the version they got", async () => {
    const taskId = await make("Film", "video");
    await giveVideo(taskId, { userId: worker });
    const before = await forPerson();
    await publish(taskId, "Film, new cut", "video");
    await t.mutation(api.onboarding.renameTask, {
      token: hr.token,
      taskId,
      title: "Renamed",
    });
    expect(await forPerson()).toEqual(before);
    expect(before.tasks[0]?.title).toBe("Film");
  });
});

test("both lists say what signing each document means, of the version they got", async () => {
  const [safety, pay, film] = [
    await make("Safety", "sign"),
    await make("Pay", "sign"),
    await make("Film", "video"),
  ];
  await means(safety, "received");
  await means(pay, "agreed");
  await giveByHand([safety, pay], hr.id);
  await giveVideo(film);
  await publish(safety, "Safety, second edition", "sign");
  await means(safety, "agreed");
  const bothSay = async () => {
    const said = [
      ["Film", null],
      ["Pay", "agreed"],
      ["Safety", "received"],
    ];
    for (const { tasks } of [await mine(), await forPerson(hr.id)])
      expect(tasks.map(({ title, act }) => [title, act]).sort()).toEqual(said);
  };
  await bothSay();

  // Also once they are signed, and with a row too many.
  await t.run(async (ctx) => {
    for (const { _id } of await ctx.db.query("onboardingAssignments").collect())
      await ctx.db.patch(_id, { state: "done", finishedAt: 88 });
    for (const row of await ctx.db.query("signVersions").collect()) {
      const { _id, _creationTime, ...fields } = row;
      await ctx.db.insert("signVersions", fields);
    }
  });
  await bothSay();
});
