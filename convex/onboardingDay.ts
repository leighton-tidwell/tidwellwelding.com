import { v } from "convex/values";
import { dayOf } from "./lib/dates";
import { internalMutation } from "./lib/server";

export const ONBOARDING_DAY_KEY = "onboardingDay";

/** Store which day it is in Texas, in one `shopSettings` row. Runs every hour
 * (crons.ts), since midnight there falls on another UTC hour in summer than in
 * winter. It writes only when the day is a new one. */
export const saveToday = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    const onboardingDay = dayOf(now);
    const row = await ctx.db
      .query("shopSettings")
      .withIndex("by_key", (q) => q.eq("key", ONBOARDING_DAY_KEY))
      .unique();
    if (row?.onboardingDay === onboardingDay) return null;
    const value = { onboardingDay, updatedAt: now };
    if (row) await ctx.db.patch(row._id, value);
    else {
      await ctx.db.insert("shopSettings", {
        key: ONBOARDING_DAY_KEY,
        ...value,
      });
    }
    return null;
  },
});
