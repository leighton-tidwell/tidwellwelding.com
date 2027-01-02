import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import {
  type ActionCtx,
  internalMutation,
  type MutationCtx,
} from "./lib/server";

/**
 * One turn for all the work that fills a lot of memory: the check of an uploaded
 * paper, the sample of one, for looking at it or publishing it, and a signature's
 * lasting copy. Only one
 * run at a time has it. The row in `paperTurns` holds the number of the last turn
 * and until when it is taken. Each turn has a number of its own, so a run whose
 * turn is over can't give back somebody else's or save anything.
 */

const MINUTE = 60 * 1000;
/** A turn nobody gave back is free after this long. An action in Node can go on
 * for 25 minutes, and its turn lasts this long from when it begins, so the turn is
 * never freed while the run still goes on. From
 * https://docs.convex.dev/production/state/limits, "Execution time", read
 * December 31, 2026. The convex package doesn't say it. */
export const TURN_LASTS = 30 * MINUTE;
/** How long a turn is kept for a run that hasn't begun. Its action may never start,
 * and then nobody gives the turn back. One that starts later finds its turn over
 * and does nothing, so this can be short. */
export const BEGINS_WITHIN = 2 * MINUTE;

export const TURN_TAKEN =
  "Only one document can be prepared at a time. Try again in a few minutes.";

/** Of the copies that are due and wait, the first to go: one that never had a
 * try, then the one whose last try is longest ago. So one that fails every time
 * goes behind the others. */
export const firstWaiting = (ctx: MutationCtx) =>
  ctx.db
    .query("signCopyJobs")
    .withIndex("by_waiting", (q) => q.eq("waits", true))
    .first();

type Row = { turn: number; takenUntil?: number } | null;
const isTaken = (row: Row) =>
  row?.takenUntil !== undefined && row.takenUntil > Date.now();

/** Until when a turn is taken that has this long from now. Plans its end too:
 * Convex always runs a planned mutation. */
async function fromNow(ctx: MutationCtx, turn: number, time: number) {
  const takenUntil = Date.now() + time;
  await ctx.scheduler.runAt(takenUntil, internal.paperTurn.expire, { turn });
  return takenUntil;
}

/** Takes the turn for a signed copy and gives its number, or nothing while it
 * is taken. The run has to `begin` soon. */
export async function takeTurn(ctx: MutationCtx): Promise<number | undefined> {
  const row = await ctx.db.query("paperTurns").first();
  if (isTaken(row)) return;
  const turn = (row?.turn ?? 0) + 1;
  const taken = { turn, takenUntil: await fromNow(ctx, turn, BEGINS_WITHIN) };
  if (row) await ctx.db.patch(row._id, taken);
  else await ctx.db.insert("paperTurns", taken);
  return turn;
}

/** Takes the turn for somebody who uploads, looks at or publishes a paper, once
 * they may. Refuses while it is taken and while a signed copy waits for it, so that
 * looking again and again can't keep a copy waiting. The error undoes what the
 * caller counted. */
export async function takeTurnNow(ctx: MutationCtx): Promise<number> {
  const turn = (await firstWaiting(ctx)) ? undefined : await takeTurn(ctx);
  if (turn === undefined) throw new ConvexError(TURN_TAKEN);
  return turn;
}

/** Starts the waiting copy that goes first, if the turn is free. */
export async function startWaiting(ctx: MutationCtx) {
  if (isTaken(await ctx.db.query("paperTurns").first())) return;
  const next = await firstWaiting(ctx);
  if (!next) return;
  await ctx.scheduler.runAfter(0, internal.signedCopies.start, {
    jobId: next._id,
    tries: next.tries,
  });
}

/** Whether this turn is the one that is taken now. */
export async function hasTurn(ctx: MutationCtx, turn: number | undefined) {
  const row = await ctx.db.query("paperTurns").first();
  return row?.turn === turn && isTaken(row);
}

/** Frees the turn, if it is still this one, and starts the copy that waits. */
async function free(ctx: MutationCtx, turn: number) {
  const row = await ctx.db.query("paperTurns").first();
  if (row?.turn !== turn || row.takenUntil === undefined) return;
  await ctx.db.patch(row._id, { takenUntil: undefined });
  await startWaiting(ctx);
}

const args = { turn: v.number() };

/** For a run, just before its work: whether the turn is still its own. If so, it
 * has the turn's full time from now. */
export const begin = internalMutation({
  args,
  returns: v.boolean(),
  handler: async (ctx, { turn }) => {
    const row = await ctx.db.query("paperTurns").first();
    if (row?.turn !== turn || !isTaken(row)) return false;
    const takenUntil = await fromNow(ctx, turn, TURN_LASTS);
    await ctx.db.patch(row._id, { takenUntil });
    return true;
  },
});

/** Gives the turn back, and says whether it was still this one. If not, it does
 * nothing. */
export const end = internalMutation({
  args,
  returns: v.boolean(),
  handler: async (ctx, { turn }) => {
    const isOwn = await hasTurn(ctx, turn);
    await free(ctx, turn);
    return isOwn;
  },
});

/** Frees a turn that its run never gave back, unless the run began since. */
export const expire = internalMutation({
  args,
  returns: v.null(),
  handler: async (ctx, { turn }) => {
    if (!(await hasTurn(ctx, turn))) await free(ctx, turn);
    return null;
  },
});

/**
 * Does the work of the run that has this turn, then gives the turn back, also
 * after an error. Gives nothing when the turn wasn't its own from beginning to
 * end. Only for the action that does the work itself: one that waits for it can't
 * know whether it still goes on.
 */
export async function duringTurn<Result>(
  ctx: ActionCtx,
  turn: number | undefined,
  work: () => Promise<Result>,
): Promise<{ result: Result } | undefined> {
  if (turn === undefined) return;
  if (!(await ctx.runMutation(internal.paperTurn.begin, { turn }))) return;
  let result: Result;
  try {
    result = await work();
  } catch (error) {
    await ctx.runMutation(internal.paperTurn.end, { turn });
    throw error;
  }
  const isOwn = await ctx.runMutation(internal.paperTurn.end, { turn });
  return isOwn ? { result } : undefined;
}
