import type { FunctionArgs } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { MAX_PAIRS, MAX_PEOPLE } from "./onboardingGroups";
import {
  person,
  saveDocument,
  saveGiven,
  setup,
  type T,
} from "./testing.setup";

/** Each time files are asked for saves one row, with the versions in its key. */
vi.mock("./lib/onboardingFiles", async (original) => ({
  ...(await original<object>()),
  askToReadFiles: async (
    ctx: MutationCtx,
    versions: Doc<"onboardingVersions">[],
  ) => {
    if (versions.length === 0) return;
    await ctx.db.insert("onboardingFiles", {
      key: `asked:${versions.map(({ title }) => title).join()}`,
      state: "waiting",
    });
  },
}));

type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;
type AssignmentId = Id<"onboardingAssignments">;
type Ask = FunctionArgs<typeof api.onboardingGroups.giveToPeople>;
type Video = { taskId: TaskId; resourceId: Id<"resources"> };

const NO_ACCESS = "You do not have access to that.";
/** 9 in the evening in Granbury on January 14, and the 15th in UTC. */
const NOW = Date.UTC(2027, 0, 15, 3);
const SOON = "2027-02-01";
const LATER = "2027-03-01";

let t: T;
let hr: { id: UserId; token: string };
let pat: UserId;
let sam: UserId;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  t = setup();
  hr = await person(t, "hr");
  pat = await account("Pat");
  sam = await account("Sam");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const account = (name: string, fields: Partial<Doc<"adminUsers">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      email: `${name}@example.com`,
      name,
      role: "employee",
      workType: "employee",
      status: "active",
      createdAt: 1,
      ...fields,
    }),
  );
const newPage = (
  title: string,
  fields: { kind?: "sign"; audience?: "contractor" } = {},
) =>
  t.run((ctx) =>
    saveDocument(ctx, hr.id, {
      kind: "acknowledge",
      audience: "both",
      ...fields,
      title,
      files: {
        bucket: "signing",
        file: { key: `page/${title}`, sha256: "a".repeat(64), bytes: 9 },
      },
    }),
  );
const newVideo = (name: string, ready = true): Promise<Video> =>
  t.run(async (ctx) => {
    const by = { createdBy: hr.id, updatedAt: 1 };
    const resourceId = await ctx.db.insert("resources", {
      ...{ kind: "video", name, topic: "Time clock", roles: [], people: [] },
      ...by,
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ kind: "video", title: name, resourceId, active: true },
      ...by,
    });
    const keys = ["video", "captions", "cover"].map(
      (part) => `${name}/${part}`,
    );
    const [file, captions, cover] = keys.map((key) => ({ key }));
    if (!file) throw new Error("No file");
    const currentVersion = await ctx.db.insert("onboardingVersions", {
      ...{ taskId, number: 1, title: name, bucket: "resources", resourceId },
      ...{ file, captions, cover, createdBy: hr.id, createdAt: 1 },
    });
    await ctx.db.patch(taskId, { currentVersion });
    for (const key of ready ? keys : []) {
      await ctx.db.insert("onboardingFiles", {
        ...{ key, state: "ready", etag: "e", size: 9, readAt: 1 },
        ...(key === file.key && { lengthMs: 61_000 }),
      });
    }
    return { resourceId, taskId };
  });
/** Open already, as given another time. */
const had = (
  userId: UserId,
  taskId: TaskId,
  fields: Partial<Doc<"onboardingAssignments">> = {},
) =>
  t.run(async (ctx) => {
    const id = await saveGiven(ctx, hr.id, userId, taskId);
    await ctx.db.patch(id, fields);
    return id;
  });

const give = (ask: Partial<Ask>) =>
  t.mutation(api.onboardingGroups.giveToPeople, {
    token: hr.token,
    userIds: [pat, sam],
    taskIds: [],
    ...ask,
  });
const setDate = (
  assignmentId: AssignmentId,
  dueOn: string | null,
  token = hr.token,
) =>
  t.mutation(api.onboardingGroups.setDueDate, { token, assignmentId, dueOn });

