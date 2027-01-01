import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { constantTimeEquals, randomHex, recheckPassword } from "./auth";
import { liveSession, requireSessionEvenLocked, roleOf } from "./lib/access";
import { checkedWording } from "./lib/consent";
import { documentFits, finishAssignment, workTypeOf } from "./lib/onboarding";
import { mutation, type QueryCtx } from "./lib/server";
import { requireTypedName, saveConsent, signerEvidence } from "./lib/signing";
import { w9CanBeSigned } from "./lib/signSwitches";
import {
  attemptStatusValidator,
  formRevisionValidator,
  sealedFileValidator,
  subjectValidator,
} from "./lib/taxFormFields";

/**
 * The records of signing a W-9: each try, and one row once it is signed. Our own
 * web server calls these for a signed-in person: `start` when the form is
 * checked, `begin` before it makes the signed file, `finish` once that is stored.
 * Everything a person could get wrong is returned, not thrown: throwing undoes
 * what the call wrote, also its counts.
 *
 * The answers, the number and anything about the readable form never come here.
 */

type Ctx = Pick<QueryCtx, "db">;
type Attempt = Doc<"taxFormAttempts">;
type Subject = Infer<typeof subjectValidator>;

/** From the check to signing. */
const READY_LASTS_MS = 30 * MINUTE;
/** From `begin` to `finish`. */
const PENDING_LASTS_MS = 5 * MINUTE;
const DAY_MS = 24 * 60 * MINUTE;
const SIGNED_PER_DAY = 3;
const SHORTEST_SERVER_KEY = 32;
/** As `tax/seal.mts` makes them, with main keys from 1 to the highest. */
const WRAPPED_KEY_LENGTH = 64;
const HIGHEST_KEY_NUMBER = 65_535;

const limiter = new RateLimiter(components.rateLimiter, {
  taxFormCheck: { kind: "fixed window", rate: 20, period: 15 * MINUTE },
});

/** Nobody is signed in: the one answer for every way that can be so. */
const NO_SIGN_IN = "noSignIn";

const refusalValidator = v.union(
  v.literal(NO_SIGN_IN),
  /** Switched off, the wording is a draft, or the account has no role. */
  v.literal("off"),
  v.literal("notOpen"),
  v.literal("limited"),
  /** Something changed since the check, so it has to be checked again. */
  v.literal("reviewAgain"),
  v.literal("consentChanged"),
  v.literal("name"),
  v.literal("wrongPassword"),
  v.literal("pending"),
  v.literal("committed"),
);
type Refusal = Infer<typeof refusalValidator>;
const refusedValidator = v.object({ code: refusalValidator });

const fromServer = { serverKey: v.string(), token: v.string() };

/** What the web server's proof of the check holds, that is ours to compare. */
const proofValidator = v.object({
  attemptId: v.id("taxFormAttempts"),
  userId: v.id("adminUsers"),
  sessionId: v.id("adminSessions"),
  subject: subjectValidator,
  /** 0 before the first. */
  previousVersion: v.number(),
  consentVersion: v.string(),
  formRevision: formRevisionValidator,
});
type Proof = Infer<typeof proofValidator>;

/** Every function here calls this first: anybody can reach them. */
function requireServerKey(given: string): void {
  const key = process.env.W9_SERVER_KEY ?? "";
  const same = constantTimeEquals(given, key);
  if (key.length < SHORTEST_SERVER_KEY || !same) {
    throw new ConvexError("You do not have access to that.");
  }
}

/** What an attempt counts as now, whether or not its row says so yet. */
function statusNow({ status, startedAt, begun }: Attempt): Attempt["status"] {
  if (status !== "ready" && status !== "pending") return status;
  const until = begun
    ? begun.at + PENDING_LASTS_MS
    : startedAt + READY_LASTS_MS;
  return Date.now() < until ? status : "expired";
}

const latestAttempt = (ctx: Ctx, userId: Id<"adminUsers">) =>
  ctx.db
    .query("taxFormAttempts")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .order("desc")
    .first();

/** Newest first. */
const signedForms = (ctx: Ctx, userId: Id<"adminUsers">) =>
  ctx.db
    .query("taxForms")
    .withIndex("by_user_version", (q) => q.eq("userId", userId))
    .order("desc");

