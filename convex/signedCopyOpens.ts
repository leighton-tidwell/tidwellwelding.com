import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAccess } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { dayOf } from "./lib/dates";
import { shownName, unnamed } from "./lib/names";
import { OTHERS_COPIES } from "./lib/permissions";
import {
  internalMutation,
  internalQuery,
  mutation,
  type QueryCtx,
  query,
} from "./lib/server";
import { requireSignedCopy } from "./lib/signing";
import { storedState } from "./lib/storedFile";
import { shopWallTime } from "./lib/timesheet";
import {
  finishedFile,
  giveMoreTries,
  isCopyLate,
  isCopyStopped,
  saveFileFound,
  signedTitle,
} from "./signedCopies";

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
/** How often one copy can be started again, whoever does it. With this kind, unlike a
 * "fixed window", the 24 hours always count from the last time it was. */
const STARTS_AGAIN = {
  kind: "token bucket",
  rate: 1,
  period: 24 * HOUR,
} as const;
const limiter = new RateLimiter(components.rateLimiter, {
  openSignedCopy: COPY_OPENS,
  openSignedCopyDaily: DAILY_COPY_OPENS,
  startCopyAgain: STARTS_AGAIN,
});
/** The most rows each of the two lists here has. */
export const LIST_ROWS = 100;
/** Two names, so that a list can read only the openings by somebody else. */
const OPENED = "onboarding.signedCopyOpened";
const OWN_OPENED = "onboarding.ownSignedCopyOpened";
const STARTED_AGAIN = "onboarding.signedCopyStartedAgain";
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
      /** Only for a late one: its ID for `startAgain`, whether it has stopped, and
       * whether `startAgain` would start it now. */
      job: v.optional(
        v.object({
          id: v.id("signCopyJobs"),
          stopped: v.boolean(),
          canStart: v.boolean(),
        }),
      ),
    }),
  ),
  more: v.boolean(),
});

/** The one answer to whether a copy can be started again now: it has stopped, and
 * nobody started it in the last 24 hours. It only reads. */
async function canStartAgain(
  ctx: QueryCtx,
  job: Doc<"signCopyJobs">,
  now: number,
) {
  if (!isCopyStopped(job, now)) return false;
  return (await limiter.check(ctx, "startCopyAgain", { key: job._id })).ok;
}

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
          job: job.doneAt
            ? undefined
            : {
                id: job._id,
                stopped: isCopyStopped(job, now),
                canStart: await canStartAgain(ctx, job, now),
              },
        });
      }
    }
    return { rows: rows.slice(0, LIST_ROWS), more: rows.length > LIST_ROWS };
  },
});

const foundByCheck = v.object({
  checkedAt: v.number(),
  rows: v.array(
    v.object({
      person: v.string(),
      paper: v.string(),
      /** For the link to the document's page. */
      taskId: v.id("onboardingTasks"),
      signedAt: v.number(),
      /** "marked": storage has it, but the last opening found it wrong. */
      problem: v.union(
        v.literal("missing"),
        v.literal("changed"),
        v.literal("marked"),
      ),
    }),
  ),
  more: v.boolean(),
});

/** For whoever may open everybody's signed copies: the ones that the last finished
 * daily check (signedFileCheck.ts) found wrong, and when it finished. Null when no
 * check has finished yet. It opens nothing. */