const stored = () =>
  t.run(async (ctx) => ({
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    audit: await ctx.db.query("auditLog").collect(),
    files: await ctx.db.query("onboardingFiles").collect(),
  }));
const asked = async () =>
  (await stored()).files
    .filter(({ key }) => key.startsWith("asked:"))
    .map(({ key }) => key);
/** Refused with exactly this, and nothing at all is different after it. */
async function refused(call: () => Promise<unknown>, message: string) {
  const before = await stored();
  await expect(call()).rejects.toMatchObject({ data: message });
  expect(await stored()).toEqual(before);
}

describe("giving to several people", () => {
  test("everybody gets everything, with the date, and both lists show it", async () => {
    const taskIds = [await newPage("Rules"), await newPage("Tools")];
    expect(await give({ taskIds, dueOn: SOON })).toEqual({
      people: [pat, sam].map((userId) => ({
        ...{ userId, given: 2, madeRequired: 0, alreadyHad: 0 },
      })),
    });
    const { assignments, audit } = await stored();
    const given = [pat, sam].flatMap((userId) =>
      taskIds.map((taskId, index) => ({ userId, taskId, order: index + 1 })),
    );
    expect(assignments).toMatchObject(
      given.map((row) => ({ ...row, dueOn: SOON, assignedBy: hr.id })),
    );
    expect(
      audit.filter(({ action }) => action === "onboarding.assigned"),
    ).toMatchObject(
      given.map(({ userId, taskId }) => ({
        actorId: hr.id,
        targetId: userId,
        after: { taskId, dueOn: SOON },
      })),
    );

    const worker = await person(t, "employee");
    await give({
      userIds: [worker.id],
      taskIds: taskIds.slice(0, 1),
      dueOn: SOON,
    });
    await give({ userIds: [worker.id], taskIds: taskIds.slice(1) });
    const { token } = worker;
    const own = await t.query(api.onboarding.mine, { token });
    expect(own.tasks.map(({ dueOn }) => dueOn)).toEqual([SOON, undefined]);
    const seen = await t.query(api.onboarding.forPerson, {
      ...{ token: hr.token, userId: worker.id },
    });
    expect(seen.tasks.map(({ dueOn }) => dueOn)).toEqual([SOON, undefined]);
  });

  test("what somebody has open stays as it is, date too", async () => {
    const taskIds = [await newPage("Rules"), await newPage("Tools")];
    const [rules] = taskIds as [TaskId];
    const open = await had(pat, rules, { dueOn: LATER });
    const before = await t.run((ctx) => ctx.db.get(open));
    expect(await give({ taskIds, dueOn: SOON })).toEqual({
      people: [
        { userId: pat, given: 1, madeRequired: 0, alreadyHad: 1 },
        { userId: sam, given: 2, madeRequired: 0, alreadyHad: 0 },
      ],
    });
    expect(await t.run((ctx) => ctx.db.get(open))).toEqual(before);
    expect((await stored()).assignments).toHaveLength(4);
  });

  test.each([SOON, undefined])(
    "an open optional video becomes required, with the date %s",
    async (dueOn) => {
      const { taskId, resourceId } = await newVideo("Clip");
      const open = await had(pat, taskId, { required: false });
      const { people } = await give({ resources: [{ resourceId }], dueOn });
      expect(people).toEqual([
        { userId: pat, given: 0, madeRequired: 1, alreadyHad: 0 },
        { userId: sam, given: 1, madeRequired: 0, alreadyHad: 0 },
      ]);
      const { assignments, audit } = await stored();
      expect(assignments).toHaveLength(2);
      const row = assignments.find(({ _id }) => _id === open);
      expect([row?.required, row?.dueOn]).toEqual([undefined, dueOn]);
      const made = audit.find(
        (one) => one.action === "onboarding.madeRequired",
      );
      expect(made?.after?.dueOn).toBe(dueOn);
      // Once for everybody, and each version once.
      expect(await asked()).toEqual(["asked:Clip"]);
    },
  );

  test("an optional video is given without a date, and refused with one", async () => {
    const { resourceId } = await newVideo("Clip");
    const resources = [{ resourceId, required: false }];
    await refused(
      () => give({ resources, dueOn: SOON }),
      "Clip is optional, so it can't have a due date.",
    );
    await give({ resources });
    expect((await stored()).assignments).toMatchObject([
      { userId: pat, required: false },
      { userId: sam, required: false },
    ]);
  });

  test("a video that isn't ready gives nobody anything, and its files are asked for once", async () => {
    const taskIds = [await newPage("Rules")];
    const { taskId, resourceId } = await newVideo("Clip", false);
    expect(await give({ taskIds, resources: [{ resourceId }] })).toEqual({
      people: [],
      notReady: [{ taskId, title: "Clip", state: "waiting" }],
    });
    expect((await stored()).assignments).toEqual([]);
    expect(await asked()).toEqual(["asked:Clip"]);
  });

  test("a video that failed for one person counts as failed, whoever comes first", async () => {
    const { taskId, resourceId } = await newVideo("Clip", false);
    const open = await had(pat, taskId, { required: false, startedAt: 1 });
    await t.run(async (ctx) => {
      // Pat keeps the version they started. Sam gets the one after it.
      const started = await ctx.db.get(open);
      const version = started && (await ctx.db.get(started.versionId));
      if (!version?.file) throw new Error("No version");
      const { _id, _creationTime, ...fields } = version;
      await ctx.db.insert("onboardingFiles", {
        ...{ key: version.file.key, state: "failed" },
      });
      const currentVersion = await ctx.db.insert("onboardingVersions", {
        ...{ ...fields, number: 2, file: { key: "Clip/new" } },
      });
      await ctx.db.patch(taskId, { currentVersion });
    });
    for (const userIds of [
      [pat, sam],
      [sam, pat],
    ]) {
      expect(await give({ userIds, resources: [{ resourceId }] })).toEqual({
        people: [],
        notReady: [{ taskId, title: "Clip", state: "failed" }],
      });
    }
  });
});

