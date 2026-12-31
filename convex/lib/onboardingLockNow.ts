import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { statusOf } from "./access";
import {
  AS_IF_ON,
  type Closes,
  closesFor,
  lockCanCover,
  lockIsOn,
  type SwitchesNow,
} from "./onboardingLock";
import { behindOf, switchesNow } from "./starterNow";
import { missingWith, STARTER_KINDS } from "./starterTasks";

type Ctx = Pick<QueryCtx, "db">;

/** Whether open tasks lock the console for this person at this moment
 * (docs/onboarding-lock.md). With the setting off it reads nothing else. The
 * time is the server's own, so no caller passes one. `person` is the account as
 * it is stored now: a mutation that changed it reads it again before it asks.
 * Never for an account that is off. */
export async function isLockedNow(
  ctx: Ctx,
  person: Doc<"adminUsers">,
): Promise<boolean> {
  if (!(await lockIsOn(ctx))) return false;
  if (!lockCanCover(person) || statusOf(person) === "deactivated") return false;
  return (await closes(ctx, person, switchesNow(ctx))).when === "now";
}

/** The same for now or any later time, whatever the switches say today and also
 * for an account that is off: whether this person has a required task to do. */
export async function isLockedNowOrLater(
  ctx: Ctx,
  person: Doc<"adminUsers">,
): Promise<boolean> {
  if (!(await lockIsOn(ctx)) || !lockCanCover(person)) return false;
  return (await closes(ctx, person, AS_IF_ON)).when !== "never";
}

/** Reads what `closesFor` has to be told. It doesn't ask whether the lock is on
 * or the account off. */
async function closes(
  ctx: Ctx,
  person: Doc<"adminUsers">,
  counted: SwitchesNow | Promise<SwitchesNow>,
): Promise<Closes> {
  const [switches, rows, assignments] = await Promise.all([
    counted,
    ctx.db.query("onboardingStarterTasks").collect(),
    ctx.db
      .query("onboardingAssignments")
      .withIndex("by_user_state", (q) => q.eq("userId", person._id))
      .collect(),
  ]);
  const behind = await behindOf(ctx, rows);
  // A key can be missing with no task behind it, so its kinds come from the key.
  // Those of one key all wait on the same switches.
  const neverGiven = missingWith(person, behind, assignments, switches).flatMap(
    (key) => STARTER_KINDS[key],
  );
  const facts = { assignments, neverGiven, switches, now: Date.now() };
  return closesFor(person, facts);
}
