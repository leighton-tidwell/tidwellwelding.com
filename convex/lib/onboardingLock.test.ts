import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { person, setup } from "../testing.setup";
import type { TaskKind, WorkType } from "./onboarding";
import {
  AS_IF_ON,
  closesFor,
  LOCKED_MESSAGE,
  type LockFacts,
  lockCanCover,
  lockIsOn,
} from "./onboardingLock";
import type { Role } from "./permissions";

const KINDS: TaskKind[] = ["video", "acknowledge", "sign", "taxform"];
const NEVER = { when: "never" };
const NOW = { when: "now" };
const through = (day: string) => ({ when: "after", day });

/** Noon in Granbury on March 10, 2027. */
const NOON = Date.UTC(2027, 2, 10, 18);
const YESTERDAY = "2027-03-09";
const TODAY = "2027-03-10";
const TOMORROW = "2027-03-11";
const NEXT_WEEK = "2027-03-17";

const someone = (
  fields: { role?: Role; workType?: WorkType; onboardedAt?: number } = {},
): Doc<"adminUsers"> => ({
  _id: "someone" as Id<"adminUsers">,
  _creationTime: 0,
  email: "someone@example.com",
  createdAt: 0,
  role: "employee",
  workType: "contractor",
  ...fields,
});
const newHire = someone();
const onboarded = someone({ onboardedAt: 1 });

type Task = LockFacts["assignments"][number];
const task = (kind: TaskKind = "video", fields: Partial<Task> = {}): Task => ({
  kind,
  state: "open",
  ...fields,
});
const due = (dueOn: string, kind?: TaskKind) => task(kind, { dueOn });

const closes = (who: Doc<"adminUsers">, facts: Partial<LockFacts> = {}) =>
  closesFor(who, {
    assignments: [],
    neverGiven: [],
    switches: AS_IF_ON,
    now: NOON,
    ...facts,
  });

describe("who it is for", () => {
  /** Fails when anything of it is looked at. */
  const unread = new Proxy({} as LockFacts, {
    get(_, name) {
      throw new Error(`${String(name)} was read`);
    },
  });
  const everyKind: Partial<LockFacts> = {
    assignments: KINDS.map((kind) => task(kind)),
    neverGiven: KINDS,
  };

  test.each<[Role, WorkType | undefined]>([
    ["owner", undefined],
    ["owner", "contractor"],
    ["developer", undefined],
    ["developer", "contractor"],
    ["employee", "employee"],
    ["manager", "employee"],
    ["hr", "employee"],
  ])("never for role %s with work type %s", (role, workType) => {
    const who = someone({ role, workType });
    expect(lockCanCover(who)).toBe(false);
    expect(closes(who, everyKind)).toEqual(NEVER);
    // With no task at all, and what they never got.
    expect(closes(who, { neverGiven: KINDS })).toEqual(NEVER);
    expect(closes(who)).toEqual(NEVER);
    // Decided before a task or a switch is looked at.
    expect(closesFor(who, unread)).toEqual(NEVER);
  });

  test.each<[Role | undefined, WorkType | undefined]>([
    ["employee", "contractor"],
    ["employee", undefined],
    ["manager", "contractor"],
    ["manager", undefined],
    ["hr", "contractor"],
    ["hr", undefined],
    [undefined, undefined],
  ])("for role %s with work type %s", (role, workType) => {
    const who = someone({ role, workType });
    expect(lockCanCover(who)).toBe(true);
    expect(closes(who, everyKind)).toEqual(NOW);
    expect(closes(who, { neverGiven: ["video"] })).toEqual(NOW);
    expect(closes(who)).toEqual(NEVER);
  });

  test("the role and work type of this moment count", () => {
    const facts = { assignments: [task()] };
    expect(closes({ ...newHire, role: "owner" }, facts)).toEqual(NEVER);
    expect(closes({ ...newHire, workType: "employee" }, facts)).toEqual(NEVER);
    expect(closes(newHire, facts)).toEqual(NOW);
  });
});

