import { beforeEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import type { Audience, TaskKind, WorkType } from "./lib/onboarding";
import { assignVersion } from "./lib/onboardingAssign";
import { addVersion, makeTask, type TaskFiles } from "./lib/onboardingCatalog";
import type { Permission } from "./lib/permissions";
import { person, setup, type T } from "./testing.setup";

const NO_ACCESS = "You do not have access to that.";
const OFF = "This account is off. Tasks can't be added.";
const DOCUMENTS = ["acknowledge", "sign"] as const;

type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;
type AssignmentId = Id<"onboardingAssignments">;
type Signed = { id: UserId; token: string };

const filesFor = (kind: TaskKind): TaskFiles => {
  const pin = (key: string, digit: string) => ({
    key: `secret/${key}`,
    sha256: digit.repeat(64),
    bytes: 4321,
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
  t.run(async (ctx) =>
    makeTask(ctx, await requireSession(ctx, hr.token), {
      kind,
      title,
      audience,
      files: filesFor(kind),
    }),
  );
const publish = (
  taskId: TaskId,
  title: string,
  kind: TaskKind = "acknowledge",
) =>
  t.run(async (ctx) =>
    addVersion(ctx, await requireSession(ctx, hr.token), taskId, {
      title,
      files: filesFor(kind),
    }),
  );
const retire = (taskId: TaskId) =>
  t.mutation(api.onboarding.retireTask, { token: hr.token, taskId });

const assign = (taskIds: TaskId[], userId = worker, token = hr.token) =>
  t.mutation(api.onboarding.assign, { token, userId, taskIds });
const direct = (taskId: TaskId, userId = worker, token = hr.token) =>
  t.run(async (ctx) =>
    assignVersion(ctx, await requireSession(ctx, token), userId, taskId),
  );
const mine = (token = hr.token) => t.query(api.onboarding.mine, { token });

/** Ends an open assignment by hand: nothing public does it yet. */
const end = (
  id: AssignmentId,
  fields: Partial<Doc<"onboardingAssignments">> = {
    state: "done",
    finishedAt: 2,
  },
) => t.run((ctx) => ctx.db.patch(id, fields));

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
    const [form, page] = [await make("Form", "sign"), await make("Page")];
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
        kind: taskId === form ? "sign" : "acknowledge",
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
      await make("Old", "sign", "employee"),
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
  const forEmployees = (who: string) =>
    `Page is for ${who} only. Untick it, or change the work type.`;
  const NOT_SET = "Set the work type first to give Page, or untick it.";

  describe.each(DOCUMENTS)("to %s", (kind) => {
    test.each<[Audience, WorkType | undefined, string | null]>([
      ["employee", "employee", null],
      ["employee", "contractor", forEmployees("employees")],
      ["employee", undefined, NOT_SET],
      ["contractor", "employee", forEmployees("contractors")],
      ["contractor", "contractor", null],
      ["contractor", undefined, NOT_SET],
      ["both", "employee", null],
      ["both", "contractor", null],
      ["both", undefined, null],
    ])("for %s, person %s: %s", async (audience, workType, message) => {
      await setAccount(worker, { workType });
      const taskId = await make("Page", kind, audience);
      if (message) {
        await refused(() => assign([taskId]), message);
        await refused(() => direct(taskId), message);
      } else {
        expect(await assign([taskId])).toEqual({ given: 1 });
      }
    });
  });

  test("a document that doesn't say who it is for", async () => {
    const taskId = await make("Page", "sign");
    await t.run((ctx) => ctx.db.patch(taskId, { audience: undefined }));
    await refused(
      () => assign([taskId]),
      "Page doesn't say who it is for. Untick it.",
    );
  });

  test("no video, whoever asks and however it was made, nor the papers beside it", async () => {
    const [page, film] = [await make("Page"), await make("Film", "video")];
    const NOT_YET = "Videos can't be given yet. Untick them.";
    const developer = await person(t, "developer");
    for (const { token } of [hr, developer]) {
      await refused(() => assign([film], worker, token), NOT_YET);
      await refused(() => assign([page, film], worker, token), NOT_YET);
      await refused(() => assign([film, page], worker, token), NOT_YET);
      await refused(() => direct(film, worker, token), NOT_YET);
    }
    await retire(film);
    await refused(() => assign([film]), NOT_YET);
    expect(await stored()).toEqual(NOTHING);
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
    const misfit = await make("Misfit", "sign", "employee");
    const RETIRED = "Retired is no longer in use. Untick it.";
    const MISFIT = "Set the work type first to give Misfit, or untick it.";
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
    for (const role of ["owner", "developer"] as const) {
      const userId = await account({ role });
      expect(await assign([taskId], userId, me.token)).toEqual({ given: 1 });
      expect((await given()).at(-1)).toEqual([userId, taskId]);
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
      // Before the list itself is looked at.
      await refused(() => assign([], target, caller.token), NO_ACCESS);
    }
  });

  test("not once the person has risen to the caller's rank", async () => {
    const taskId = await make("Page");
    await assign([taskId]);
    await setAccount(worker, { role: "hr" });
    await refused(() => assign([taskId]), NO_ACCESS);
  });

  test("not without the permission, nor without a session", async () => {
    const taskId = await make("Page");
    const manager = await person(t, "manager");
    for (const userId of [worker, manager.id]) {
      await refused(() => assign([taskId], userId, manager.token), NO_ACCESS);
      await refused(() => direct(taskId, userId, manager.token), NO_ACCESS);
    }
    await refused(() => assign([taskId], worker, "nobody"), "Not signed in.");
  });

  test("an override gives it for people below only, or takes it away", async () => {
    const taskId = await make("Page");
    const manager = await person(t, "manager");
    await override(manager.id, "onboarding.manage", "grant");
    const peer = await account({ role: "manager" });
    for (const above of [peer, hr.id]) {
      await refused(() => assign([taskId], above, manager.token), NO_ACCESS);
    }
    expect(await assign([taskId], worker, manager.token)).toEqual({ given: 1 });

    await override(hr.id, "onboarding.manage", "deny");
    for (const userId of [worker, hr.id]) {
      await refused(() => assign([taskId], userId), NO_ACCESS);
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
  async function giveMe(...taskIds: TaskId[]): Promise<AssignmentId[]> {
    await assign(taskIds, hr.id);
    const { assignments } = await stored();
    return assignments.slice(-taskIds.length).map(({ _id }) => _id);
  }
  /** Saves a video as given to HR, by hand: nothing gives one yet. */
  const giveMeVideo = (taskId: TaskId, order = 1): Promise<AssignmentId> =>
    t.run(async (ctx) => {
      const task = await ctx.db.get(taskId);
      return await ctx.db.insert("onboardingAssignments", {
        userId: hr.id,
        taskId,
        versionId: task?.currentVersion as Id<"onboardingVersions">,
        kind: "video",
        order,
        assignedBy: hr.id,
        assignedAt: 1,
        state: "open",
      });
    });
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
  const OPEN = {
    state: "open",
    givenAt: expect.any(Number),
    closedAt: null,
    closedBy: null,
    seconds: null,
    secondsLeft: null,
    misfit: null,
    askedAgain: null,
  };

  test("exactly eleven fields, in the order given, ended ones too, and reading writes nothing", async () => {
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
    const open = await giveMeVideo(film, 3);
    const [refusedOne] = (await giveMe(page)) as [AssignmentId];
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
    expect(JSON.stringify(answer)).not.toMatch(
      /private reason|Wanda|refus|secret|a{64}|4321|@/i,
    );
    expect(await everything()).toEqual(before);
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
    await expect(mine("nobody")).rejects.toMatchObject({
      data: "Not signed in.",
    });
  });

  test("the title and length are those of the version they got", async () => {
    const taskId = await make("Film", "video");
    await giveMeVideo(taskId);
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
    const id = await giveMeVideo(await make("Film", "video"));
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
      await giveMeVideo(await make("Measured", "video"), 1),
      await giveMeVideo(await make("Unknown", "video"), 2),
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
    await giveMeVideo(film);
    const [, oldId] = await giveMe(form, old, both);
    await end(oldId as AssignmentId);
    const misfits = async () => (await mine()).tasks.map((x) => x.misfit);
    expect(await misfits()).toEqual([null, null, null, null]);
    await setAccount(hr.id, { workType: "contractor" });
    expect(await misfits()).toEqual([null, "wrongWorkType", null, null]);
    await setAccount(hr.id, { workType: undefined });
    expect(await misfits()).toEqual([null, "workTypeNotSet", null, null]);
    await setAccount(hr.id, { workType: "employee" });
    expect(await misfits()).toEqual([null, null, null, null]);
    await t.run((ctx) => ctx.db.patch(form, { audience: undefined }));
    expect(await misfits()).toEqual([null, "notMarked", null, null]);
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
