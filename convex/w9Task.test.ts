import { beforeEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSession } from "./lib/access";
import {
  endAssignment,
  finishAssignment,
  ownOpenAssignment,
  type TaskKind,
} from "./lib/onboarding";
import { assignVersion } from "./lib/onboardingAssign";
import {
  addVersion,
  makeTask,
  markReplaced,
  type TaskFiles,
} from "./lib/onboardingCatalog";
import { ARGS_REFUSED } from "./lib/server";
import { w9CanBeSigned, w9IsOn } from "./lib/signSwitches";
import {
  person,
  saveDocument,
  saveDocumentVersion,
  setup,
  type T,
} from "./testing.setup";
import { make as make9 } from "./w9Task";

type TaskId = Id<"onboardingTasks">;
type Switches = { signingOn: boolean; w9On?: boolean };

const BLANK = {
  key: "made-up/blank-w9",
  sha256: "2d420cbb4123dcf1fb82595b2359cfbb5d81f00b9df9d359fcc7af361d093f53",
  bytes: 1000,
};
const PAGE: TaskFiles = {
  bucket: "signing",
  file: { key: "made-up/page", sha256: "a".repeat(64), bytes: 1000 },
};
const NOT_NOW = "W-9s can't be signed right now. Tell the owner.";
const NOT_GIVEN =
  "Nothing was added. The W-9 can't be given right now. Untick it to add the rest, or tell the owner.";
/** Every way in which a W-9 can't be signed. */
const OFF: [string, Switches | null][] = [
  ["no row", null],
  ["both off", { signingOn: false, w9On: false }],
  ["only W-9s on", { signingOn: false, w9On: true }],
  ["only signing on", { signingOn: true, w9On: false }],
  ["signing on, W-9s never set", { signingOn: true }],
];
const ON: Switches = { signingOn: true, w9On: true };
/** For what is the same whatever the switches say. */
const EVERY: typeof OFF = [...OFF, ["both on", ON]];

let t: T;
let owner: { id: Id<"adminUsers">; token: string };
let worker: { id: Id<"adminUsers">; token: string };
beforeEach(async () => {
  t = setup();
  owner = await person(t, "owner");
  worker = await person(t, "employee");
  await setWorker({ name: "Pat Example", workType: "contractor" });
});

const setWorker = (fields: Partial<Doc<"adminUsers">>) =>
  t.run((ctx) => ctx.db.patch(worker.id, fields));

const turn = (to: Switches | null) =>
  t.run(async (ctx) => {
    const row = await ctx.db.query("signSettings").unique();
    if (row) await ctx.db.delete(row._id);
    if (!to) return;
    const updated = { updatedBy: owner.id, updatedAt: 1 };
    await ctx.db.insert("signSettings", { ...to, ...updated });
  });

const make = (file = BLANK, createdBy = owner.id) =>
  t.mutation(internal.w9Task.make, { createdBy, file });
/** The W-9 task, with both switches on. */
async function withBothOn(): Promise<TaskId> {
  const { taskId } = await make();
  await turn(ON);
  return taskId;
}
const makePage = (title = "Page", kind: TaskKind = "acknowledge") =>
  t.run(async (ctx) => {
    if (kind === "sign" || kind === "acknowledge") {
      const document = { kind, title, audience: "both", files: PAGE } as const;
      return saveDocument(ctx, owner.id, document);
    }
    return makeTask(ctx, await requireSession(ctx, owner.token), {
      kind,
      title,
      audience: undefined,
      files: { ...PAGE, bucket: "resources" },
    });
  });

const use = (taskId: TaskId) =>
  t.mutation(api.onboarding.unretireTask, { token: owner.token, taskId });
const retire = (taskId: TaskId) =>
  t.mutation(api.onboarding.retireTask, { token: owner.token, taskId });
const assign = (...taskIds: TaskId[]) =>
  t.mutation(api.onboarding.assign, {
    token: owner.token,
    userId: worker.id,
    taskIds,
  });
const finish = (
  assignmentId: Id<"onboardingAssignments">,
  kind: TaskKind = "taxform",
) =>
  t.run(async (ctx) => {
    const { access, assignment } = await ownOpenAssignment(
      ctx,
      worker.token,
      assignmentId,
      kind,
    );
    await finishAssignment(ctx, access, assignment, kind);
  });

