import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError } from "convex/values";
import { components } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MessageKind } from "./lib/onboarding";

export const rateLimiter = new RateLimiter(components.rateLimiter, {
  quoteSubmitPerSession: { kind: "fixed window", rate: 5, period: HOUR },
  quoteSubmitGlobal: { kind: "fixed window", rate: 30, period: HOUR },
  estimateDraftPerSession: { kind: "fixed window", rate: 6, period: HOUR },
  estimateDraftGlobal: { kind: "fixed window", rate: 60, period: HOUR },
  chatMessagePerMinute: { kind: "token bucket", rate: 10, period: MINUTE },
  chatMessagePerSession: { kind: "fixed window", rate: 20, period: HOUR },
  chatMessageGlobal: { kind: "fixed window", rate: 200, period: HOUR },
  chatThreadPerSession: { kind: "fixed window", rate: 6, period: HOUR },
  chatThreadGlobal: { kind: "fixed window", rate: 120, period: HOUR },
  uploadUrlPerSession: { kind: "fixed window", rate: 30, period: HOUR },
  uploadUrlGlobal: { kind: "fixed window", rate: 300, period: HOUR },
  profileSavePerPerson: { kind: "fixed window", rate: 20, period: HOUR },
  onboardingMessagePerKind: { kind: "fixed window", rate: 10, period: HOUR },
  // One person can give 50 videos with three files each at once: 30 and 120.
  fileReadPerPerson: {
    ...{ kind: "token bucket", rate: 60, period: HOUR },
    ...{ capacity: 30, maxReserved: 120 },
  },
  fileReadGlobal: {
    ...{ kind: "token bucket", rate: 120, period: HOUR },
    ...{ capacity: 60, maxReserved: 240 },
  },
});

type LimiterCtx = Parameters<typeof rateLimiter.limit>[0];

function throwSlowDown(): never {
  throw new ConvexError("Slow down. Call Eric instead: (817) 894-6357.");
}

export async function limitQuoteSubmit(ctx: LimiterCtx, sessionId: string) {
  const perSession = await rateLimiter.limit(ctx, "quoteSubmitPerSession", {
    key: sessionId,
  });
  if (!perSession.ok) throwSlowDown();
  const global = await rateLimiter.limit(ctx, "quoteSubmitGlobal");
  if (!global.ok) throwSlowDown();
}

export async function limitEstimateDraft(ctx: LimiterCtx, sessionId: string) {
  const perSession = await rateLimiter.limit(ctx, "estimateDraftPerSession", {
    key: sessionId,
  });
  if (!perSession.ok) throwSlowDown();
  const global = await rateLimiter.limit(ctx, "estimateDraftGlobal");
  if (!global.ok) throwSlowDown();
}

export async function limitUploadUrl(ctx: LimiterCtx, sessionId: string) {
  const perSession = await rateLimiter.limit(ctx, "uploadUrlPerSession", {
    key: sessionId,
  });
  if (!perSession.ok) throwSlowDown();
  const global = await rateLimiter.limit(ctx, "uploadUrlGlobal");
  if (!global.ok) throwSlowDown();
}

export async function limitChatThread(ctx: LimiterCtx, sessionId: string) {
  const perSession = await rateLimiter.limit(ctx, "chatThreadPerSession", {
    key: sessionId,
  });
  if (!perSession.ok) throwSlowDown();
  const global = await rateLimiter.limit(ctx, "chatThreadGlobal");
  if (!global.ok) throwSlowDown();
}

export async function limitChatMessage(ctx: LimiterCtx, sessionId: string) {
  const perMinute = await rateLimiter.limit(ctx, "chatMessagePerMinute", {
    key: sessionId,
  });
  if (!perMinute.ok) throwSlowDown();
  const perSession = await rateLimiter.limit(ctx, "chatMessagePerSession", {
    key: sessionId,
  });
  if (!perSession.ok) throwSlowDown();
  const global = await rateLimiter.limit(ctx, "chatMessageGlobal");
  if (!global.ok) throwSlowDown();
}

/** For staff changing their own name or phone, so each account has its own
 * count and there is no shared one: nobody can use up someone else's saves. */
export async function limitProfileSave(
  ctx: LimiterCtx,
  userId: Id<"adminUsers">,
) {
  const perPerson = await rateLimiter.limit(ctx, "profileSavePerPerson", {
    key: userId,
  });
  if (!perPerson.ok) {
    throw new ConvexError(
      "You've changed your profile many times. Try again in an hour.",
    );
  }
}

/** For each person and kind of message, in all their sessions together. */
export async function limitOnboardingMessage(
  ctx: LimiterCtx,
  userId: Id<"adminUsers">,
  kind: MessageKind,
) {
  const { ok } = await rateLimiter.limit(ctx, "onboardingMessagePerKind", {
    key: `${userId}:${kind}`,
  });
  if (!ok) {
    throw new ConvexError(
      "You've sent this kind of message 10 times in the last hour. Wait a while, then try again. The other kinds still work.",
    );
  }
}

/** Reserves a place for the read of one file, and gives in how many ms it is due.
 * Null when there is none left. A file that one of the two limits refuses uses up
 * nothing in the other. */
export async function limitFileRead(
  ctx: LimiterCtx,
  askedBy: Id<"adminUsers">,
): Promise<number | null> {
  const reserve = true;
  const room = await rateLimiter.check(ctx, "fileReadGlobal", { reserve });
  if (!room.ok) return null;
  const perPerson = await rateLimiter.limit(ctx, "fileReadPerPerson", {
    key: askedBy,
    reserve,
  });
  if (!perPerson.ok) return null;
  const global = await rateLimiter.limit(ctx, "fileReadGlobal", { reserve });
  return Math.ceil(Math.max(perPerson.retryAfter ?? 0, global.retryAfter ?? 0));
}

/** Reject junk session ids before they become rate-limiter keys. */
export function assertSessionId(sessionId: string) {
  if (
    typeof sessionId !== "string" ||
    sessionId.length < 8 ||
    sessionId.length > 64 ||
    !/^[A-Za-z0-9_-]+$/.test(sessionId)
  ) {
    throw new ConvexError("Session invalid. Reload the page and try again.");
  }
}