describe("which tasks count", () => {
  test.each(KINDS)("an open %s does", (kind) => {
    expect(closes(newHire, { assignments: [task(kind)] })).toEqual(NOW);
    expect(closes(onboarded, { assignments: [task(kind)] })).toEqual(NOW);
  });

  test.each(["done", "paper", "declined", "waived"] as const)(
    "one that is %s doesn't",
    (state) => {
      const ended = task("video", { state });
      expect(closes(newHire, { assignments: [ended] })).toEqual(NEVER);
      expect(closes(newHire, { assignments: [ended, task()] })).toEqual(NOW);
    },
  );

  test("an optional one doesn't, whatever its date", () => {
    const optional = [
      task("video", { required: false }),
      task("sign", { required: false, dueOn: YESTERDAY }),
    ];
    for (const who of [newHire, onboarded]) {
      expect(closes(who, { assignments: optional })).toEqual(NEVER);
      expect(
        closes(who, { assignments: [...optional, task("video")] }),
      ).toEqual(NOW);
    }
  });

  test("a kind nobody knows does, with everything off", () => {
    const unknown = task("quiz" as TaskKind);
    const switches = { signingOn: false, w9On: false };
    expect(closes(newHire, { assignments: [unknown], switches })).toEqual(NOW);
  });
});

describe("a starter task that was never given", () => {
  test("counts like an open one, also for somebody with no tasks at all", () => {
    for (const kind of KINDS) {
      expect(closes(newHire, { neverGiven: [kind] })).toEqual(NOW);
    }
  });

  test("has no date, so an onboarded person doesn't get one from another task", () => {
    expect(
      closes(onboarded, {
        assignments: [due(NEXT_WEEK)],
        neverGiven: ["video"],
      }),
    ).toEqual(NOW);
  });

  test("still counts when it was given as optional, or made optional later", () => {
    const optional = task("video", { required: false });
    for (const state of ["open", "done", "waived"] as const) {
      expect(
        closes(onboarded, {
          assignments: [{ ...optional, state }],
          neverGiven: ["video"],
        }),
      ).toEqual(NOW);
    }
  });
});

describe("the switches", () => {
  const cases = [true, false].flatMap((signingOn) =>
    [true, false].map((w9On) => ({ signingOn, w9On })),
  );

  test.each(cases)("signing $signingOn, W-9s $w9On", (switches) => {
    const counts: Record<TaskKind, boolean> = {
      video: true,
      acknowledge: switches.signingOn,
      sign: switches.signingOn,
      taxform: switches.signingOn && switches.w9On,
    };
    for (const kind of KINDS) {
      const expected = counts[kind] ? NOW : NEVER;
      for (const who of [newHire, onboarded]) {
        expect(
          closes(who, { assignments: [task(kind)], switches }),
          kind,
        ).toEqual(expected);
        expect(
          closes(who, { assignments: [due(YESTERDAY, kind)], switches }),
          kind,
        ).toEqual(expected);
        expect(closes(who, { neverGiven: [kind], switches }), kind).toEqual(
          expected,
        );
      }
    }
  });

  test("a task that waits doesn't hide one that counts", () => {
    const switches = { signingOn: true, w9On: false };
    const assignments = [task("taxform"), task("video")];
    expect(closes(newHire, { assignments, switches })).toEqual(NOW);
    expect(
      closes(newHire, {
        assignments: [task("taxform"), task("video", { state: "done" })],
        switches,
      }),
    ).toEqual(NEVER);
  });

  test("a date of a task that waits doesn't count either", () => {
    const assignments = [due(TOMORROW, "sign"), due(NEXT_WEEK)];
    const switches = { signingOn: false, w9On: false };
    expect(closes(onboarded, { assignments, switches })).toEqual(
      through(NEXT_WEEK),
    );
    expect(closes(onboarded, { assignments })).toEqual(through(TOMORROW));
  });
});

