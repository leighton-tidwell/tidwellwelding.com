import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { roleOf, statusOf } from "./access";
import { isRequired, type TaskKind, workTypeOf } from "./onboarding";
import type { Role } from "./permissions";

/**
 * The starter tasks: what everybody who is covered has to be given
 * (docs/onboarding-starter-tasks.md). Which task stands behind a key is in
 * `onboardingStarterTasks`. Only plain rules here: lib/starterNow.ts reads what
 * they are told. Only `starterTasks.setTask`, run by hand, and `isLockedNow`
 * (lib/onboardingLockNow.ts) use them yet. That such a task stays in use is up
 * to `requireNotStarter` (lib/onboardingCatalog.ts).
 */

export const starterKeyValidator = v.union(
  v.literal("w9"),
  v.literal("pay"),
  v.literal("safety"),
  v.literal("6A"),
  v.literal("6B"),
  v.literal("6C"),
);
export type StarterKey = typeof starterKeyValidator.type;

const DOCUMENT = ["acknowledge", "sign"] as const;

/** The kinds of task that may stand behind each key. */
export const STARTER_KINDS: Record<StarterKey, readonly TaskKind[]> = {
  w9: ["taxform"],
  pay: DOCUMENT,
  safety: DOCUMENT,
  "6A": ["video"],
  "6B": ["video"],
  "6C": ["video"],
};

/** Never empty: an empty one would be complete for everybody. */
export type StarterSet = readonly [StarterKey, ...StarterKey[]];

const EVERYBODY = ["w9", "pay", "safety", "6A"] as const;

/** In the order they are given, all of them required. A role that isn't here
 * has none. */
export const STARTER_SETS: Partial<Record<Role, StarterSet>> = {
  employee: EVERYBODY,
  manager: [...EVERYBODY, "6B"],
  hr: [...EVERYBODY, "6B", "6C"],
};

/** Whether somebody has to have the starter tasks: an employee, manager or HR
 * who is a contractor or has no work type. */
export function isCovered(person: Doc<"adminUsers">): boolean {
  const role = roleOf(person);
  return (
    role !== null &&
    STARTER_SETS[role] !== undefined &&
    workTypeOf(person) === "contractor"
  );
}

/** The two switches, each as it is stored (lib/signSwitches.ts). */
export type SwitchesNow = { signingOn: boolean; w9On: boolean };

/** A video always counts, a document while signing is on, and the W-9 while
 * both are on. */
function countsToday(key: StarterKey, { signingOn, w9On }: SwitchesNow) {
  const kinds = STARTER_KINDS[key];
  if (kinds.includes("video")) return true;
  return signingOn && (w9On || !kinds.includes("taxform"));
}

type Task = Pick<Doc<"onboardingTasks">, "kind" | "audience" | "active">;

/** Why this task can't stand behind the key, to go after its title, or `null`.
 * Asked when it is set, and again each time the key is used. */
export function starterMisfit(key: StarterKey, task: Task): string | null {
  const { kind, audience, active } = task;
  if (!STARTER_KINDS[key].includes(kind)) return `is the wrong kind for ${key}`;
  if (kind !== "video" && audience !== "contractor" && audience !== "both") {
    return "isn't for contractors";
  }
  return active ? null : "is no longer in use";
}

export type StarterRow = Pick<Doc<"onboardingStarterTasks">, "key" | "taskId">;
export type Behind = ReadonlyMap<StarterKey, Id<"onboardingTasks">>;

/** The task behind each key. A key is left out when it has no row, or two, or
 * when its task can't stand there. `rows` is all of `onboardingStarterTasks`,
 * and `tasks` the tasks they name, each with `active` as `isInUse`
 * (lib/onboardingCatalog.ts) says. */
export function tasksBehind(
  rows: readonly StarterRow[],
  tasks: readonly (Task & { _id: Id<"onboardingTasks"> })[],
): Behind {
  const behind = new Map<StarterKey, Id<"onboardingTasks">>();
  for (const { key, taskId } of rows) {
    if (rows.filter((row) => row.key === key).length > 1) continue;
    const task = tasks.find(({ _id }) => _id === taskId);
    if (task && starterMisfit(key, task) === null) behind.set(key, taskId);
  }
  return behind;
}

type Given = Pick<Doc<"onboardingAssignments">, "taskId" | "required">;

const setOf = (person: Doc<"adminUsers">): StarterSet | null => {
  const role = roleOf(person);
  return (role && isCovered(person) && STARTER_SETS[role]) || null;
};

/** Whether the task behind the key was given as required, in any version and
 * however it ended. Never when nothing is behind the key. */
function wasGiven(key: StarterKey, behind: Behind, given: readonly Given[]) {
  const taskId = behind.get(key);
  return (
    taskId !== undefined &&
    given.some((one) => one.taskId === taskId && isRequired(one))
  );
}

/** Which starter tasks count with these switches and were never given to this
 * person as required, in the set's order. `given` is all of their assignments,
 * ended ones too. A key with nothing behind it is missing like any other.
 * Nothing is missing for somebody who isn't covered. It doesn't ask whether the
 * account is off. */
export function missingWith(
  person: Doc<"adminUsers">,
  behind: Behind,
  given: readonly Given[],
  switches: SwitchesNow,
): StarterKey[] {
  return (setOf(person) ?? []).filter(
    (key) => countsToday(key, switches) && !wasGiven(key, behind, given),
  );
}

/** `missingWith` for today. Nothing is missing for an account that is off. */
export function missingToday(
  person: Doc<"adminUsers">,
  behind: Behind,
  given: readonly Given[],
  now: SwitchesNow,
): StarterKey[] {
  if (statusOf(person) === "deactivated") return [];
  return missingWith(person, behind, given, now);
}

/** Whether this person was given their whole set as required, also what doesn't
 * count today. Never for somebody who isn't covered. */
export function hasWholeSet(
  person: Doc<"adminUsers">,
  behind: Behind,
  given: readonly Given[],
): boolean {
  const set = setOf(person);
  return set?.every((key) => wasGiven(key, behind, given)) ?? false;
}
