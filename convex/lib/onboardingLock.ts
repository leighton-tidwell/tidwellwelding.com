import type { QueryCtx } from "../_generated/server";

/** The setting's key in `shopSettings`. */
const KEY = "onboardingLock";

/** Whether open onboarding tasks lock the console. Only when there is exactly
 * one row for it and that says true. The one reading of this setting: nothing
 * locks yet, and nothing sets it. */
export async function lockIsOn(ctx: Pick<QueryCtx, "db">): Promise<boolean> {
  const rows = await ctx.db
    .query("shopSettings")
    .withIndex("by_key", (q) => q.eq("key", KEY))
    .collect();
  return rows.length === 1 && rows[0]?.onboardingLock === true;
}
