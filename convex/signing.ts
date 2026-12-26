import { v } from "convex/values";
import { mutation } from "./_generated/server";
import { countPasswordRecheck, findSession, isCurrentPassword } from "./auth";
import { requireSessionEvenLocked } from "./lib/access";

/**
 * The caller gives their own password again, which signing will ask for. It is
 * remembered for this session only, and lets nobody sign by itself.
 * `passwordCheckedAt` (lib/signing.ts) says how long it counts.
 *
 * It has to keep working for a locked person, who may have to sign to get out.
 * As in auth.login, a failure is returned: throwing would undo the count.
 */
export const confirmPassword = mutation({
  args: { token: v.string(), password: v.string() },
  returns: v.object({ ok: v.boolean(), error: v.optional(v.string()) }),
  handler: async (ctx, { token, password }) => {
    const { user } = await requireSessionEvenLocked(ctx, token);
    const session = await findSession(ctx, token);
    if (!session) throw new Error("The session was there a moment ago");

    const limit = await countPasswordRecheck(ctx, user._id);
    if (!limit.ok) {
      return { ok: false, error: "Too many password tries. Try again later." };
    }
    if (!(await isCurrentPassword(user, password))) {
      return { ok: false, error: "That password is incorrect." };
    }
    await ctx.db.insert("signChecks", {
      userId: user._id,
      sessionId: session._id,
      checkedAt: Date.now(),
    });
    return { ok: true };
  },
});