describe("nobody gets anything", () => {
  test("when one person can't have one of the tasks, and both are named", async () => {
    const taskIds = [
      await newPage("Rules"),
      await newPage("Invoices", { audience: "contractor" }),
    ];
    const lee = await account("Lee", { workType: "contractor" });
    await refused(
      () => give({ userIds: [lee, sam], taskIds }),
      "Sam: Invoices is for contractors only. Untick it, or change the work type.",
    );
  });

  test("when one account is off, also when it has the task open", async () => {
    const rules = await newPage("Rules");
    const off = await account("Kim", { status: "deactivated" });
    const kimIsOff = () =>
      refused(
        () => give({ userIds: [pat, off], taskIds: [rules] }),
        "Kim: This account is off. Tasks can't be added.",
      );
    await kimIsOff();
    await had(off, rules);
    await kimIsOff();
  });

  test("when the list has a document to sign, also one that everybody has", async () => {
    const paper = await newPage("Agreement", { kind: "sign" });
    const taskIds = [await newPage("Rules"), paper];
    const owner = await person(t, "owner");
    vi.stubEnv("ADMIN_OWNER_ID", owner.id);
    const refusedForBoth = async () => {
      await refused(() => give({ taskIds }), NO_ACCESS);
      await refused(
        () => give({ token: owner.token, taskIds }),
        "Agreement is given on its own, with your password. Untick it.",
      );
    };
    await refusedForBoth();
    for (const userId of [pat, sam]) await had(userId, paper);
    await refusedForBoth();
  });

  test("when the caller may not see somebody, in the words for nobody at all", async () => {
    const taskIds = [await newPage("Invoices", { audience: "contractor" })];
    const above = await account("Olive", { role: "owner" });
    const peer = await account("Harper", { role: "hr" });
    const offAbove = await account("Omar", {
      role: "owner",
      status: "deactivated",
    });
    const gone = await account("Gone");
    await t.run((ctx) => ctx.db.delete(gone));
    const off = await account("Kim", { status: "deactivated" });
    for (const hidden of [above, peer, offAbove, gone]) {
      // Also next to people who would be refused by name.
      for (const userIds of [[hidden], [off, pat, hidden], [hidden, off]]) {
        await refused(() => give({ userIds, taskIds }), NO_ACCESS);
      }
    }
  });

  test("when the caller is in the list and there is a date", async () => {
    const taskIds = [await newPage("Rules")];
    const userIds = [pat, hr.id];
    await refused(
      () => give({ userIds, taskIds, dueOn: SOON }),
      "You can't set your own due date.",
    );
    await give({ userIds, taskIds });
    expect((await stored()).assignments).toHaveLength(2);
  });

  test("an owner includes themselves with a date", async () => {
    const { id, token } = await person(t, "owner");
    await give({
      token,
      userIds: [id, pat],
      taskIds: [await newPage("Rules")],
      dueOn: SOON,
    });
    expect((await stored()).assignments.map((row) => row.dueOn)).toEqual([
      SOON,
      SOON,
    ]);
  });

  test("when the caller may not give tasks at all", async () => {
    const taskIds = [await newPage("Rules")];
    const { token } = await person(t, "manager");
    await refused(() => give({ token, taskIds }), NO_ACCESS);
  });

  test.each([
    ["2027-01-13", "Choose today or a later day."],
    ["2028-01-15", "Choose a day within one year."],
    ["2027-02-29", "Enter a full date, like 03/14/2027."],
    ["", "Enter a full date, like 03/14/2027."],
  ])("when the day is %j", async (dueOn, message) => {
    const taskIds = [await newPage("Rules")];
    await refused(() => give({ taskIds, dueOn }), message);
  });

  test("when today is over in Granbury", async () => {
    const taskIds = [await newPage("Rules")];
    const midnight = Date.UTC(2027, 0, 15, 6);
    vi.setSystemTime(midnight - 1);
    await give({ taskIds, dueOn: "2027-01-14" });
    vi.setSystemTime(midnight);
    await refused(
      () => give({ taskIds, dueOn: "2027-01-14" }),
      "Choose today or a later day.",
    );
    expect((await stored()).assignments).toHaveLength(2);
  });
});