type ToSign = {
  subject: Subject;
  /** The open task, if it is for one. */
  assignment?: Doc<"onboardingAssignments">;
  previous: Doc<"taxForms"> | null;
  consent: Awaited<ReturnType<typeof checkedWording>>;
};

/** The one W-9 this person can sign now, or why there is none. */
async function toSign(
  ctx: Ctx,
  user: Doc<"adminUsers">,
): Promise<ToSign | { code: Refusal }> {
  // It throws only while the wording is a draft, and then nobody can sign.
  const consent = await checkedWording().catch(() => null);
  if (!roleOf(user) || !consent || !(await w9CanBeSigned(ctx))) {
    return { code: "off" };
  }
  const tasks = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_state", (q) => q.eq("userId", user._id))
    .filter((q) => q.eq(q.field("kind"), "taxform"))
    .collect();
  const open = tasks.filter(({ state }) => state === "open");
  const recent = await signedForms(ctx, user._id).take(SIGNED_PER_DAY);
  const previous = recent[0] ?? null;
  const signed = previous && tasks.find(({ state }) => state === "done");
  const task = open[0] ?? signed;
  if (!task || open.length > 1) return { code: "notOpen" };
  const fit = await documentFits(ctx, task.versionId, workTypeOf(user));
  if (!fit.fits) return { code: "notOpen" };
  const oldest = recent[SIGNED_PER_DAY - 1];
  if (oldest && oldest.signedAt > Date.now() - DAY_MS) {
    return { code: "limited" };
  }
  const [assignment] = open;
  const subject = assignment?._id ?? "update";
  return { subject, assignment, previous, consent };
}

/** The same, if it is still what was checked. */
async function stillToSign(
  ctx: Ctx,
  user: Doc<"adminUsers">,
  proof: Proof,
): Promise<ToSign | { code: Refusal }> {
  const found = await toSign(ctx, user);
  if ("code" in found) return found;
  if (
    found.subject !== proof.subject ||
    (found.previous?.version ?? 0) !== proof.previousVersion
  ) {
    return { code: "reviewAgain" };
  }
  if (found.consent.version !== proof.consentVersion) {
    return { code: "consentChanged" };
  }
  return found;
}

/** The attempt a proof is about, or null if any of it is another one's. */
async function attemptOf(ctx: Ctx, proof: Proof): Promise<Attempt | null> {
  const attempt = await ctx.db.get(proof.attemptId);
  return attempt?.userId === proof.userId &&
    attempt.sessionId === proof.sessionId &&
    attempt.subject === proof.subject
    ? attempt
    : null;
}

function nameFits(typed: string): boolean {
  try {
    // First, because it is what refuses a name that is too long.
    requireTypedName(typed);
  } catch (error) {
    if (error instanceof ConvexError) return false;
    throw error;
  }
  return !/\s{2}/.test(typed);
}

/** What the page shows. It writes nothing, and is a mutation because our own
 * server asks: a query could still answer for a sign-in that has just ended. */
export const state = mutation({
  args: fromServer,
  returns: v.union(
    refusedValidator,
    v.object({
      canSign: v.boolean(),
      consent: v.union(
        v.object({ version: v.string(), text: v.string() }),
        v.null(),
      ),
      signed: v.union(
        v.object({
          recordId: v.string(),
          version: v.number(),
          signedAt: v.number(),
        }),
        v.null(),
      ),
      attempt: v.union(
        v.object({
          attemptId: v.id("taxFormAttempts"),
          status: attemptStatusValidator,
        }),
        v.null(),
      ),
    }),
  ),
  handler: async (ctx, { serverKey, token }) => {
    requireServerKey(serverKey);
    const live = await liveSession(ctx, token);
    if (!live) return { code: NO_SIGN_IN } as const;
    const found = await toSign(ctx, live.user);
    const consent = "code" in found ? null : found.consent;
    const signed = await signedForms(ctx, live.user._id).first();
    const attempt = await latestAttempt(ctx, live.user._id);
    return {
      canSign: consent !== null,
      consent: consent && { version: consent.version, text: consent.wording },
      signed: signed && {
        recordId: signed.recordId,
        version: signed.version,
        signedAt: signed.signedAt,
      },
      attempt: attempt && {
        attemptId: attempt._id,
        status: statusNow(attempt),
      },
    };
  },
});

