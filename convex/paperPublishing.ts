import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import { components, internal } from "./_generated/api";
import { recheckPassword, sha256Hex } from "./auth";
import { requireAccess } from "./lib/access";
import { checkedWording } from "./lib/consent";
import { makePaperTask } from "./lib/onboardingCatalog";
import { NO_PAPER, NO_SAMPLE, WRONG_FILE } from "./lib/paperAnswers";
import { readyDraft } from "./lib/paperDrafts";
import { isWithdrawn } from "./lib/paperJobs";
import {
  action,
  internalMutation,
  type MutationCtx,
  type QueryCtx,
  query,
} from "./lib/server";
import { signPaperWords } from "./lib/signPapers";
import { storedState } from "./lib/storedFile";
import { takeTurnNow } from "./paperTurn";

/** How old a look may be when the paper is published. */
const LOOK_LASTS = 30 * MINUTE;
/** Each try makes the sample again, so one person gets this many. */
const limiter = new RateLimiter(components.rateLimiter, {
  publishPaper: { kind: "fixed window", rate: 20, period: 15 * MINUTE },
});

/** What was looked at: each SHA-256 as `check` in paperLook.ts gave it. */
const args = {
  token: v.string(),
  sha256: v.string(),
  sampleSha256: v.string(),
  wordsSha256: v.string(),
};
type Asked = { [Key in keyof typeof args]: string };

const refusal = v.object({
  result: v.union(
    /** A document is published already, in use or not, and isn't withdrawn. */
    v.literal("already"),
    /** The consent wording is still a draft (lib/consent.ts). */
    v.literal("draftWording"),
    /** Not what was looked at any more. */
    v.literal("changed"),
    /** No look at it by this account in this session in the last 30 minutes. */
    v.literal("lookAgain"),
  ),
});
const answer = v.union(
  refusal,
  v.object({ result: v.literal("wrong") }),
  v.object({ result: v.literal("limited"), retryAt: v.number() }),
  v.object({
    result: v.literal("published"),
    taskId: v.id("onboardingTasks"),
  }),
);

/** Whether there is a document to sign with a file that isn't withdrawn, in any
 * version. One that was archived counts too: it can be brought back. */
async function hasPublished(ctx: QueryCtx): Promise<boolean> {
  const tasks = await ctx.db.query("onboardingTasks").collect();
  for (const { _id, kind } of tasks) {
    if (kind !== "sign") continue;
    const versions = ctx.db
      .query("onboardingVersions")
      .withIndex("by_task", (q) => q.eq("taskId", _id));
    for await (const { file } of versions) {
      if (!(await isWithdrawn(ctx, file))) return true;
    }
  }
  return false;
}

/** The consent wording, or nothing while it is a draft. An answer and not an error,
 * so that the page can say it. */
async function wordingToUse() {
  try {
    return await checkedWording();
  } catch (error) {
    if (error instanceof ConvexError) return;
    throw error;
  }
}

/** Why nothing can be published now, whichever paper it is, or the wording to
 * publish with. */
async function whetherOpen(ctx: QueryCtx) {
  if (await hasPublished(ctx)) return { result: "already" as const };
  const wording = await wordingToUse();
  return wording
    ? { result: "open" as const, wording }
    : { result: "draftWording" as const };
}

/** Whether a paper can be published now, for the page to say it before anybody
 * types a password. `publish` checks it again. */
export const canPublish = query({
  args: { token: v.string() },
  returns: v.object({
    state: v.union(
      v.literal("open"),
      v.literal("already"),
      v.literal("draftWording"),
    ),
  }),
  handler: async (ctx, { token }) => {
    await requireAccess(ctx, token, "onboarding.manage");
    return { state: (await whetherOpen(ctx)).result };
  },
});

/** Everything that publishing asks, apart from the password and the files. */
async function review(ctx: MutationCtx, asked: Asked) {
  const { token, sha256, sampleSha256, wordsSha256 } = asked;
  const access = await requireAccess(ctx, token, "onboarding.manage");
  const refuse = (result: Infer<typeof refusal>["result"]) => ({ result });
  const draft = await readyDraft(ctx, sha256);
  if (!draft) throw new ConvexError(NO_PAPER);
  const now = await whetherOpen(ctx);
  if (now.result !== "open") return now;
  if (draft.wordsSha256 !== wordsSha256) return refuse("changed");

  const looks = await ctx.db
    .query("signLooks")
    .withIndex("by_look", (q) =>
      q
        .eq("sessionId", access.sessionId)
        .eq("sha256", sha256)
        .gte("lookedAt", Date.now() - LOOK_LASTS),
    )
    .collect();
  const own = looks.filter(({ userId }) => userId === access.user._id);
  if (own.length === 0) return refuse("lookAgain");
  const isSame = own.some(
    (look) =>
      look.sampleSha256 === sampleSha256 && look.wordsSha256 === wordsSha256,
  );
  return isSame
    ? { result: "ready" as const, access, draft, wording: now.wording }
    : refuse("changed");
}