export const foundWrong = query({
  args: { token: v.string() },
  returns: v.union(foundByCheck, v.null()),
  handler: async (
    ctx,
    { token },
  ): Promise<Infer<typeof foundByCheck> | null> => {
    await requireAccess(ctx, token, OTHERS_COPIES);
    const check = await ctx.db
      .query("signedFileChecks")
      .withIndex("by_finished")
      .order("desc")
      .first();
    if (!check?.finishedAt) return null;
    const rows: Infer<typeof foundByCheck>["rows"] = [];
    for (const { copyId, state } of check.wrongCopies ?? []) {
      const copy = await ctx.db.get(copyId);
      const record = copy && (await ctx.db.get(copy.recordId));
      const version = record && (await ctx.db.get(record.versionId));
      if (!version) continue;
      const user = await ctx.db.get(record.userId);
      rows.push({
        person: user ? shownName(user) : unnamed(null),
        ...{ paper: version.title, taskId: version.taskId },
        ...{ signedAt: record.signedAt, problem: state },
      });
    }
    const { missing, changed, marked = 0 } = check.copies;
    const more = missing + changed + marked > rows.length;
    return { checkedAt: check.finishedAt, rows, more };
  },
});

/** For whoever manages onboarding: gives a copy that has stopped a few more tries,
 * once a day for each copy, whoever asks. While something else is being prepared it
 * waits for its turn, without another call. Any other copy stays as it is, and the
 * answer says so. The signature never changes. */
export const startAgain = mutation({
  args: { token: v.string(), jobId: v.id("signCopyJobs") },
  returns: v.object({ started: v.boolean() }),
  handler: async (ctx, { token, jobId }) => {
    const { user } = await requireAccess(ctx, token, "onboarding.manage");
    const job = await ctx.db.get(jobId);
    const record = job && (await ctx.db.get(job.recordId));
    if (!record || !(await canStartAgain(ctx, job, Date.now())))
      return { started: false };
    await limiter.limit(ctx, "startCopyAgain", { key: jobId, throws: true });
    await giveMoreTries(ctx, jobId);
    await writeAudit(ctx, {
      actorId: user._id,
      action: STARTED_AGAIN,
      targetId: record.userId,
      after: { recordId: record._id },
    });
    return { started: true };
  },
});

/** Who opened somebody else's signed copy, of any signature or only this one,
 * newest first, at most `limit`, and whether there are more. */
export async function copyOpenings(
  ctx: QueryCtx,
  limit: number,
  of?: Doc<"signRecords">,
) {
  const all = ctx.db.query("auditLog");
  const opened = of
    ? all
        .withIndex("by_target_action", (q) =>
          q.eq("targetId", of.userId).eq("action", OPENED),
        )
        .filter((q) => q.eq(q.field("after.recordId"), of._id))
    : all.withIndex("by_action", (q) => q.eq("action", OPENED));
  const lines = await opened.order("desc").take(limit + 1);
  const nameOf = async (id: Id<"adminUsers"> | undefined) => {
    const user = id ? await ctx.db.get(id) : null;
    return user ? shownName(user) : unnamed(null);
  };
  const rows: { by: string; whose: string; paper: string; at: number }[] = [];
  for (const { actorId, targetId, after, at } of lines.slice(0, limit)) {
    const title = await signedTitle(ctx, after?.recordId ?? "");
    rows.push({
      by: await nameOf(actorId),
      whose: await nameOf(targetId),
      paper: title ?? "Unknown document",
      at,
    });
  }
  return { rows, more: lines.length > limit };
}

const openingRows = v.object({
  rows: v.array(
    v.object({
      by: v.string(),
      whose: v.string(),
      paper: v.string(),
      /** "YYYY-MM-DD HH:MM" in Granbury. */
      at: v.string(),
    }),
  ),
  more: v.boolean(),
});

/** The newest of those openings, to run by hand. No screen has it, and it writes
 * nothing. */
export const openings = internalQuery({
  args: {},
  returns: openingRows,
  handler: async (ctx): Promise<Infer<typeof openingRows>> => {
    const { rows, more } = await copyOpenings(ctx, LIST_ROWS);
    const two = (n: number) => String(n).padStart(2, "0");
    return {
      rows: rows.map(({ at, ...row }) => {
        const { hour, minute } = shopWallTime(at);
        return { ...row, at: `${dayOf(at)} ${two(hour)}:${two(minute)}` };
      }),
      more,
    };
  },
});