/** Counts a check of the form and starts an attempt, in place of one that was
 * not begun. The answer is what the web server's proof has to hold. */
export const start = mutation({
  args: fromServer,
  returns: v.union(
    refusedValidator,
    v.object({ proof: proofValidator, expiresAt: v.number() }),
  ),
  handler: async (ctx, { serverKey, token }) => {
    requireServerKey(serverKey);
    const live = await liveSession(ctx, token);
    if (!live) return { code: NO_SIGN_IN } as const;
    const { user, session } = live;
    const counted = await limiter.limit(ctx, "taxFormCheck", { key: user._id });
    if (!counted.ok) return { code: "limited" } as const;

    const earlier = await latestAttempt(ctx, user._id);
    if (earlier && statusNow(earlier) === "pending") {
      return { code: "pending" } as const;
    }
    const found = await toSign(ctx, user);
    if ("code" in found) return found;
    if (earlier?.status === "ready" || earlier?.status === "pending") {
      await ctx.db.patch(earlier._id, { status: "expired" });
    }
    const { subject, previous, consent } = found;
    const startedAt = Date.now();
    const whose = { userId: user._id, sessionId: session._id, subject };
    const attemptId = await ctx.db.insert("taxFormAttempts", {
      ...whose,
      startedAt,
      status: "ready",
    });
    const proof: Proof = {
      attemptId,
      ...whose,
      previousVersion: previous?.version ?? 0,
      consentVersion: consent.version,
      formRevision: "2024-03",
    };
    return { proof, expiresAt: startedAt + READY_LASTS_MS };
  },
});

/** Checks everything, the password last, and reserves the attempt. After a
 * wrong password or name the same attempt can be sent again. */