describe("due dates", () => {
  test("do nothing for somebody who hasn't finished their first tasks", () => {
    expect(closes(newHire, { assignments: [due(NEXT_WEEK)] })).toEqual(NOW);
  });

  test("keep it open through that day for somebody who has", () => {
    const on = (dueOn: string) =>
      closes(onboarded, { assignments: [due(dueOn)] });
    expect(on(NEXT_WEEK)).toEqual(through(NEXT_WEEK));
    expect(on(TODAY)).toEqual(through(TODAY));
    expect(on(YESTERDAY)).toEqual(NOW);
  });

  test("the first of them counts, and a task without one closes it at once", () => {
    const later = [due(NEXT_WEEK), due(TOMORROW)];
    expect(closes(onboarded, { assignments: later })).toEqual(
      through(TOMORROW),
    );
    expect(
      closes(onboarded, { assignments: [...later, due(YESTERDAY)] }),
    ).toEqual(NOW);
    expect(closes(onboarded, { assignments: [...later, task()] })).toEqual(NOW);
  });

  test("only the ones that are still open and required count", () => {
    expect(
      closes(onboarded, {
        assignments: [
          due(NEXT_WEEK),
          { ...due(YESTERDAY), state: "done" },
          { ...due(TOMORROW), required: false },
        ],
      }),
    ).toEqual(through(NEXT_WEEK));
  });

  test.each([
    "",
    "soon",
    "2027-04-31",
    "2027-3-20",
    "2027-03-20T10:00",
    "9999-01-01",
    " 2027-03-20",
  ])("%j is not a day, so it counts as none", (dueOn) => {
    expect(closes(onboarded, { assignments: [due(dueOn)] })).toEqual(NOW);
  });

  // Midnight in Granbury is 6:00 in winter and 5:00 in summer, in UTC.
  test.each([
    ["winter", "2027-01-15", Date.UTC(2027, 0, 16, 6)],
    ["summer", "2027-07-15", Date.UTC(2027, 6, 16, 5)],
    [
      "the night before the clocks go forward",
      "2027-03-13",
      Date.UTC(2027, 2, 14, 6),
    ],
    ["the day the clocks go forward", "2027-03-14", Date.UTC(2027, 2, 15, 5)],
    ["the day the clocks go back", "2027-11-07", Date.UTC(2027, 10, 8, 6)],
  ])("the day ends at midnight in Granbury: %s", (_, day, midnight) => {
    const assignments = [due(day)];
    expect(closes(onboarded, { assignments, now: midnight - 1 })).toEqual(
      through(day),
    );
    expect(closes(onboarded, { assignments, now: midnight })).toEqual(NOW);
  });
});

test("somebody the rule names is locked once the setting is on", async () => {
  const t = setup();
  const worker = await person(t, "employee");
  const by = { createdBy: worker.id };
  const { on, row, assignments } = await t.run(async (ctx) => {
    await ctx.db.insert("shopSettings", {
      key: "onboardingLock",
      onboardingLock: true,
      updatedAt: 0,
    });
    await ctx.db.insert("signSettings", {
      signingOn: true,
      w9On: true,
      updatedBy: worker.id,
      updatedAt: 0,
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...by,
      kind: "video",
      title: "Example video",
      active: true,
      updatedAt: 0,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...by,
      taskId,
      number: 1,
      title: "Example video",
      bucket: "resources",
      file: { key: "example-key", sha256: "0".repeat(64), bytes: 1 },
      createdAt: 0,
    });
    await ctx.db.insert("onboardingAssignments", {
      userId: worker.id,
      taskId,
      versionId,
      kind: "video",
      order: 0,
      assignedBy: worker.id,
      assignedAt: 0,
      state: "open",
    });
    return {
      on: await lockIsOn(ctx),
      row: await ctx.db.get(worker.id),
      assignments: await ctx.db.query("onboardingAssignments").collect(),
    };
  });
  if (!row) throw new Error("No account");
  expect(on).toBe(true);
  expect(closes(row, { assignments })).toEqual(NOW);
  expect(closes(row, { neverGiven: KINDS })).toEqual(NOW);

  const { token } = worker;
  expect((await t.query(api.people.me, { token }))?.locked).toBe(true);
  await expect(t.query(api.timeClock.myJobs, { token })).rejects.toMatchObject({
    data: LOCKED_MESSAGE,
  });
  expect(await t.query(api.timeClock.myDay, { token })).not.toBeNull();
});
