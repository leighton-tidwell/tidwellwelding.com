import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "./_generated/server";
import { writeAudit } from "./lib/audit";

/**
 * The one-time update that gives every account without a work type the type
 * "contractor", except owners and developers, as an admin of the shop decided
 * on 25 December 2026. It is run by hand from
 * .github/workflows/fill-work-types.yml, whose log is public, so nothing here
 * may answer, throw or log a name, address or id: only numbers and fixed text.
 */

const REASON =
  "One-time update: this account had no work type, so it was set to contractor.";

/** Every account, sorted by what the update does with it. An open invite is an
 * account too. Owners and developers without a type are left for someone to set
 * on purpose. */
async function sortAccounts(ctx: QueryCtx) {
  const toFill: Doc<"adminUsers">[] = [];
  let alreadySet = 0;
  let ownersAndDevelopersLeftAlone = 0;
  for (const user of await ctx.db.query("adminUsers").collect()) {
    if (user.workType) alreadySet++;
    else if (user.role === "owner" || user.role === "developer")
      ownersAndDevelopersLeftAlone++;
    else toFill.push(user);
  }
  return { toFill, alreadySet, ownersAndDevelopersLeftAlone };
}

/** What `fill` would do now. Only reads. */
export const count = internalQuery({
  args: {},
  returns: v.object({
    toFill: v.number(),
    alreadySet: v.number(),
    ownersAndDevelopersLeftAlone: v.number(),
  }),
  handler: async (ctx) => {
    const { toFill, ...rest } = await sortAccounts(ctx);
    return { toFill: toFill.length, ...rest };
  },
});

/** Fills them in, but only if there are exactly `expected`, the number `count`
 * gave. Safe to repeat: a type that is set is never changed. */
export const fill = internalMutation({
  args: { expected: v.number() },
  returns: v.object({ filled: v.number() }),
  handler: async (ctx, { expected }) => {
    const { toFill } = await sortAccounts(ctx);
    if (toFill.length !== expected) {
      throw new ConvexError(
        `Nothing was changed: the number to fill is ${toFill.length}, not ${expected}. Run count again.`,
      );
    }
    for (const user of toFill) {
      await ctx.db.patch(user._id, { workType: "contractor" });
      await writeAudit(ctx, {
        action: "user.workType",
        targetId: user._id,
        before: null,
        after: "contractor",
        reason: REASON,
      });
    }
    return { filled: toFill.length };
  },
});
