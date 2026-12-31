import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./lib/server";
import {
  firstWaiting,
  hasTurn,
  startWaiting,
  TURN_LASTS,
  takeTurn,
} from "./paperTurn";

const MINUTE = 60 * 1000;
/** How long after each of the first tries the next one comes. After the last of
 * them, `sweep` takes over. */
export const RETRY_AFTER = [1 * MINUTE, 5 * MINUTE, 15 * MINUTE];
/** How many tries `sweep` gives after those: a day of them. */
const HOURLY_TRIES = 24;
/** A copy stops after this many tries, so that one whose run is cut off every time
 * can't keep the turn from everybody else for ever. */
export const MAX_TRIES = 1 + RETRY_AFTER.length + HOURLY_TRIES;
/** How many tries a stopped copy gets when somebody starts it again: enough to see
 * that the cause is gone, and too few to block looks for most of a day. */
export const TRIES_AGAIN = 3;
/** `sweep` leaves a job alone this long after its last try began. */
export const SWEEP_AFTER = 30 * MINUTE;
/** The most jobs one `sweep` starts. */
export const SWEEP_ROWS = 25;
/** How long after signing a copy that isn't there yet counts as late. */
export const LATE_AFTER = 60 * MINUTE;

/** Why a try at a signature's lasting copy made none. Codes only: never a text
 * from the record or an error. */
export const signCopyProblem = v.union(
  v.literal("rows missing"),
  v.literal("original missing"),
  v.literal("original changed"),
  v.literal("texts changed"),
  v.literal("too big"),
  v.literal("not stored"),
  v.literal("not made"),
);

const job = { jobId: v.id("signCopyJobs") };

/** The one answer to whether a signature has waited too long for its copy. */
export const isCopyLate = (
  { doneAt, queuedAt }: Pick<Doc<"signCopyJobs">, "doneAt" | "queuedAt">,
  now: number,
) => doneAt === undefined && now - queuedAt >= LATE_AFTER;

/** The one answer to whether a copy has stopped: it had all its tries, and the last
 * one failed or was cut off. Until `TURN_LASTS` after it was started, that one may
 * still run. */
export const isCopyStopped = (
  row: Pick<Doc<"signCopyJobs">, "doneAt" | "tries" | "problem" | "startedAt">,
  now: number,
) =>
  row.doneAt === undefined &&
  row.tries >= MAX_TRIES &&
  (row.problem !== undefined || now - (row.startedAt ?? 0) >= TURN_LASTS);

/** For the mutation that saves a signature, so both are saved or neither is. */
export async function queueCopy(
  ctx: MutationCtx,
  recordId: Id<"signRecords">,
  signedAt: number,
) {
  const row = { recordId, queuedAt: signedAt, tries: 0 };
  const jobId = await ctx.db.insert("signCopyJobs", row);
  await ctx.scheduler.runAfter(0, internal.signedCopies.start, {
    jobId,
    tries: 0,
  });
}

/** The title of the document a signature is of, for a list by the ID of its record. */
export async function signedTitle(
  ctx: QueryCtx,
  recordId: string,
): Promise<string | null> {
  const id = ctx.db.normalizeId("signRecords", recordId);
  const record = id ? await ctx.db.get(id) : null;
  const version = record ? await ctx.db.get(record.versionId) : null;
  return version?.title ?? null;
}

/** The row that names a signature's finished file. */
export const finishedFile = (ctx: QueryCtx, recordId: Id<"signRecords">) =>
  ctx.db
    .query("signFiles")
    .withIndex("by_record", (q) => q.eq("recordId", recordId))
    .first();

/**
 * Starts one try, unless the copy is there or another try began since this one
 * was planned. Convex runs a planned action at most once, but a planned mutation
 * always, so the next try is planned here, before the action can fail.
 *
 * While the turn is taken, or another job goes first, it only notes that the job
 * waits. That is no try. Whoever frees the turn starts the first that waits.
 *
 * A job that is done or had all its tries never waits, or it would go first for
 * ever. After the last try this runs once more, only to log that the copy stopped.
 */
export const start = internalMutation({
  args: { ...job, tries: v.number() },
  returns: v.null(),
  handler: async (ctx, { jobId, tries }) => {
    const row = await ctx.db.get(jobId);
    const isDone = row && (await finishedFile(ctx, row.recordId));
    if (row?.tries !== tries || isDone || tries >= MAX_TRIES) {
      if (row?.waits && (isDone || row.tries >= MAX_TRIES)) {
        await ctx.db.patch(jobId, { waits: undefined });
      }
      if (row?.tries === tries && !isDone && isCopyStopped(row, Date.now())) {
        console.error("Signed copy stopped", jobId);
      }
      // It may have been started as the first that waits.
      await startWaiting(ctx);
      return null;
    }
    await ctx.db.patch(jobId, { waits: true });
    const isFirst = (await firstWaiting(ctx))?._id === jobId;
    const turn = isFirst ? await takeTurn(ctx) : undefined;
    if (turn === undefined) {
      await startWaiting(ctx);
      return null;
    }
    await ctx.db.patch(jobId, {
      tries: tries + 1,
      startedAt: Date.now(),
      problem: undefined,
      waits: undefined,
    });
    const isLast = tries + 1 === MAX_TRIES;
    const next = isLast ? TURN_LASTS : RETRY_AFTER[tries];
    if (next !== undefined) {
      await ctx.scheduler.runAfter(next, internal.signedCopies.start, {
        jobId,
        tries: tries + 1,
      });
    }
    const run = { jobId, turn };
    await ctx.scheduler.runAfter(0, internal.signedCopyPdf.make, run);
    return null;
  },
});

