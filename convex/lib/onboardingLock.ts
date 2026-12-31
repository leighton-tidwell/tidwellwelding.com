import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { roleOf } from "./access";
import { dayInput, dayOf } from "./dates";
import { isRequired, type TaskKind, workTypeOf } from "./onboarding";

/**
 * The onboarding lock (docs/onboarding-lock.md): whether it is on (`lockIsOn`),
 * and for whom open tasks close the console then, and from when (`closesFor`).
 * That second one is a plain rule that reads nothing itself: `isLockedNow`
 * (lib/onboardingLockNow.ts) reads for it, and `requireSession` (lib/access.ts)
 * refuses whoever is locked.
 */

/** What a locked person gets from every call that isn't open to them. */
export const LOCKED_MESSAGE = "Finish your required tasks first.";

/** The setting's key in `shopSettings`. */
const KEY = "onboardingLock";

/** Whether open onboarding tasks lock the console. Only when there is exactly
 * one row for it and that says true. The one reading of this setting, and
 * nothing sets it yet. */
export async function lockIsOn(ctx: Pick<QueryCtx, "db">): Promise<boolean> {
  const rows = await ctx.db
    .query("shopSettings")
    .withIndex("by_key", (q) => q.eq("key", KEY))
    .collect();
  return rows.length === 1 && rows[0]?.onboardingLock === true;
}

/** Whether the lock can ever be for this person: never for an owner, a
 * developer or somebody on payroll. Ask it before reading tasks or switches,
 * and read those only when the answer is yes. */
export function lockCanCover(person: Doc<"adminUsers">): boolean {
  const role = roleOf(person);
  if (role === "owner" || role === "developer") return false;
  return workTypeOf(person) !== "employee";
}

/** The answers of `signingIsOn` and `w9IsOn` (lib/signSwitches.ts). */
export type SwitchesNow = { signingOn: boolean; w9On: boolean };

/** For a check that has to know whether somebody is or will be locked, whatever
 * the switches say today: it counts every open required task, also one that
 * waits on a switch. */
export const AS_IF_ON: SwitchesNow = { signingOn: true, w9On: true };

/** What has to be on before a task of each kind counts. */
const NEEDS: Record<TaskKind, readonly (keyof SwitchesNow)[]> = {
  video: [],
  acknowledge: ["signingOn"],
  sign: ["signingOn"],
  taxform: ["signingOn", "w9On"],
};

/** Whether no switch holds this kind back. Asks nothing else: a document that
 * doesn't fit the person's work type, or a video that can't be started yet,
 * counts until somebody fixes or closes it. A kind that isn't in the table
 * waits on nothing. */
const countsWith = (kind: TaskKind, switches: SwitchesNow): boolean =>
  (NEEDS[kind] ?? []).every((name) => switches[name]);

type Assignment = Pick<
  Doc<"onboardingAssignments">,
  "kind" | "state" | "required" | "dueOn"
>;

export type LockFacts = {
  /** All of the person's assignments. Ended and optional ones don't count. */
  assignments: readonly Assignment[];
  /** The kind of each starter task the person was never given, or has only as
   * optional now, also when it has ended. */
  neverGiven: readonly TaskKind[];
  switches: SwitchesNow;
  /** The server's own time, never a caller's. */
  now: number;
};

/** `day` is the last day the console stays open, "YYYY-MM-DD" on the shop's
 * calendar. */
export type Closes =
  { when: "never" } | { when: "now" } | { when: "after"; day: string };

/** The answer while the lock is on. Whether it is on is the caller's to ask. */
export function closesFor(person: Doc<"adminUsers">, facts: LockFacts): Closes {
  if (!lockCanCover(person)) return { when: "never" };

  const { assignments, neverGiven, switches, now } = facts;
  if (neverGiven.some((kind) => countsWith(kind, switches))) {
    return { when: "now" };
  }
  const open = assignments.filter(
    (one) =>
      one.state === "open" && isRequired(one) && countsWith(one.kind, switches),
  );
  if (open.length === 0) return { when: "never" };

  // A due date does nothing before the first tasks are finished.
  if (person.onboardedAt === undefined) return { when: "now" };
  const today = dayOf(now);
  const days: string[] = [];
  for (const { dueOn } of open) {
    // Text that isn't a real day from 2000 to 2100 counts as no date.
    const isDay = dayInput.safeParse(dueOn).success;
    if (dueOn === undefined || !isDay || dueOn < today) return { when: "now" };
    days.push(dueOn);
  }
  const [day] = days.sort();
  return day === undefined ? { when: "now" } : { when: "after", day };
}
