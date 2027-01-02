import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import { components, internal } from "./_generated/api";
import { sha256Hex } from "./auth";
import { mayRunSigning, requireAccess } from "./lib/access";
import { NO_PAPER, NO_SAMPLE, WRONG_FILE } from "./lib/paperAnswers";
import { type ReadyDraft, readyDraft, readyDrafts } from "./lib/paperDrafts";
import { isPublished } from "./lib/paperJobs";
import {
  action,
  internalMutation,
  type MutationCtx,
  query,
} from "./lib/server";
import { signPaperWords } from "./lib/signPapers";
import { takeTurnNow } from "./paperTurn";

/** How often one person can look at a paper, whichever one and in whichever
 * session. */
const LOOKS = { kind: "fixed window", rate: 30, period: 15 * MINUTE } as const;
/** The same, over a whole day. */
const DAILY_LOOKS = {
  kind: "fixed window",
  rate: 100,
  period: 24 * HOUR,
} as const;
/** The most that both files may be together. Convex refuses an answer over 16
 * MiB, and by then the row would be there for files nobody can get. */
const MAX_BYTES = 15 * 1024 * 1024;
const limiter = new RateLimiter(components.rateLimiter, {
  lookAtPaper: LOOKS,
  lookAtPaperDaily: DAILY_LOOKS,
});

const about = v.object({
  /** Of the document's file. */
  sha256: v.string(),
  /** One SHA-256 over all the words. */
  wordsSha256: v.string(),
  pages: v.number(),
  words: signPaperWords,
  loadedAt: v.number(),
});
const aboutDraft = (draft: ReadyDraft): Infer<typeof about> => ({
  sha256: draft.sha256,
  wordsSha256: draft.wordsSha256,
  pages: draft.pages,
  words: draft.words,
  loadedAt: draft.loadedAt,
});
const looked = about.extend({
  sampleSha256: v.string(),
  file: v.bytes(),
  sample: v.bytes(),
});

/** The papers that were uploaded or loaded, can be looked at and aren't published,
 * the newest first. Nothing for an account that doesn't run signing. `check` still
 * gives a published one. */
export const loaded = query({
  args: { token: v.string() },
  returns: v.array(about),
  handler: async (ctx, { token }) => {
    const { user } = await requireAccess(ctx, token, "onboarding.manage");
    if (!(await mayRunSigning(ctx, user))) return [];
    const ready: ReadyDraft[] = [];
    for (const draft of await readyDrafts(ctx)) {
      if (!(await isPublished(ctx, draft.sha256))) ready.push(draft);
    }
    return ready.map(aboutDraft);
  },
});

const args = { token: v.string(), sha256: v.string() };

/**
 * Gives a paper and the sample of its signed copy, both as files. There is
 * never a link to them, and nothing sent back says where they are stored.
 *
 * The look is saved before the files leave the server, with the SHA-256 of both, so
 * nobody has them without a row. A row can be there without the files having
 * arrived.
 */
export const check = action({
  args,
  returns: looked,
  handler: async (ctx, asked): Promise<Infer<typeof looked>> => {
    const paper = await ctx.runMutation(internal.paperLook.find, asked);
    const made = await ctx.runAction(internal.paperSample.make, paper);
    if (made === "changed") throw new ConvexError(WRONG_FILE);
    if (made === "noSample") throw new ConvexError(NO_SAMPLE);
    const { file, sample } = made;
    if (file.byteLength + sample.byteLength > MAX_BYTES) {
      throw new ConvexError(
        "The sample is too big to show here. Tell whoever looks after the site.",
      );
    }
    // Of what leaves here, not of what another function says it sent.
    const [sha256, sampleSha256] = await Promise.all([
      sha256Hex(file),
      sha256Hex(sample),
    ]);
    if (sha256 !== asked.sha256) throw new ConvexError(WRONG_FILE);
    const saved = await ctx.runMutation(internal.paperLook.release, {
      ...asked,
      sampleSha256,
      wordsSha256: paper.wordsSha256,
    });
    return { ...saved, sampleSha256, file, sample };
  },
});

/** The caller and the paper, or an error. A draft is only for the accounts that run
 * signing: for everybody else it isn't there. */
async function requireDraft(
  ctx: MutationCtx,
  { token, sha256 }: { token: string; sha256: string },
) {
  const access = await requireAccess(ctx, token, "onboarding.manage");
  const draft = await readyDraft(ctx, sha256);
  const mayLook =
    draft &&
    ((await mayRunSigning(ctx, access.user)) ||
      (await isPublished(ctx, sha256)));
  if (!mayLook) throw new ConvexError(NO_PAPER);
  return { userId: access.user._id, sessionId: access.sessionId, draft };
}

/** Checks that the caller may look at it, counts it, takes the turn, and says
 * where the file is and what the sample needs. Only for `check`. A refusal counts
 * for neither limit: throwing undoes both. */
export const find = internalMutation({
  args,
  returns: v.object({
    storageId: v.id("_storage"),
    sha256: v.string(),
    bytes: v.number(),
    words: signPaperWords,
    wordsSha256: v.string(),
    turn: v.number(),
  }),
  handler: async (ctx, asked) => {
    const { userId, draft } = await requireDraft(ctx, asked);
    // The day first: with both used up, 15 minutes would be too short a wait.
    for (const [limit, wait] of [
      ["lookAtPaperDaily", "later"],
      ["lookAtPaper", "in 15 minutes"],
    ] as const) {
      const { ok } = await limiter.limit(ctx, limit, { key: userId });
      if (!ok) {
        throw new ConvexError(
          `You have opened documents too many times. Try again ${wait}.`,
        );
      }
    }
    const { storageId, sha256, bytes, words, wordsSha256 } = draft;
    const turn = await takeTurnNow(ctx);
    return { storageId, sha256, bytes, words, wordsSha256, turn };
  },
});

/** Checks everything again and saves the look. Only for `check`, just before it
 * hands over the files. */
export const release = internalMutation({
  args: { ...args, sampleSha256: v.string(), wordsSha256: v.string() },
  returns: about,
  handler: async (ctx, { sampleSha256, wordsSha256, ...asked }) => {
    const { userId, sessionId, draft } = await requireDraft(ctx, asked);
    // The sample was made from these words.
    if (draft.wordsSha256 !== wordsSha256) throw new ConvexError(NO_PAPER);
    await ctx.db.insert("signLooks", {
      ...{ userId, sessionId, sampleSha256, wordsSha256 },
      sha256: draft.sha256,
      lookedAt: Date.now(),
    });
    return aboutDraft(draft);
  },
});
