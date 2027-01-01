import { v } from "convex/values";
import { isAdminOwnerId, mayRunSigning, roleOf, statusOf } from "./lib/access";
import { internalQuery } from "./lib/server";

/**
 * Whether an account is ready to be the one in `ADMIN_SIGNING_DEVELOPER_ID`, one
 * yes or no per point. For the command line, before the setting is changed and
 * after. Any text can be sent as the id, and the answer never says whose it is.
 */
export const check = internalQuery({
  args: { id: v.string() },
  returns: v.object({
    exists: v.boolean(),
    active: v.boolean(),
    developer: v.boolean(),
    hasPassword: v.boolean(),
    /** No permission is denied to it now. One that has expired is no deny. */
    noDenies: v.boolean(),
    /** No link to set a password that could still be used. */
    noOpenSetupLink: v.boolean(),
    notAdminOwner: v.boolean(),
    /** For a second account: only after the setting is changed, and while the
     * owner's account may too. */
    mayRunSigning: v.boolean(),
  }),
  handler: async (ctx, { id }) => {
    const userId = ctx.db.normalizeId("adminUsers", id);
    const user = userId && (await ctx.db.get(userId));
    // An id that only looks like the account's own would not work in the setting.
    if (!user || user._id !== id) {
      return {
        exists: false,
        active: false,
        developer: false,
        hasPassword: false,
        noDenies: false,
        noOpenSetupLink: false,
        notAdminOwner: false,
        mayRunSigning: false,
      };
    }
    const now = Date.now();
    const overrides = await ctx.db
      .query("permissionOverrides")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    const links = await ctx.db
      .query("setupTokens")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    return {
      exists: true,
      active: statusOf(user) === "active",
      developer: roleOf(user) === "developer",
      hasPassword: !!(
        user.passwordHash &&
        user.passwordSalt &&
        user.passwordSetAt
      ),
      noDenies: !overrides.some(
        ({ effect, expiresAt }) =>
          effect === "deny" && (expiresAt === undefined || expiresAt > now),
      ),
      noOpenSetupLink: !links.some(
        ({ usedAt, expiresAt }) => usedAt === undefined && expiresAt > now,
      ),
      notAdminOwner: !isAdminOwnerId(user._id),
      mayRunSigning: await mayRunSigning(ctx, user),
    };
  },
});
