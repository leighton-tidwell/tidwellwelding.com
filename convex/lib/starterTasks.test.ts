import { describe, expect, test } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import {
  hasWholeSet,
  isCovered,
  missingToday,
  missingWith,
  STARTER_KINDS,
  STARTER_SETS,
  type StarterKey,
  type StarterSet,
  starterMisfit,
  tasksBehind,
} from "./starterTasks";

const SET = STARTER_SETS.hr as StarterSet;
const taskOf = (key: string) => `task ${key}` as Id<"onboardingTasks">;
const row = (key: StarterKey, taskId = taskOf(key)) => ({ key, taskId });
const ROWS = SET.map((key) => row(key));
const TASKS = SET.map((key) => ({
  _id: taskOf(key),
  kind: STARTER_KINDS[key][0] ?? "video",
  audience: key.startsWith("6") ? undefined : ("contractor" as const),
  active: true,
}));
const BEHIND = tasksBehind(ROWS, TASKS);
const somebody = (fields: Partial<Doc<"adminUsers">> = {}) =>
  ({ role: "hr", ...fields }) as Doc<"adminUsers">;
const HR = somebody();
const give = (
  key: string,
  required?: boolean,
  state: Doc<"onboardingAssignments">["state"] = "open",
) => ({ taskId: taskOf(key), required, state });
const ALL = SET.map((key) => give(key));
const without = (key: StarterKey) =>
  ALL.filter(({ taskId }) => taskId !== taskOf(key));

const ON = { w9On: true };
const OFF = { w9On: false };

test("the set of each role, in order", () => {
  expect(STARTER_SETS).toEqual({
    employee: ["w9", "pay", "safety", "6A"],
    manager: ["w9", "pay", "safety", "6A", "6B"],
    hr: ["w9", "pay", "safety", "6A", "6B", "6C"],
  });
});

test.each([
  ["employee", { contractor: true, employee: false, none: true }],
  ["manager", { contractor: true, employee: false, none: true }],
  ["hr", { contractor: true, employee: false, none: true }],
  ["owner", { contractor: false, employee: false, none: false }],
  ["developer", { contractor: false, employee: false, none: false }],
  [undefined, { contractor: false, employee: false, none: false }],
] as const)("who is covered, with the role %s", (role, expected) => {
  const covered = (workType?: "contractor" | "employee") =>
    isCovered({ role, workType } as Doc<"adminUsers">);
  expect({
    contractor: covered("contractor"),
    employee: covered("employee"),
    none: covered(),
  }).toEqual(expected);
});

describe("missing today", () => {
  const NOT_W9 = ["pay", "safety", "6A", "6B", "6C"];
  test.each([
    ["W-9s off", OFF, NOT_W9],
    ["W-9s on", ON, ["w9", ...NOT_W9]],
  ])("a person with no task at all, %s", (_, now, expected) => {
    expect(missingToday(HR, BEHIND, [], now)).toEqual(expected);
    // Nor does it matter whether there is a task to give.
    expect(missingToday(HR, new Map(), [], now)).toEqual(expected);
  });

  test("only what is in the set of their role", () => {
    const employee = somebody({ role: "employee" });
    expect(missingToday(employee, BEHIND, [], OFF)).toEqual([
      "pay",
      "safety",
      "6A",
    ]);
    const given = [give("pay"), give("safety"), give("6A")];
    expect(missingToday(employee, BEHIND, given, OFF)).toEqual([]);
  });

  test("never for an owner, a developer or somebody on payroll", () => {
    for (const fields of [
      { role: "owner" },
      { role: "developer" },
      { role: undefined },
      { workType: "employee" },
    ] as const) {
      const person = somebody(fields);
      expect(missingToday(person, new Map(), [], ON)).toEqual([]);
      expect(hasWholeSet(person, BEHIND, ALL)).toBe(false);
    }
  });

  test("never for an account that is off, but for an invited one it counts", () => {
    const missing = (status: Doc<"adminUsers">["status"]) =>
      missingToday(somebody({ status }), BEHIND, [], OFF);
    expect(missing("deactivated")).toEqual([]);
    expect(missing("invited")).toEqual(NOT_W9);
    expect(missing("active")).toEqual(NOT_W9);
  });

  test("missingWith counts for an account that is off too", () => {
    for (const status of ["deactivated", "invited", "active"] as const) {
      const person = somebody({ status });
      expect(missingWith(person, BEHIND, [], OFF)).toEqual(NOT_W9);
      expect(missingWith(person, BEHIND, ALL, ON)).toEqual([]);
    }
    const payroll = somebody({ workType: "employee", status: "deactivated" });
    expect(missingWith(payroll, BEHIND, [], ON)).toEqual([]);
  });

  test("given as required isn't missing, also when it says so by itself", () => {
    expect(missingToday(HR, BEHIND, ALL, ON)).toEqual([]);
    const said = SET.map((key) => give(key, true));
    expect(missingToday(HR, BEHIND, said, ON)).toEqual([]);
  });

  test("optional now is missing, and once as required isn't", () => {
    for (const state of ["open", "waived"] as const) {
      const optional = [...without("6A"), give("6A", false, state)];
      expect(missingToday(HR, BEHIND, optional, ON)).toEqual(["6A"]);
      expect(hasWholeSet(HR, BEHIND, optional)).toBe(false);
      const both = [...optional, give("6A"), give("6A", false)];
      expect(missingToday(HR, BEHIND, both, ON)).toEqual([]);
    }
  });

  // Also what one finished as required would be if it became optional later.
  test("finished isn't missing, also when it is optional now", () => {
    const finished = [...without("6A"), give("6A", false, "done")];
    expect(missingToday(HR, BEHIND, finished, ON)).toEqual([]);
    expect(missingWith(HR, BEHIND, finished, ON)).toEqual([]);
    expect(hasWholeSet(HR, BEHIND, finished)).toBe(true);
  });

  test("another task doesn't stand in for it", () => {
    const other = [...without("pay"), give("something else")];
    expect(missingToday(HR, BEHIND, other, ON)).toEqual(["pay"]);
  });

  test("nothing behind a key: missing, whatever was given", () => {
    const behind = new Map(BEHIND);
    behind.delete("6B");
    expect(missingToday(HR, behind, ALL, ON)).toEqual(["6B"]);
  });
});

