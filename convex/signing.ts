import { v } from "convex/values";
import { findSession, recheckPassword } from "./auth";
import { requireSessionEvenLocked } from "./lib/access";
import { currentWording } from "./lib/consent";
import { mutation, query } from "./lib/server";
import { requireOpened } from "./lib/signing";

/**
 * The caller gives their own password again, which signing will ask for. With an
 * assignment, it is remembered for that document, as last opened in this session.
 * `passwordCheckedAt` (lib/signing.ts) says how long it counts. Without one, it
 * counts for no document. It lets nobody sign by itself.
 *
 * It has to keep working for a locked person, who may have to sign to get out.
 * As in auth.login, a failure is returned: throwing would undo the count.
 * A session that isn't live, or an assignment that is refused, throws instead,
 * before anything is counted.
 */
export const confirmPassword = mutation({
  args: {
    token: v.string(),
    password: v.string(),
    assignmentId: v.optional(v.id("onboardingAssignments")),
  },
  returns: v.object({ ok: v.boolean(), error: v.optional(v.string()) }),
  handler: async (ctx, { token, password, assignmentId }) => {
    const { user } = await requireSessionEvenLocked(ctx, token);
    const session = await findSession(ctx, token);
    if (!session) throw new Error("The session was there a moment ago");
    const release =
      assignmentId === undefined
        ? undefined
        : await requireOpened(ctx, token, assignmentId);

    const { result } = await recheckPassword(ctx, user, password);
    if (result === "limited") {
      return { ok: false, error: "Too many password tries. Try again later." };
    }
    if (result === "wrong") {
      return { ok: false, error: "That password is incorrect." };
    }
    await ctx.db.insert("signChecks", {
      userId: user._id,
      sessionId: session._id,
      checkedAt: Date.now(),
      assignmentId: release?.assignmentId,
      releaseId: release?._id,
    });
    return { ok: true };
  },
});

/**
 * The wording to agree to before signing, for anybody signed in. It has to keep
 * working for a locked person too, and works while signing is off. It gives a
 * draft as well, and doesn't say so: `checkedWording` (lib/consent.ts) refuses one.
 */
export const currentConsent = query({
  args: { token: v.string() },
  returns: v.object({
    version: v.string(),
    wording: v.string(),
    sha256: v.string(),
  }),
  handler: async (ctx, { token }) => {
    await requireSessionEvenLocked(ctx, token);
    return await currentWording();
  },
});