const stored = () =>
  t.run(async (ctx) => ({
    tasks: await ctx.db.query("onboardingTasks").collect(),
    versions: await ctx.db.query("onboardingVersions").collect(),
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    audit: (await ctx.db.query("auditLog").collect()).filter((row) =>
      row.action.startsWith("onboarding."),
    ),
  }));
const onlyAssignment = async () => {
  const [row, ...more] = (await stored()).assignments;
  if (!row || more.length > 0) throw new Error("Not exactly one assignment");
  return row;
};

/** Refused with exactly this, and nothing is written. */
async function refused(call: () => Promise<unknown>, message: string) {
  const before = await stored();
  await expect(call()).rejects.toMatchObject({ data: message });
  expect(await stored()).toEqual(before);
}

describe("the switches", () => {
  const read = () =>
    t.run(async (ctx) => [await w9IsOn(ctx), await w9CanBeSigned(ctx)]);

  test.each(OFF)("%s: no W-9 can be signed", async (_, switches) => {
    await turn(switches);
    expect((await read())[1]).toBe(false);
  });

  test("the W-9 switch is off unless it says true, whatever signing says", async () => {
    const shown: boolean[] = [];
    for (const switches of [
      null,
      { signingOn: true },
      { signingOn: true, w9On: false },
      { signingOn: false, w9On: true },
    ]) {
      await turn(switches);
      shown.push((await read())[0] as boolean);
    }
    expect(shown).toEqual([false, false, false, true]);
  });

  test("both on: a W-9 can be signed", async () => {
    await turn(ON);
    expect(await read()).toEqual([true, true]);
  });
});

describe("making the W-9 task", () => {
  test("only our own server code can call it", () => {
    expect(make9).toHaveProperty("isInternal", true);
    expect(make9).not.toHaveProperty("isPublic");
  });

  test.each(EVERY)(
    "one for contractors, active, with the blank form as its version, with %s",
    async (_, to) => {
      await turn(to);
      const { made, taskId } = await make();
      expect(made).toBe(true);
      const { tasks, versions, audit } = await stored();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({
        _id: taskId,
        kind: "taxform",
        title: "W-9",
        audience: "contractor",
        active: true,
        createdBy: owner.id,
        currentVersion: versions[0]?._id,
      });
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({
        taskId,
        number: 1,
        bucket: "signing",
        file: BLANK,
      });
      expect(audit).toMatchObject([
        { action: "onboarding.task.created", recordId: taskId },
      ]);
      expect(audit[0]).not.toHaveProperty("actorId");
      expect(JSON.stringify(audit)).not.toContain(BLANK.key);
    },
  );

  test.each(EVERY)("a second run changes nothing with %s", async (_, to) => {
    const taskId = await withBothOn();
    await turn(to);
    const before = await stored();
    const other = { ...BLANK, key: "made-up/other" };
    expect(await make(other)).toEqual({ made: false, taskId });
    expect(await stored()).toEqual(before);
  });

  test.each(EVERY)(
    "a wrong file or account is refused with %s",
    async (_, to) => {
      await turn(to);
      const wrong = { ...BLANK, sha256: "a".repeat(64) };
      await expect(make(wrong)).rejects.toThrow("isn't the official blank W-9");
      await expect(make({ ...BLANK, bytes: 0 })).rejects.toThrow("pinned file");
      const gone = (await person(t, "hr")).id;
      await t.run((ctx) => ctx.db.delete(gone));
      await expect(make(BLANK, gone)).rejects.toThrow("No such account");
      await refused(
        () => make({ ...BLANK, title: "Mine" } as typeof BLANK),
        ARGS_REFUSED,
      );
      expect((await stored()).tasks).toEqual([]);
    },
  );
});