describe("how much at a time", () => {
  test("each person once, and not too many people or tasks", async () => {
    const taskIds = [await newPage("Rules")];
    await refused(
      () => give({ taskIds, userIds: [] }),
      "Choose at least one person.",
    );
    await refused(() => give({}), "Tick at least one task.");
    await refused(
      () => give({ taskIds, userIds: [pat, sam, pat] }),
      "A person is in the list twice.",
    );
    const [rules] = taskIds as [TaskId];
    await refused(
      () => give({ taskIds: [rules, rules] }),
      "A task is in the list twice.",
    );
    const crowd: UserId[] = [];
    for (let i = 0; i <= MAX_PEOPLE; i++) crowd.push(await account(`P${i}`));
    await refused(
      () => give({ taskIds, userIds: crowd }),
      "Choose at most 25 people at a time.",
    );
    const { resourceId } = await newVideo("Clip");
    const each = Math.floor(MAX_PAIRS / MAX_PEOPLE) + 1;
    for (const tasks of [
      { taskIds: Array.from({ length: each }, () => rules) },
      { resources: Array.from({ length: each }, () => ({ resourceId })) },
    ]) {
      await refused(
        () => give({ ...tasks, userIds: crowd.slice(1) }),
        "That is more than 100 tasks for everybody together. Choose fewer people or fewer tasks.",
      );
    }
  });

  test("the most at a time uses less than half of what Convex allows", async () => {
    const each = MAX_PAIRS / MAX_PEOPLE;
    const videos: Video[] = [];
    for (let i = 0; i < each; i++) videos.push(await newVideo(`Clip ${i}`));
    const crowd: UserId[] = [];
    for (let i = 0; i < MAX_PEOPLE; i++) crowd.push(await account(`P${i}`));
    // Everybody has had each of them before, and a long list besides.
    await t.run(async (ctx) => {
      for (const userId of crowd) {
        for (let i = 0; i < 40; i++) {
          const { taskId } = videos[i % each] as Video;
          const id = await saveGiven(ctx, hr.id, userId, taskId);
          await ctx.db.patch(id, { state: "done", finishedAt: 2 });
        }
      }
    });
    const ask = {
      token: hr.token,
      userIds: crowd,
      taskIds: [],
      resources: videos.map(({ resourceId }) => ({ resourceId })),
      dueOn: SOON,
    };
    const { answer, used } = await t.run(async (ctx) => {
      const answer = await ctx.runMutation(
        api.onboardingGroups.giveToPeople,
        ask,
      );
      return { answer, used: await ctx.meta.getTransactionMetrics() };
    });
    expect(answer.people.map(({ given }) => given)).toEqual(
      crowd.map(() => each),
    );
    for (const [what, { used: count, remaining }] of Object.entries(used)) {
      expect(count, what).toBeLessThan(remaining);
    }
  });
});

