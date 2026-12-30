import { v } from "convex/values";
import { findSession, recheckPassword } from "./auth";
import { requireSessionEvenLocked } from "./lib/access";
import { currentWording } from "./lib/consent";
import { ownOpenAssignment } from "./lib/onboarding";
import { internalMutation, mutation, query } from "./lib/server";
import { requireOpened, saveSignature, signingIsOn } from "./lib/signing";
import { queueCopy } from "./signedCopies";

/**
 * The caller gives their own password again, which signing asks for. With an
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

/**
 * Whether signing is on, so that the screen can say so before somebody starts. Only
 * for the caller's own open task to sign, also when they are locked. It says neither
 * who switched it nor when, and `saveSignature` checks the switch itself.
 */
export const isOn = query({
  args: { token: v.string(), assignmentId: v.id("onboardingAssignments") },
  returns: v.boolean(),
  handler: async (ctx, { token, assignmentId }) => {
    await ownOpenAssignment(ctx, token, assignmentId, "sign");
    return await signingIsOn(ctx);
  },
});

/**
 * Saves one signature and finishes its task, or gives back the caller's own
 * earlier record of it. `saveSignature` checks everything again here, whatever was
 * checked before the call, takes the consent wording from lib/consent.ts, and works
 * out the page's texts from our own rows and the typed name.
 *
 * Only `papers.sign` calls it, which keeps the count of tries, reads the stored
 * file and checks the page's texts first. A new signature gets the job that makes
 * its lasting copy (convex/signedCopies.ts) in this same mutation.
 */
export const recordSignature = internalMutation({
  args: {
    token: v.string(),
    assignmentId: v.id("onboardingAssignments"),
    typedName: v.string(),
    shownSha256: v.string(),
    act: v.string(),
    statementSha256: v.string(),
    consentVersion: v.string(),
    consentSha256: v.string(),
    // From our own server code, never from a browser.
    storedSha256: v.string(),
    textsSha256: v.string(),
  },
  returns: v.object({
    recordId: v.id("signRecords"),
    signedAt: v.number(),
    created: v.boolean(),
  }),
  handler: async (ctx, { storedSha256, textsSha256, ...browser }) => {
    const server = { storedSha256, textsSha256 };
    const saved = await saveSignature(ctx, browser, server);
    if (saved.created) await queueCopy(ctx, saved.recordId, saved.signedAt);
    return saved;
  },
});
