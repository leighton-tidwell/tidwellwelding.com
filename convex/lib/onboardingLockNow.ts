import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { statusOf } from "./access";
import { closesFor, lockCanCover, lockIsOn } from "./onboardingLock";
import { behindOf, switchesNow } from "./starterNow";
import { missingToday, STARTER_KINDS } from "./starterTasks";

/** Whether open tasks lock the console for this person at this moment
 * (docs/onboarding-lock.md). With the setting off it reads nothing else. The
 * time is the server's own, so no caller passes one. `person` is the account as
 * it is stored now: a mutation that changed it reads it again before it asks.
 * Never for an account that is off. */
export async function isLockedNow(
  ctx: Pick<QueryCtx, "db">,
  person: Doc<"adminUsers">,
): Promise<boolean> {
  if (!(await lockIsOn(ctx))) return false;
  if (!lockCanCover(person) || statusOf(person) === "deactivated") return false;

  const [switches, rows, assignments] = await Promise.all([
    switchesNow(ctx),
    ctx.db.query("onboardingStarterTasks").collect(),
    ctx.db
      .query("onboardingAssignments")
      .withIndex("by_user_state", (q) => q.eq("userId", person._id))
      .collect(),
  ]);
  const behind = await behindOf(ctx, rows);
  // A key can be missing with no task behind it, so its kinds come from the key.
  // Those of one key all wait on the same switches.
  const neverGiven = missingToday(
    person,
    behind,
    assignments,
    switches,
  ).flatMap((key) => STARTER_KINDS[key]);
  const facts = { assignments, neverGiven, switches, now: Date.now() };
  return closesFor(person, facts).when === "now";
}
