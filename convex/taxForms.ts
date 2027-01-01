import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { constantTimeEquals } from "./auth";
import { liveSession, roleOf } from "./lib/access";
import { checkedWording } from "./lib/consent";
import { documentFits, workTypeOf } from "./lib/onboarding";
import { mutation, type QueryCtx } from "./lib/server";
import { w9CanBeSigned } from "./lib/signSwitches";
import {
  attemptStatusValidator,
  formRevisionValidator,
  subjectValidator,
} from "./lib/taxFormFields";

/**
 * The records of signing a W-9: each try, and one row once it is signed. Our own
 * web server calls these for a signed-in person: `start` when the form is
 * checked. Nothing here signs one yet. Everything a person could get wrong is
 * returned, not thrown: throwing undoes what the call wrote, also its counts.
 *
 * The answers, the number and anything about the readable form never come here.
 */

type Ctx = Pick<QueryCtx, "db">;
type Attempt = Doc<"taxFormAttempts">;
type Subject = Infer<typeof subjectValidator>;

/** From the check to signing. */
const READY_LASTS_MS = 30 * MINUTE;
/** From when signing begins to when it is saved. */
const PENDING_LASTS_MS = 5 * MINUTE;
const DAY_MS = 24 * 60 * MINUTE;
const SIGNED_PER_DAY = 3;
const SHORTEST_SERVER_KEY = 32;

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
  v.literal("pending"),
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
  return { subject, previous, consent };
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
