import { HOUR } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import { UPLOAD_LIMITS } from "../src/lib/signed-pdf/limits";
import {
  refusedUnread,
  UPLOAD_PROBLEMS,
} from "../src/lib/signed-pdf/upload-problems";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAccess } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { isKnownSite, isPublished, isWithdrawn } from "./lib/paperJobs";
import {
  areWords,
  sentPaperWords,
  wordsSha256,
  wrongWords,
} from "./lib/paperWords";
import {
  action,
  internalMutation,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./lib/server";
import { signPaperWords } from "./lib/signPapers";
import { requireRunsSigning } from "./lib/signRights";
import { hasTurn, TURN_TAKEN, takeTurnNow } from "./paperTurn";
import { filesInUse, storedFiles } from "./uploads";

/**
 * A document to sign gets in here: the page sends a PDF and its words, and the
 * server cleans and checks the file (convex/paperCleaning.ts) and saves a draft.
 * All of it is only for the two accounts that run signing. What the page can act
 * on is an answer with a fixed code: its words are on the page.
 */

const LIMITS = UPLOAD_LIMITS.sign;
/** How many files the whole site checks in any 60 minutes, for everybody
 * together. Each check fills memory that Node only gives back later. */
const MOST_IN_AN_HOUR = 5;
const isAttempt = (attempt: string) => /^[\w-]{8,64}$/.test(attempt);

const badWords = v.object({
  result: v.literal("badWords"),
  fields: v.array(
    v.union(
      v.literal("title"),
      v.literal("editionLabel"),
      v.literal("editionDate"),
      v.literal("act"),
      v.literal("statement"),
      v.literal("audience"),
    ),
  ),
});
const titleTaken = v.object({
  result: v.literal("titleTaken"),
  /** As the other document has it. */
  title: v.string(),
});
/** The draft to change isn't there any more, or is published. */
const gone = v.object({ result: v.literal("gone") });
/** It has other words than the page started from. Nothing was done. */
const changed = v.object({ result: v.literal("changed") });
const saved = v.object({
  result: v.literal("saved"),
  /** Of the cleaned file. */
  sha256: v.string(),
});
const canceled = v.object({ result: v.literal("canceled") });
/** Nothing was saved, and it says nothing about the file. */
const notChecked = v.object({ result: v.literal("notChecked") });
/** The site checked as many files as it may in an hour. */
const limited = v.object({ result: v.literal("limited") });
export const answer = v.union(
  ...[saved, canceled, notChecked, badWords, titleTaken, gone, changed],
  ...[limited, v.object({ result: v.literal("withdrawn") })],
  v.object({
    result: v.literal("refused"),
    problems: v.array(
      v.object({
        code: v.union(...UPLOAD_PROBLEMS.map((code) => v.literal(code))),
        page: v.optional(v.number()),
        found: v.optional(v.number()),
        most: v.optional(v.number()),
      }),
    ),
  }),
  /** There is a draft or a published document with this file. */
  v.object({
    result: v.literal("sameFile"),
    title: v.string(),
    editionLabel: v.string(),
  }),
);
export type Answer = Infer<typeof answer>;

async function requireSigning(ctx: QueryCtx, token: string) {
  const access = await requireAccess(ctx, token, "onboarding.manage");
  await requireRunsSigning(ctx, access);
  return access.user._id;
}

const limitsOf = v.object({
  bytes: v.number(),
  pages: v.number(),
  pictures: v.literal(false),
});

/** What a file may be, by what signing it means. */
export const limits = query({
  args: { token: v.string() },
  returns: v.object({ received: limitsOf, agreed: limitsOf }),
  handler: async (ctx, { token }) => {
    await requireSigning(ctx, token);
    const { bytes, pages } = LIMITS;
    const sign = { bytes, pages, pictures: false as const };
    return { received: sign, agreed: sign };
  },
});

const draftWith = (ctx: QueryCtx, sha256: string) =>
  ctx.db
    .query("signDrafts")
    .withIndex("by_sha256", (q) => q.eq("sha256", sha256))
    .unique();

/** An uploaded draft that was never published. */
async function openDraft(ctx: QueryCtx, sha256: string) {
  const draft = await draftWith(ctx, sha256);
  if (draft?.upload && !(await isPublished(ctx, sha256))) return draft;
}

/** The title of another document that is the same but for capitals, if there is
 * one. An archived or withdrawn one counts too. */
async function titleLike(
  ctx: QueryCtx,
  title: string,
  own?: Id<"signDrafts">,
): Promise<string | undefined> {
  const tasks = await ctx.db.query("onboardingTasks").collect();
  const drafts = await ctx.db.query("signDrafts").collect();
  const others = [
    ...tasks.filter(({ kind }) => kind === "sign").map((task) => task.title),
    ...drafts.filter(({ _id }) => _id !== own).map((d) => d.words?.title ?? ""),
  ];
  return others.find((one) => one.toLowerCase() === title.toLowerCase());
}

/** Whether the draft has other words than `from`, the SHA-256 over the words that
 * the page started from. A page from before this was sent doesn't say. */
const isChanged = (draft: Doc<"signDrafts">, from: string | undefined) =>
  from !== undefined && draft.upload?.wordsSha256 !== from;

/** Whether these words can be saved, for a new draft or instead of `changes`. */
async function checkWords(
  ctx: QueryCtx,
  words: Infer<typeof sentPaperWords>,
  { changes, wordsSha256: from }: { changes?: string; wordsSha256?: string },
) {
  const old = changes ? await openDraft(ctx, changes) : undefined;
  if (changes && !old) return { result: "gone" as const };
  if (old && isChanged(old, from)) return { result: "changed" as const };
  if (!areWords(words)) {
    return { result: "badWords" as const, fields: wrongWords(words) };
  }
  const title = await titleLike(ctx, words.title, old?._id);
  if (title) return { result: "titleTaken" as const, title };
  return { result: "fine" as const, words, old };
}

const ownUpload = (ctx: QueryCtx, userId: Id<"adminUsers">) =>
  ctx.db
    .query("signUploads")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();

async function noteUpload(
  ctx: MutationCtx,
  one: Omit<Doc<"signUploads">, "_id" | "_creationTime">,
) {
  const row = await ownUpload(ctx, one.userId);
  // What the new one doesn't have is cleared, but `checks` stay.
  const cleared = { turn: undefined, sha256: undefined };
  if (row) await ctx.db.patch(row._id, { ...cleared, ...one });
  else await ctx.db.insert("signUploads", one);
}

/** When this account's checks of the last hour began, with one more now. Nothing
 * when the site had too many: it reads the row of every account, so of two at once
 * the later one counts the other. */
async function withOneMore(ctx: QueryCtx, userId: Id<"adminUsers">) {
  const now = Date.now();
  const recent = (row?: Doc<"signUploads">) =>
    (row?.checks ?? []).filter((at) => at > now - HOUR);
  const rows = await ctx.db.query("signUploads").collect();
  if (rows.flatMap((row) => recent(row)).length >= MOST_IN_AN_HOUR) return;
  return [...recent(rows.find((row) => row.userId === userId)), now];
}

const sentArgs = {
  token: v.string(),
  /** A new number for each upload, for `cancel`. */
  attempt: v.string(),
  words: sentPaperWords,
  /** The SHA-256 of the draft that this one takes the place of. */
  changes: v.optional(v.string()),
  /** The SHA-256 over the words of that draft that the page started from. */
  wordsSha256: v.optional(v.string()),
};

/** Cleans and checks a PDF and saves it with its words as a draft, or says why
 * not. */
export const upload = action({
  args: { ...sentArgs, file: v.bytes() },
  returns: answer,
  handler: async (ctx, { file, ...sent }): Promise<Answer> => {
    const { token, attempt } = sent;
    const unread = refusedUnread(new Uint8Array(file), LIMITS.bytes);
    let started: Infer<typeof startAnswer>;
    try {
      const asked = { ...sent, isRead: unread.length === 0 };
      started = await ctx.runMutation(internal.paperUpload.start, asked);
    } catch (error) {
      const isBusy = error instanceof ConvexError && error.data === TURN_TAKEN;
      if (isBusy) return { result: "notChecked" };
      throw error;
    }
    if (started.result === "unread") {
      return { result: "refused", problems: unread };
    }
    if (started.result !== "ready") return started;
    const { words, turn } = started;
    const checked = await ctx
      .runAction(internal.paperCleaning.clean, { ...sent, file, words, turn })
      // Never the error's own words: they could hold something of the file.
      .catch(() => console.error("An uploaded document couldn't be checked"));
    if (checked && checked.result !== "notChecked") return checked;
    // It may still go on, and mustn't save anything after this answer.
    const ended = await ctx.runMutation(api.paperUpload.cancel, {
      ...{ token, attempt },
    });
    return ended.result === "saved" ? ended : { result: "notChecked" };
  },
});

const startAnswer = v.union(
  ...[canceled, notChecked, badWords, titleTaken, gone, changed, limited],
  v.object({ result: v.literal("unread") }),
  v.object({
    result: v.literal("ready"),
    words: signPaperWords,
    turn: v.number(),
  }),
);

/** Checks all but the file, counts the check and takes the turn. Only for
 * `upload`. While the turn is taken it throws, which undoes the count. */
export const start = internalMutation({
  args: {
    ...sentArgs,
    /** False for a file that is refused without reading it. */
    isRead: v.boolean(),
  },
  returns: startAnswer,
  handler: async (ctx, { token, attempt, isRead, ...sent }) => {
    const userId = await requireSigning(ctx, token);
    if (!isKnownSite() || !isAttempt(attempt)) {
      return { result: "notChecked" as const };
    }
    const last = await ownUpload(ctx, userId);
    if (last?.attempt === attempt && last.state === "canceled") {
      return { result: "canceled" as const };
    }
    const checked = await checkWords(ctx, sent.words, sent);
    if (checked.result !== "fine") return checked;
    if (!isRead) return { result: "unread" as const };
    const checks = await withOneMore(ctx, userId);
    if (!checks) return { result: "limited" as const };
    const turn = await takeTurnNow(ctx);
    const state = "checking" as const;
    await noteUpload(ctx, { userId, attempt, turn, state, checks });
    return { result: "ready" as const, words: checked.words, turn };
  },
});

/** The SHA-256 of each draft, published since or not, that was made from this same
 * file. Under other rules it can have been cleaned into another one. */
async function madeFrom(ctx: QueryCtx, rawSha256: string): Promise<string[]> {
  const drafts = await ctx.db
    .query("signDrafts")
    .withIndex("by_raw_sha256", (q) => q.eq("upload.rawSha256", rawSha256))
    .collect();
  return drafts.map(({ sha256 }) => sha256);
}

/** The title and edition of the document with this file, if there is one. */
async function sameFile(ctx: QueryCtx, sha256: string) {
  const draft = await draftWith(ctx, sha256);
  const version = await ctx.db
    .query("onboardingVersions")
    .withIndex("by_sha256", (q) => q.eq("file.sha256", sha256))
    .first();
  if (!draft && !version) return;
  const task = version && (await ctx.db.get(version.taskId));
  const words =
    version &&
    (await ctx.db
      .query("signVersions")
      .withIndex("by_version", (q) => q.eq("versionId", version._id))
      .first());
  return {
    result: "sameFile" as const,
    title: task?.title ?? draft?.words?.title ?? "",
    editionLabel: words?.editionLabel ?? draft?.words?.editionLabel ?? "",
  };
}

/** Deletes a draft, and its file if nothing else has it. */
async function drop(ctx: MutationCtx, { _id, storageId }: Doc<"signDrafts">) {
  await ctx.db.delete(_id);
  const files = await storedFiles(ctx, [storageId]);
  if (files.length === 0 || (await filesInUse(ctx, files)).has(storageId)) {
    return;
  }
  await ctx.storage.delete(storageId);
}

const noteThrownAway = (
  ctx: MutationCtx,
  actorId: Id<"adminUsers">,
  sha256: string,
) =>
  writeAudit(ctx, { actorId, action: "paper.thrownAway", after: { sha256 } });

/** Checks everything again and saves the draft, or nothing. Only for
 * convex/paperCleaning.ts, which has just cleaned the file and read it back. */
export const save = internalMutation({
  args: {
    ...sentArgs,
    words: signPaperWords,
    turn: v.number(),
    storageId: v.id("_storage"),
    sha256: v.string(),
    bytes: v.number(),
    pages: v.number(),
    rawSha256: v.string(),
    rulesVersion: v.number(),
  },
  returns: answer,
  handler: async (ctx, { token, attempt, turn, ...made }) => {
    const userId = await requireSigning(ctx, token);
    if (!(await hasTurn(ctx, turn))) return { result: "notChecked" as const };
    const last = await ownUpload(ctx, userId);
    if (last?.attempt !== attempt || last.state !== "checking") {
      return { result: "canceled" as const };
    }
    const checked = await checkWords(ctx, made.words, made);
    if (checked.result !== "fine") return checked;
    const { storageId, sha256, bytes, pages, words } = made;
    const { old } = checked;
    const isSame = old?.sha256 === sha256;
    const same = new Set([sha256, ...(await madeFrom(ctx, made.rawSha256))]);
    for (const one of same) {
      if (await isWithdrawn(ctx, { sha256: one })) {
        return { result: "withdrawn" as const };
      }
    }
    for (const one of same) {
      const other = one === old?.sha256 ? undefined : await sameFile(ctx, one);
      if (other) return other;
    }

    if (old) await drop(ctx, old);
    if (old && !isSame) await noteThrownAway(ctx, userId, old.sha256);
    await ctx.db.insert("signDrafts", {
      ...{ storageId, sha256, bytes, pages, words },
      loadedAt: Date.now(),
      upload: {
        ...{ kind: "sign", by: userId },
        ...{ rulesVersion: made.rulesVersion, rawSha256: made.rawSha256 },
        wordsSha256: await wordsSha256(words),
      },
    });
    await noteUpload(ctx, { userId, attempt, turn, state: "saved", sha256 });
    return { result: "saved" as const, sha256 };
  },
});

/** Stops an upload while its file is checked: nothing is saved, also when the
 * check goes on for a while. Says so when it was saved already. */
export const cancel = mutation({
  args: { token: v.string(), attempt: v.string() },
  returns: v.union(canceled, saved),
  handler: async (ctx, { token, attempt }) => {
    const userId = await requireSigning(ctx, token);
    const last = await ownUpload(ctx, userId);
    const isOwn = last?.attempt === attempt;
    if (isOwn && last.state === "saved" && last.sha256) {
      return { result: "saved" as const, sha256: last.sha256 };
    }
    // Another one of the same account, in another tab, goes on.
    const isOtherBusy =
      !isOwn && last?.state === "checking" && (await hasTurn(ctx, last.turn));
    if (isAttempt(attempt) && !isOtherBusy) {
      await noteUpload(ctx, { userId, attempt, state: "canceled" });
    }
    return { result: "canceled" as const };
  },
});

/** Gives a draft other words, with the same file. */
export const changeWords = mutation({
  args: {
    token: v.string(),
    sha256: v.string(),
    words: sentPaperWords,
    /** As in `upload`. */
    wordsSha256: v.optional(v.string()),
  },
  returns: v.union(saved, badWords, titleTaken, gone, changed),
  handler: async (ctx, { token, sha256, words, wordsSha256: from }) => {
    const changedBy = await requireSigning(ctx, token);
    const asked = { changes: sha256, wordsSha256: from };
    const checked = await checkWords(ctx, words, asked);
    if (checked.result !== "fine") return checked;
    const { old } = checked;
    if (!old?.upload) return { result: "gone" as const };
    await ctx.db.patch(old._id, {
      words: checked.words,
      loadedAt: Date.now(),
      upload: {
        ...{ ...old.upload, changedBy },
        wordsSha256: await wordsSha256(checked.words),
      },
    });
    return { result: "saved" as const, sha256 };
  },
});

/** Throws away a draft that was never published. */
export const throwAway = mutation({
  args: {
    token: v.string(),
    sha256: v.string(),
    /** As in `upload`. */
    wordsSha256: v.optional(v.string()),
  },
  returns: v.object({
    result: v.union(
      v.literal("thrownAway"),
      v.literal("published"),
      v.literal("gone"),
      v.literal("changed"),
    ),
  }),
  handler: async (ctx, { token, sha256, wordsSha256: from }) => {
    const userId = await requireSigning(ctx, token);
    if (await isPublished(ctx, sha256)) return { result: "published" as const };
    const draft = await openDraft(ctx, sha256);
    if (!draft) return { result: "gone" as const };
    if (isChanged(draft, from)) return { result: "changed" as const };
    await drop(ctx, draft);
    await noteThrownAway(ctx, userId, sha256);
    return { result: "thrownAway" as const };
  },
});