/**
 * Publishes a loaded paper as the one document that can be given to sign. Another
 * can follow only once that one is withdrawn. The caller has to be the one who
 * opened the file and its sample, in this session and at most 30 minutes ago. The
 * words come from the loaded paper, never from the browser.
 *
 * What the page can act on is an answer, not an error. For a wrong password that
 * is needed: an error would undo the count of tries.
 */
export const publish = action({
  args: {
    ...args,
    /** Both boxes: the statement and the document, then every page of the
     * sample. */
    statementChecked: v.boolean(),
    sampleChecked: v.boolean(),
    /** The caller's own. */
    password: v.string(),
  },
  returns: answer,
  handler: async (
    ctx,
    { statementChecked, sampleChecked, password, ...asked },
  ): Promise<Infer<typeof answer>> => {
    if (!statementChecked || !sampleChecked) {
      throw new ConvexError("Tick both boxes first.");
    }
    const started = await ctx.runMutation(
      internal.paperPublishing.start,
      asked,
    );
    if (started.result !== "ready") return started;
    // The code that makes the sample may have changed since the look.
    const made = await ctx.runAction(internal.paperSample.make, started.paper);
    if (made === "changed") throw new ConvexError(WRONG_FILE);
    if (made === "noSample") throw new ConvexError(NO_SAMPLE);
    if ((await sha256Hex(made.sample)) !== asked.sampleSha256) {
      return { result: "changed" };
    }
    return await ctx.runMutation(internal.paperPublishing.save, {
      ...asked,
      ...{ password, consent: made.consent },
    });
  },
});

/** Checks everything but the password, counts the try, takes the turn, and says
 * what the sample needs. Only for `publish`. A refusal doesn't count. */
export const start = internalMutation({
  args,
  returns: v.union(
    refusal,
    v.object({
      result: v.literal("ready"),
      paper: v.object({
        storageId: v.id("_storage"),
        sha256: v.string(),
        bytes: v.number(),
        words: signPaperWords,
        wordsSha256: v.string(),
        turn: v.number(),
      }),
    }),
  ),
  handler: async (ctx, asked) => {
    const found = await review(ctx, asked);
    if (found.result !== "ready") return found;
    const { ok } = await limiter.limit(ctx, "publishPaper", {
      key: found.access.user._id,
    });
    if (!ok) {
      throw new ConvexError(
        "You have tried to publish too many times. Try again in 15 minutes.",
      );
    }
    const { storageId, sha256, bytes, words, wordsSha256 } = found.draft;
    const turn = await takeTurnNow(ctx);
    return {
      result: "ready" as const,
      paper: { storageId, sha256, bytes, words, wordsSha256, turn },
    };
  },
});

/** Checks everything again, the password last, and saves the document with all
 * that belongs to it, or nothing. Only for `publish`, which has just read the
 * file and made the same sample again. */
export const save = internalMutation({
  args: {
    ...args,
    password: v.string(),
    /** The consent wording in the sample that was just made. */
    consent: v.object({ version: v.string(), sha256: v.string() }),
  },
  returns: answer,
  handler: async (ctx, { password, consent, ...asked }) => {
    const found = await review(ctx, asked);
    if (found.result !== "ready") return found;
    const { access, draft, wording } = found;
    if (
      consent.version !== wording.version ||
      consent.sha256 !== wording.sha256
    ) {
      return { result: "changed" as const };
    }
    const { storageId, bytes, sha256 } = draft;
    const file = { key: storageId, bytes, sha256 };
    if ((await storedState(ctx, file)) !== "fine") {
      throw new ConvexError(WRONG_FILE);
    }
    const checked = await recheckPassword(ctx, access.user, password);
    if (checked.result === "wrong") return { result: "wrong" as const };
    if (checked.result === "limited") return checked;
    const taskId = await makePaperTask(ctx, access, draft, {
      sampleSha256: asked.sampleSha256,
      consentVersion: consent.version,
      consentSha256: consent.sha256,
    });
    return { result: "published" as const, taskId };
  },
});