/** What the page says, from the record and the rows it names, which never
 * change. Never from the account, today's wording or whether signing is on. */
export const load = internalQuery({
  args: job,
  handler: async (ctx, { jobId }) => {
    const row = await ctx.db.get(jobId);
    const record = row && (await ctx.db.get(row.recordId));
    if (!record) return null;
    const version = await ctx.db.get(record.versionId);
    const signVersion = await ctx.db
      .query("signVersions")
      .withIndex("by_version", (q) => q.eq("versionId", record.versionId))
      .unique();
    const old = record.replaces && (await ctx.db.get(record.replaces));
    if (!version || !signVersion || (record.replaces && !old)) return null;
    if (!("sha256" in version.file)) return null;
    const { key, sha256, bytes } = version.file;
    const storageId = ctx.db.system.normalizeId("_storage", key);
    const facts = {
      ...record,
      recordId: record._id,
      title: version.title,
      editionLabel: signVersion.editionLabel,
      editionDate: signVersion.editionDate,
      replaces: old ? { recordId: old._id, signedAt: old.signedAt } : undefined,
    };
    return { facts, original: { storageId, sha256, bytes } };
  },
});

/** The turn of the try that saves something. Without it nothing is saved. */
const ownTurn = { turn: v.optional(v.number()) };

/** Adds the row that names the finished file, the only code that does. When the
 * try's turn is over or another try was first, the cleanup in uploads.ts removes
 * this file, and the log says why. */
export const keep = internalMutation({
  args: {
    ...job,
    ...ownTurn,
    storageId: v.id("_storage"),
    sha256: v.string(),
    bytes: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { jobId, turn, ...file }) => {
    const drop = (why: "turn over" | "not needed") => {
      console.error("Signed copy dropped", jobId, why);
      return null;
    };
    if (!(await hasTurn(ctx, turn))) return drop("turn over");
    const row = await ctx.db.get(jobId);
    if (!row || (await finishedFile(ctx, row.recordId))) {
      return drop("not needed");
    }
    const { recordId } = row;
    const madeAt = Date.now();
    await ctx.db.insert("signFiles", { recordId, ...file, madeAt });
    await ctx.db.patch(jobId, {
      doneAt: madeAt,
      problem: undefined,
      waits: undefined,
    });
    return null;
  },
});

/** Says why a try made no copy. */
export const note = internalMutation({
  args: { ...job, ...ownTurn, problem: signCopyProblem },
  returns: v.null(),
  handler: async (ctx, { jobId, turn, problem }) => {
    if (!(await hasTurn(ctx, turn))) return null;
    const row = await ctx.db.get(jobId);
    if (row && row.doneAt === undefined) await ctx.db.patch(jobId, { problem });
    return null;
  },
});

/** Gives a stopped copy a few more tries, the first at once or when it is its turn.
 * Says whether it did: any other job stays as it is, also one just started again. */
export async function giveMoreTries(
  ctx: MutationCtx,
  jobId: Id<"signCopyJobs">,
) {
  const row = await ctx.db.get(jobId);
  if (!row || !isCopyStopped(row, Date.now())) return false;
  const tries = MAX_TRIES - TRIES_AGAIN;
  await ctx.db.patch(jobId, { tries, problem: undefined });
  await ctx.scheduler.runAfter(0, internal.signedCopies.start, {
    jobId,
    tries,
  });
  return true;
}

/** For an opening of the copy: says on the job since when its file is wrong, or
 * that it is the right one. */
export async function saveFileFound(
  ctx: MutationCtx,
  recordId: Id<"signRecords">,
  right: boolean,
) {
  const row = await ctx.db
    .query("signCopyJobs")
    .withIndex("by_record", (q) => q.eq("recordId", recordId))
    .unique();
  if (!row || right === (row.wrongFileAt === undefined)) return;
  const jobId = row._id;
  const wrongFileAt = right ? undefined : Date.now();
  await ctx.db.patch(jobId, { wrongFileAt });
}

/** Every hour, starts the jobs that still have no copy and some tries left: first
 * those that never had a try, then those whose last try is longest ago. Each starts
 * on its own, so one that fails doesn't stop another. Whoever frees the turn starts
 * the ones that wait. In case nobody did, this starts the first. */
export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("signCopyJobs")
      .withIndex("by_done_started", (q) =>
        q.eq("doneAt", undefined).lte("startedAt", Date.now() - SWEEP_AFTER),
      )
      .filter((q) =>
        q.and(
          q.eq(q.field("waits"), undefined),
          q.lt(q.field("tries"), MAX_TRIES),
        ),
      )
      .take(SWEEP_ROWS);
    for (const { _id, tries } of rows) {
      await ctx.scheduler.runAfter(0, internal.signedCopies.start, {
        jobId: _id,
        tries,
      });
    }
    await startWaiting(ctx);
    return null;
  },
});