describe("changing a due date", () => {
  const changes = async () =>
    (await stored()).audit.filter((row) => row.action === "onboarding.dueDate");

  test("sets, moves and removes it, with a row for each change only", async () => {
    const id = await had(pat, await newPage("Rules"));
    const open = await t.run((ctx) => ctx.db.get(id));
    // Spaces around the day don't count: the second one is the same day again.
    const steps = [LATER, `\t${LATER} `, ` ${SOON} `, null, null];
    for (const sent of steps) {
      expect(await setDate(id, sent)).toBeNull();
      const row = await t.run((ctx) => ctx.db.get(id));
      const dueOn = sent?.trim();
      expect(row).toEqual(dueOn ? { ...open, dueOn } : open);
    }
    const row = (before: string | null, dueOn: string | null) => ({
      actorId: hr.id,
      targetId: pat,
      before: { dueOn: before },
      after: { assignmentId: id, taskId: open?.taskId, dueOn },
    });
    const rows = await changes();
    expect(rows).toHaveLength(3);
    expect(rows).toMatchObject([
      row(null, LATER),
      row(LATER, SOON),
      row(SOON, null),
    ]);
  });

  test("the same day again is fine after it has passed, another past one isn't", async () => {
    const id = await had(pat, await newPage("Rules"), { dueOn: "2027-01-10" });
    const before = await stored();
    await setDate(id, "2027-01-10");
    expect(await stored()).toEqual(before);
    await refused(
      () => setDate(id, "2027-01-13"),
      "Choose today or a later day.",
    );
  });

  test("only for somebody the caller may give tasks to", async () => {
    const rules = await newPage("Rules");
    const peer = await account("Harper", { role: "hr" });
    const gone = await had(pat, rules);
    await t.run((ctx) => ctx.db.delete(gone));
    for (const id of [await had(peer, rules), gone]) {
      await refused(() => setDate(id, SOON), NO_ACCESS);
    }
    const { token } = await person(t, "manager");
    const open = await had(pat, rules);
    await refused(() => setDate(open, SOON, token), NO_ACCESS);
    const own = await had(hr.id, rules);
    await refused(() => setDate(own, SOON), "You can't set your own due date.");
    const off = await account("Kim", { status: "deactivated" });
    const ofOff = await had(off, rules);
    await refused(
      () => setDate(ofOff, SOON),
      "This account is off. Tasks can't be added.",
    );
  });

  test("only on an open required task that isn't a document to sign", async () => {
    const rules = await newPage("Rules");
    for (const state of ["done", "paper", "declined", "waived"] as const) {
      const id = await had(pat, rules, { state, dueOn: SOON });
      await refused(() => setDate(id, null), "That task has already ended.");
    }
    const { taskId } = await newVideo("Clip");
    const optional = await had(pat, taskId, { required: false });
    await refused(
      () => setDate(optional, SOON),
      "Only a required task can have a due date.",
    );
    const paper = await had(pat, await newPage("Deal", { kind: "sign" }));
    await refused(
      () => setDate(paper, SOON),
      "A document to sign can't have a due date.",
    );
  });
});