test.each(EVERY)(
  "the owner can't make or change one with %s",
  async (_, to) => {
    const taskId = await withBothOn();
    await turn(to);
    const page = await makePage();
    await retire(page);
    const other = await makePage("Other");
    const asOwner = (
      act: (
        ...by: [
          Parameters<typeof makeTask>[0],
          Awaited<ReturnType<typeof requireSession>>,
        ]
      ) => Promise<unknown>,
    ) =>
      t.run(async (ctx) => {
        await act(ctx, await requireSession(ctx, owner.token));
      });
    const files: TaskFiles = { bucket: "signing", file: BLANK };
    const title = "Mine";
    const no = "The W-9 can't be made or changed here.";
    await refused(
      () =>
        asOwner((ctx, access) =>
          makeTask(ctx, access, {
            kind: "taxform",
            title,
            audience: "both",
            files,
          }),
        ),
      no,
    );
    await refused(
      () =>
        asOwner((ctx, access) =>
          addVersion(ctx, access, taskId, { title, files }),
        ),
      no,
    );
    await refused(
      () =>
        t.mutation(api.onboarding.renameTask, {
          token: owner.token,
          taskId,
          title,
        }),
      "A document's title changes only when a new version is published.",
    );
    for (const [from, to] of [
      [page, taskId],
      [taskId, other],
    ] as const) {
      const before = await stored();
      await expect(
        asOwner((ctx, access) => markReplaced(ctx, access, from, to)),
      ).rejects.toThrow("The W-9 is never replaced");
      expect(await stored()).toEqual(before);
    }
  },
);

test.each(EVERY)("it can't be removed with %s", async (_, to) => {
  const { taskId } = await make();
  await turn(to);
  await refused(() => retire(taskId), "The W-9 can't be removed.");
});

describe("giving it", () => {
  test.each(OFF)(
    "refused with %s, and nothing else in the call is given",
    async (_, switches) => {
      const taskId = await withBothOn();
      const page = await makePage();
      await turn(switches);
      await refused(() => assign(page, taskId), NOT_GIVEN);
      // The inner function too, so no other way of giving gets past it.
      const direct = () =>
        t.run(async (ctx) => {
          const access = await requireSession(ctx, owner.token);
          await assignVersion(ctx, access, worker.id, taskId);
        });
      await refused(direct, NOT_GIVEN);
      expect(await assign(page)).toEqual({ given: 1 });
    },
  );

  test.each(OFF)(
    "a new one can't be given with %s, nor by asking to bring it back",
    async (_, switches) => {
      await turn(switches);
      const { taskId } = await make();
      await refused(() => assign(taskId), NOT_GIVEN);
      const before = await stored();
      await use(taskId);
      expect(await stored()).toEqual(before);
      await refused(() => assign(taskId), NOT_GIVEN);
    },
  );

  test.each(EVERY)("only a contractor can get it, with %s", async (_, to) => {
    const taskId = await withBothOn();
    await turn(to);
    await setWorker({ workType: "employee" });
    const employee =
      "W-9 is for contractors only. Untick it, or change the work type.";
    await refused(() => assign(taskId), to === ON ? employee : NOT_GIVEN);
    // Somebody without a stored work type counts as a contractor.
    await setWorker({ workType: undefined });
    if (to === ON) expect(await assign(taskId)).toEqual({ given: 1 });
    else await refused(() => assign(taskId), NOT_GIVEN);
  });

  test.each(["owner", "developer"] as const)(
    "the %s can't get it without a work type",
    async (role) => {
      const taskId = await withBothOn();
      // A developer may give tasks to anyone, so only the work type is in the way.
      const developer = await person(t, "developer");
      const userId = (role === "owner" ? owner : developer).id;
      const give = () =>
        t.mutation(api.onboarding.assign, {
          token: developer.token,
          userId,
          taskIds: [taskId],
        });
      await refused(give, "Set the work type first to give W-9, or untick it.");
      await t.run((ctx) => ctx.db.patch(userId, { workType: "contractor" }));
      expect(await give()).toEqual({ given: 1 });
    },
  );

  test("given to a contractor with both on", async () => {
    const taskId = await withBothOn();
    expect(await assign(taskId)).toEqual({ given: 1 });
    expect(await onlyAssignment()).toMatchObject({
      userId: worker.id,
      taskId,
      kind: "taxform",
      state: "open",
    });
  });

  test.each(EVERY)("one that is open is skipped, with %s", async (_, to) => {
    const taskId = await withBothOn();
    await assign(taskId);
    const before = await stored();
    await turn(to);
    expect(await assign(taskId)).toEqual({ given: 0 });
    expect(await stored()).toEqual(before);
  });

  test.each(EVERY)("refused once they signed one, with %s", async (_, to) => {
    const taskId = await withBothOn();
    await assign(taskId);
    await finish((await onlyAssignment())._id);
    await turn(to);
    await refused(
      () => assign(taskId),
      "Pat Example already signed a W-9. They can use Update my W-9.",
    );
  });

  test("given again after it was closed by hand", async () => {
    const taskId = await withBothOn();
    await assign(taskId);
    const { _id } = await onlyAssignment();
    await t.mutation(api.onboarding.closeTask, {
      token: owner.token,
      assignmentId: _id,
      reason: "Example reason",
    });
    expect(await onlyAssignment()).toMatchObject({ state: "waived" });
    expect(await assign(taskId)).toEqual({ given: 1 });
  });
});