describe("the task behind each key", () => {
  const keys = (...args: Parameters<typeof tasksBehind>) => [
    ...tasksBehind(...args).keys(),
  ];
  const but6B = SET.filter((key) => key !== "6B");

  test("is the one its row names", () => {
    expect([...BEHIND]).toEqual(SET.map((key) => [key, taskOf(key)]));
  });

  test("isn't there without a row, with two rows or without the task", () => {
    const none = ROWS.filter(({ key }) => key !== "6B");
    expect(keys(none, TASKS)).toEqual(but6B);
    for (const second of [row("6B"), row("6B", taskOf("6C"))]) {
      expect(keys([...ROWS, second], TASKS)).toEqual(but6B);
    }
    const gone = TASKS.filter(({ _id }) => _id !== taskOf("6B"));
    expect(keys(ROWS, gone)).toEqual(but6B);
  });

  test.each([
    [
      "pay",
      { kind: "video", audience: undefined },
      "is the wrong kind for pay",
    ],
    ["pay", { audience: "employee" }, "isn't for contractors"],
    ["pay", { audience: undefined }, "isn't for contractors"],
    ["w9", { audience: "employee" }, "isn't for contractors"],
    ["6B", { kind: "sign", audience: "both" }, "is the wrong kind for 6B"],
    ["6B", { active: false }, "is no longer in use"],
  ] as const)(
    "isn't there when it can't be: %s with %o",
    (key, fields, why) => {
      const tasks = TASKS.map((task) =>
        task._id === taskOf(key) ? { ...task, ...fields } : task,
      );
      const changed = tasks.find(({ _id }) => _id === taskOf(key));
      expect(changed && starterMisfit(key, changed)).toBe(why);
      expect(keys(ROWS, tasks)).toEqual(SET.filter((one) => one !== key));
    },
  );

  test("may be for everybody", () => {
    const both = TASKS.map((task) =>
      task.audience ? { ...task, audience: "both" as const } : task,
    );
    expect(keys(ROWS, both)).toEqual([...SET]);
  });
});

describe("the whole set", () => {
  test("only with every one of them, the documents and the W-9 too", () => {
    expect(hasWholeSet(HR, BEHIND, ALL)).toBe(true);
    for (const key of SET) {
      expect(hasWholeSet(HR, BEHIND, without(key)), key).toBe(false);
      const optional = [...without(key), give(key, false)];
      expect(hasWholeSet(HR, BEHIND, optional), key).toBe(false);
      const behind = new Map(BEHIND);
      behind.delete(key);
      expect(hasWholeSet(HR, behind, ALL), key).toBe(false);
    }
  });

  test("with W-9s off only the W-9 isn't missing today, and without it the set isn't whole", () => {
    expect(missingToday(HR, BEHIND, without("w9"), OFF)).toEqual([]);
    expect(hasWholeSet(HR, BEHIND, without("w9"))).toBe(false);
    const videos = [give("6A"), give("6B"), give("6C")];
    expect(missingToday(HR, BEHIND, videos, OFF)).toEqual(["pay", "safety"]);
  });
});