export const begin = mutation({
  args: {
    ...fromServer,
    proof: proofValidator,
    /** Of the wording the person was shown. */
    consentVersion: v.string(),
    typedName: v.string(),
    password: v.string(),
  },
  returns: v.union(
    refusedValidator,
    v.object({
      recordId: v.string(),
      version: v.number(),
      /** The time to put on the form. */
      signedAt: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const { token, proof, consentVersion, typedName, password } = args;
    requireServerKey(args.serverKey);
    const live = await liveSession(ctx, token);
    if (!live) return { code: NO_SIGN_IN } as const;
    const { user, session } = live;
    const attempt = await attemptOf(ctx, proof);
    if (attempt?.sessionId !== session._id) {
      return { code: "reviewAgain" } as const;
    }
    const status = statusNow(attempt);
    if (status === "pending" || status === "committed") return { code: status };
    if (status !== "ready") return { code: "reviewAgain" } as const;

    const found = await stillToSign(ctx, user, proof);
    if ("code" in found) return found;
    if (found.consent.version !== consentVersion) {
      return { code: "consentChanged" } as const;
    }
    if (!nameFits(typedName)) return { code: "name" } as const;
    const { result } = await recheckPassword(ctx, user, password);
    if (result === "limited") return { code: "limited" } as const;
    if (result === "wrong") return { code: "wrongPassword" } as const;

    const at = Date.now();
    const recordId = randomHex(16);
    const version = proof.previousVersion + 1;
    const begun = { at, recordId, version };
    await ctx.db.patch(attempt._id, { status: "pending", begun });
    return { recordId, version, signedAt: at };
  },
});

/** Refuses a file that `begin` didn't ask for, and gives its main key's number. */
function keyNumberOf(
  recordId: string,
  { name, sha256, wrappedKey }: Infer<typeof sealedFileValidator>,
): number {
  if (
    !name.startsWith(`w9/${recordId}/`) ||
    !/^[\w/.-]{1,100}$/.test(name) ||
    !/^[0-9a-f]{64}$/.test(sha256) ||
    wrappedKey.byteLength !== WRAPPED_KEY_LENGTH
  ) {
    throw new Error("That isn't an encrypted file of this record");
  }
  const number = new DataView(wrappedKey).getUint32(0);
  if (number < 1 || number > HIGHEST_KEY_NUMBER) {
    throw new Error("That isn't the number of a main key");
  }
  return number;
}

/**
 * Checks everything but the password again, then saves the signed form and
 * finishes the task, all or nothing. A refusal ends the attempt, so the person
 * can start again. "unknown" changes nothing: it is not this attempt.
 */
export const finish = mutation({
  args: {
    ...fromServer,
    proof: proofValidator,
    recordId: v.string(),
    version: v.number(),
    typedName: v.string(),
    file: sealedFileValidator,
  },
  returns: v.object({
    status: v.union(attemptStatusValidator, v.literal("unknown")),
    /** Why it was refused just now. */
    code: v.optional(refusalValidator),
  }),
  handler: async (ctx, args) => {
    requireServerKey(args.serverKey);
    const { token, proof, recordId, version, typedName, file } = args;
    const live = await liveSession(ctx, token);
    const attempt = await attemptOf(ctx, proof);
    const begun = attempt?.begun;
    if (
      !begun ||
      begun.recordId !== recordId ||
      begun.version !== version ||
      proof.previousVersion !== version - 1 ||
      (live && live.session._id !== attempt.sessionId)
    ) {
      return { status: "unknown" } as const;
    }
    // Before the sign-in: an answer that got lost can be asked for again.
    const status = statusNow(attempt);
    if (status !== "pending") {
      if (status !== attempt.status) {
        await ctx.db.patch(attempt._id, { status });
      }
      return { status };
    }
    const refuse = async (code: Refusal) => {
      await ctx.db.patch(attempt._id, { status: "failed" });
      return { status: "failed", code } as const;
    };
    if (!live) return await refuse(NO_SIGN_IN);
    const { user, session } = live;
    const found = await stillToSign(ctx, user, proof);
    if ("code" in found) return await refuse(found.code);
    // Before the evidence, which compares the name.
    if (!nameFits(typedName)) return await refuse("name");
    const keyNumber = keyNumberOf(recordId, file);

    const { subject, assignment, previous, consent } = found;
    // An update has no task: a new name counts from the last signed one.
    const since = assignment?.assignedAt ?? previous?.signedAt ?? 0;
    const evidence = await signerEvidence(
      ctx,
      user,
      session,
      { userId: user._id, assignedAt: since },
      typedName,
    );
    await saveConsent(ctx, consent.version, consent.wording);
    await ctx.db.insert("taxForms", {
      recordId,
      userId: user._id,
      subject,
      version,
      formRevision: proof.formRevision,
      file,
      keyNumber,
      consentVersion: consent.version,
      signedAt: begun.at,
      ...evidence,
    });
    await ctx.db.patch(attempt._id, { status: "committed" });
    if (assignment) {
      const access = await requireSessionEvenLocked(ctx, token);
      await finishAssignment(ctx, access, assignment, "taxform");
    }
    return { status: "committed" } as const;
  },
});

/** How the signed-in person's own attempt stands, also from another sign-in.
 * Anything else is "unknown". A mutation for the same reason as `state`. */
export const status = mutation({
  args: { ...fromServer, attemptId: v.string() },
  returns: v.union(
    refusedValidator,
    v.object({ status: v.union(attemptStatusValidator, v.literal("unknown")) }),
  ),
  handler: async (ctx, { serverKey, token, attemptId }) => {
    requireServerKey(serverKey);
    const live = await liveSession(ctx, token);
    if (!live) return { code: NO_SIGN_IN } as const;
    const id = ctx.db.normalizeId("taxFormAttempts", attemptId);
    const attempt = id && (await ctx.db.get(id));
    if (attempt?.userId !== live.user._id) {
      return { status: "unknown" } as const;
    }
    return { status: statusNow(attempt) };
  },
});

/** Ends a begun attempt whose time is up, so that its file can go. Ask this
 * before deleting it: only after "failed" or "expired" may it be deleted. */
export const expire = mutation({
  args: { serverKey: v.string(), recordId: v.string() },
  returns: v.object({
    status: v.union(attemptStatusValidator, v.literal("unknown")),
  }),
  handler: async (ctx, { serverKey, recordId }) => {
    requireServerKey(serverKey);
    const attempt = await ctx.db
      .query("taxFormAttempts")
      .withIndex("by_record", (q) => q.eq("begun.recordId", recordId))
      .unique();
    if (!attempt) return { status: "unknown" } as const;
    const status = statusNow(attempt);
    if (status !== attempt.status) await ctx.db.patch(attempt._id, { status });
    return { status };
  },
});