describe("ending it", () => {
  test.each(OFF)(
    "can't be finished with %s, and stays open",
    async (_, switches) => {
      await assign(await withBothOn());
      const { _id } = await onlyAssignment();
      await turn(switches);
      await refused(() => finish(_id), NOT_NOW);
      expect(await onlyAssignment()).toMatchObject({ state: "open" });
    },
  );

  test("our own code finishes it with both on, once", async () => {
    await assign(await withBothOn());
    const { _id } = await onlyAssignment();
    await finish(_id);
    expect(await onlyAssignment()).toMatchObject({
      state: "done",
      finishedAt: expect.any(Number),
    });
    expect((await stored()).audit.at(-1)).toMatchObject({
      action: "onboarding.finished",
      actorId: worker.id,
    });
    await refused(() => finish(_id), "That task is not open for you.");
  });

  test("never on paper and never by refusing to sign", async () => {
    await assign(await withBothOn());
    const assignment = await onlyAssignment();
    const version = (await stored()).versions[0] as Doc<"onboardingVersions">;
    const by = owner.id;
    const reason = "Example reason";
    for (const ending of [
      { state: "paper", by, signedOn: Date.now(), version },
      { state: "declined", by, reason, version },
    ] as const) {
      expect(() => endAssignment(assignment, ending, Date.now())).toThrow(
        "A W-9 can only be signed here or waived.",
      );
    }
    const waived = { state: "waived", by, reason } as const;
    expect(endAssignment(assignment, waived, Date.now()).state).toBe("waived");
  });
});

describe.each(["video", "acknowledge", "sign"] as const)(
  "a task to %s is as before",
  (kind) => {
    /** By hand for a video and a document to sign: `assign` gives neither to
     * just anybody. */
    const give = async (taskId: TaskId) => {
      if (kind === "acknowledge") return assign(taskId);
      await t.run(async (ctx) => {
        const task = await ctx.db.get(taskId);
        await ctx.db.insert("onboardingAssignments", {
          userId: worker.id,
          taskId,
          versionId: task?.currentVersion as Id<"onboardingVersions">,
          kind,
          order: 1,
          assignedBy: owner.id,
          assignedAt: 1,
          state: "open",
        });
      });
    };

    test.each(EVERY)("made, changed, given and done with %s", async (_, to) => {
      await turn(to);
      const taskId = await makePage("Page", kind);
      await t.run(async (ctx) => {
        const title = "Page 2";
        if (kind !== "video") {
          const version = { title, files: PAGE };
          await saveDocumentVersion(ctx, owner.id, taskId, version);
          return;
        }
        const access = await requireSession(ctx, owner.token);
        const files: TaskFiles = { ...PAGE, bucket: "resources" };
        await addVersion(ctx, access, taskId, { title, files });
      });
      await retire(taskId);
      expect((await stored()).tasks).toMatchObject([{ active: false }]);
      await use(taskId);
      expect((await stored()).tasks).toMatchObject([
        { kind, title: "Page 2", active: true },
      ]);
      await give(taskId);
      await finish((await onlyAssignment())._id, kind);
      expect((await onlyAssignment()).state).toBe("done");
      // Done once is no reason to refuse it again. Only a W-9 has that rule.
      await give(taskId);
      const states = (await stored()).assignments.map(({ state }) => state);
      expect(states).toEqual(["done", "open"]);
    });
  },
);
