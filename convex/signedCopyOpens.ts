import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import { components } from "./_generated/api";
import { requireAccess } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { dayOf } from "./lib/dates";
import { shownName, unnamed } from "./lib/names";
import { internalMutation, query } from "./lib/server";
import { requireSignedCopy } from "./lib/signing";
import { storedState } from "./lib/storedFile";
import { finishedFile, isCopyLate, saveFileFound } from "./signedCopies";

/** How often one person can ask for a signed copy, whichever one and in whichever
 * session. */
const COPY_OPENS = {
  kind: "fixed window",
  rate: 30,
  period: 15 * MINUTE,
} as const;
/** The same, over a whole day. */
const DAILY_COPY_OPENS = {
  kind: "fixed window",
  rate: 100,
  period: 24 * HOUR,
} as const;
const limiter = new RateLimiter(components.rateLimiter, {
  openSignedCopy: COPY_OPENS,
  openSignedCopyDaily: DAILY_COPY_OPENS,
});
/** The most rows the list has. */
export const LIST_ROWS = 100;
/** Two names, so that a list can read only the openings by somebody else. */
const OPENED = "onboarding.signedCopyOpened";
const OWN_OPENED = "onboarding.ownSignedCopyOpened";
/** The most letters of the document's title in a file's name. */
const TITLE_LENGTH = 60;

// Any text for the ID, so that every wrong one gets the same answer.
const args = { token: v.string(), assignmentId: v.string() };

const making = v.object({ state: v.literal("making") });
const located = v.object({
  state: v.literal("stored"),
  storageId: v.union(v.id("_storage"), v.null()),
});

/** Checks that the caller may open it, counts it, and says where the file is, or
 * null when storage has none or another one under that ID. Only for `openSigned` in
 * papers.ts. A refusal counts for neither limit: throwing undoes both. */
export const locate = internalMutation({
  args,
  returns: v.union(making, located),
  handler: async (
    ctx,
    { token, assignmentId },
  ): Promise<Infer<typeof making> | Infer<typeof located>> => {
    const { actorId, record } = await requireSignedCopy(
      ctx,
      token,
      assignmentId,
    );
    // The day first: with both used up, 15 minutes would be too short a wait.
    for (const [limit, wait] of [
      ["openSignedCopyDaily", "later"],
      ["openSignedCopy", "in 15 minutes"],
    ] as const) {
      const { ok } = await limiter.limit(ctx, limit, { key: actorId });
      if (!ok) {
        throw new ConvexError(
          `You have opened signed copies too many times. Try again ${wait}.`,
        );
      }
    }
    const file = await finishedFile(ctx, record._id);
    if (!file) return { state: "making" };
    const { storageId, bytes, sha256 } = file;
    const state = await storedState(ctx, { key: storageId, bytes, sha256 });
    return { state: "stored", storageId: state === "fine" ? storageId : null };
  },
});

/**
 * Checks again who may open it, now with what was read from storage, and writes who
 * opened whose copy, of which signature, and the file's SHA-256. Gives the file's
 * name. Only for `openSigned` in papers.ts, just before it hands over the file.
 *
 * Null when nothing was read or it isn't the file that was made. The job then says
 * so until an opening finds the right file, which is why this doesn't throw: that
 * would undo it.
 */
export const releaseCopy = internalMutation({
  args: {
    ...args,
    read: v.union(
      v.object({ sha256: v.string(), bytes: v.number() }),
      v.null(),
    ),
  },
  returns: v.union(v.string(), v.null()),
  handler: async (
    ctx,
    { token, assignmentId, read },
  ): Promise<string | null> => {
    const { actorId, record } = await requireSignedCopy(
      ctx,
      token,
      assignmentId,
    );
    const file = await finishedFile(ctx, record._id);
    const right =
      file !== null &&
      read?.sha256 === file.sha256 &&
      read.bytes === file.bytes;
    await saveFileFound(ctx, record._id, right);
    if (!right) return null;
    const version = await ctx.db.get(record.versionId);
    await writeAudit(ctx, {
      actorId,
      action: actorId === record.userId ? OWN_OPENED : OPENED,
      targetId: record.userId,
      after: { recordId: record._id, sha256: file.sha256 },
    });
    return copyName(version?.title ?? "", record.signedAt);
  },
});

/** What the downloaded file is called: the document's title in plain letters and
 * digits, and the day it was signed. */
export function copyName(title: string, signedAt: number): string {
  const plain = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-/, "")
    .slice(0, TITLE_LENGTH)
    .replace(/-$/, "");
  return `${plain || "document"}-signed-${dayOf(signedAt)}.pdf`;
}

const problems = v.object({
  rows: v.array(
    v.object({
      person: v.string(),
      paper: v.string(),
      signedAt: v.number(),
      tries: v.number(),
      /** Not there an hour after signing, or its file is gone or another one. */
      problem: v.union(v.literal("late"), v.literal("wrong file")),
    }),
  ),
  more: v.boolean(),
});

/** For whoever manages onboarding: the copies that need somebody to look, first the
 * ones whose file is wrong, then the late ones, both the longest first. Like the
 * opening, only for tasks to sign. It opens nothing. */
export const list = query({
  args: { token: v.string() },
  returns: problems,
  handler: async (ctx, { token }): Promise<Infer<typeof problems>> => {
    await requireAccess(ctx, token, "onboarding.manage");
    const wrong = ctx.db
      .query("signCopyJobs")
      .withIndex("by_wrong_file", (q) => q.gt("wrongFileAt", 0));
    const waiting = ctx.db
      .query("signCopyJobs")
      .withIndex("by_done_queued", (q) => q.eq("doneAt", undefined));
    const now = Date.now();
    const rows: Infer<typeof problems>["rows"] = [];
    for (const jobs of [wrong, waiting]) {
      for await (const job of jobs) {
        if (rows.length > LIST_ROWS) break;
        // The rest was signed later still.
        if (!job.doneAt && !isCopyLate(job, now)) break;
        const record = await ctx.db.get(job.recordId);
        if (!record) continue;
        const task = await ctx.db.get(record.assignmentId);
        if (task?.kind !== "sign") continue;
        const user = await ctx.db.get(record.userId);
        const version = await ctx.db.get(record.versionId);
        rows.push({
          person: user ? shownName(user) : unnamed(null),
          paper: version?.title ?? "Unknown document",
          signedAt: job.queuedAt,
          tries: job.tries,
          problem: job.doneAt ? "wrong file" : "late",
        });
      }
    }
    return { rows: rows.slice(0, LIST_ROWS), more: rows.length > LIST_ROWS };
  },
});
