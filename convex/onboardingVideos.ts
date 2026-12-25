import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import { finishAssignment, ownOpenAssignment } from "./lib/onboarding";

/**
 * Watching an assigned video. The player reports where it is, and the server
 * decides how much of that could really have played and when the video is
 * finished. This shows that enough real time went by, not that anybody was
 * paying attention.
 */

/** The most one report can add, however long ago the last one was. Three times
 * the 10 seconds a player is meant to leave between reports. */
const MAX_CREDIT_MS = 30_000;

/** Players disagree a little about where a video ends. A video is finished
 * this close to its end, and a report may be this far past it. */
const END_TOLERANCE_MS = 1_000;

/** How far past its limit a report may be and still count, as the limit. A
 * report that took longer to arrive than the next one makes an honest player
 * look this far ahead. */
const AHEAD_ALLOWANCE_MS = 5_000;

type Watch = Doc<"onboardingWatches">;

/** How far somebody must get. A very short video gets a smaller tolerance. */
const finishAt = (lengthMs: number) =>
  lengthMs - Math.min(END_TOLERANCE_MS, lengthMs / 10);

/** The furthest point a report can count as now: anything already earned, or
 * onwards from the last reported point for as long as has gone by. Counting
 * from that point, and not from the furthest, is what keeps watching a part
 * again from earning anything. */
function limitOf(watch: Watch, now: number): number {
  const sinceLast = Math.max(now - watch.reportedAt, 0);
  return Math.max(
    watch.furthestMs,
    watch.positionMs + Math.min(sinceLast, MAX_CREDIT_MS),
  );
}

const watchOf = (
  ctx: Pick<QueryCtx, "db">,
  assignmentId: Id<"onboardingAssignments">,
) =>
  ctx.db
    .query("onboardingWatches")
    .withIndex("by_assignment", (q) => q.eq("assignmentId", assignmentId))
    .unique();

const lengthRowOf = (
  ctx: Pick<QueryCtx, "db">,
  versionId: Id<"onboardingVersions">,
) =>
  ctx.db
    .query("onboardingVideoLengths")
    .withIndex("by_version", (q) => q.eq("versionId", versionId))
    .unique();

/** The measured length, or null. Never `onboardingVersions.seconds`, which a
 * browser made up. */
async function lengthOf(
  ctx: Pick<QueryCtx, "db">,
  versionId: Id<"onboardingVersions">,
): Promise<number | null> {
  return (await lengthRowOf(ctx, versionId))?.lengthMs ?? null;
}

/** Where to resume. More than the length can have been kept from before it was
 * measured. */
const resumeAt = (watch: Watch | null, lengthMs: number | null) =>
  Math.min(watch?.furthestMs ?? 0, lengthMs ?? Infinity);

const ownVideo = {
  token: v.string(),
  assignmentId: v.id("onboardingAssignments"),
};

/** `furthestMs` is where to resume, on any device. With no `lengthMs` the
 * video can't be finished yet. */
const progress = {
  furthestMs: v.number(),
  lengthMs: v.union(v.number(), v.null()),
};

/** The caller's own progress. `play` is the player that counts, or 0 for none.
 * It changes as soon as another tab, device or video starts. Once the video is
 * finished the task isn't open, so this throws: a screen that follows it has to
 * expect that. */
export const get = query({
  args: ownVideo,
  returns: v.object({ play: v.number(), ...progress }),
  handler: async (ctx, { token, assignmentId }) => {
    const { version } = await ownOpenAssignment(
      ctx,
      token,
      assignmentId,
      "video",
    );
    const watch = await watchOf(ctx, assignmentId);
    const lengthMs = await lengthOf(ctx, version._id);
    return {
      play: watch?.playing ? watch.play : 0,
      furthestMs: resumeAt(watch, lengthMs),
      lengthMs,
    };
  },
});

/** Makes the caller's player the only one that counts, from the furthest point.
 * The newest start wins over all their tabs, devices and other videos, so the
 * same time never counts twice; reports of the others are answered
 * "elsewhere". It earns nothing, and the time counts from now. */
export const start = mutation({
  args: ownVideo,
  returns: v.object({ play: v.number(), ...progress }),
  handler: async (ctx, { token, assignmentId }) => {
    const { assignment, version } = await ownOpenAssignment(
      ctx,
      token,
      assignmentId,
      "video",
    );
    const { userId } = assignment;
    const watch = await watchOf(ctx, assignmentId);
    // Of this video or another. Its time is never before that of the others.
    const last = await ctx.db
      .query("onboardingWatches")
      .withIndex("by_user_playing", (q) =>
        q.eq("userId", userId).eq("playing", true),
      )
      .unique();
    if (last) await ctx.db.patch(last._id, { playing: false });
    const lengthMs = await lengthOf(ctx, version._id);
    const play = (watch?.play ?? 0) + 1;
    const furthestMs = resumeAt(watch, lengthMs);
    const started = {
      playing: true,
      play,
      report: 0,
      positionMs: furthestMs,
      reportedAt: Math.max(Date.now(), last?.reportedAt ?? 0),
    };
    if (watch) {
      await ctx.db.patch(watch._id, started);
    } else {
      await ctx.db.insert("onboardingWatches", {
        assignmentId,
        userId,
        furthestMs,
        ...started,
      });
    }
    return { play, furthestMs, lengthMs };
  },
});

/**
 * Where the player is, in whole milliseconds, and no further than `lengthMs`
 * when there is one. `report` counts up from 1 in each play, so one that comes
 * twice or late is known. docs/admin-rbac-jobs.md says when a player reports.
 *
 * - "saved": it counts, as `limitMs` when it was up to 5 seconds past that.
 *   `finished` says whether that ended the task.
 * - "repeat": this report, or a later one, was here before.
 * - "elsewhere": another tab or device, or another of their videos, has
 *   started since. Start again to go on here.
 * - "ahead": more than 5 seconds past `limitMs`, the most that could have
 *   played.
 *
 * Only "saved" writes anything.
 */
export const report = mutation({
  args: {
    ...ownVideo,
    play: v.number(),
    report: v.number(),
    positionMs: v.number(),
  },
  returns: v.union(
    v.object({ state: v.literal("saved"), finished: v.boolean(), ...progress }),
    v.object({ state: v.literal("ahead"), limitMs: v.number(), ...progress }),
    v.object({
      state: v.union(v.literal("repeat"), v.literal("elsewhere")),
      ...progress,
    }),
  ),
  handler: async (ctx, args) => {
    const { access, assignment, version } = await ownOpenAssignment(
      ctx,
      args.token,
      args.assignmentId,
      "video",
    );
    // Also refuses NaN and infinity.
    if (
      ![args.play, args.report, args.positionMs].every(Number.isSafeInteger) ||
      args.play < 1 ||
      args.report < 1 ||
      args.positionMs < 0
    ) {
      throw new ConvexError("That is not a place in the video.");
    }
    const lengthMs = await lengthOf(ctx, version._id);
    if (lengthMs !== null && args.positionMs > lengthMs + END_TOLERANCE_MS) {
      throw new ConvexError("That is past the end of the video.");
    }

    const watch = await watchOf(ctx, assignment._id);
    const unchanged = { furthestMs: resumeAt(watch, lengthMs), lengthMs };
    if (!watch?.playing || watch.play !== args.play) {
      return { state: "elsewhere" as const, ...unchanged };
    }
    if (args.report <= watch.report) {
      return { state: "repeat" as const, ...unchanged };
    }
    const now = Date.now();
    const placeMs = Math.min(args.positionMs, lengthMs ?? Infinity);
    const limitMs = limitOf(watch, now);
    // Not saved as the limit however far it is: somebody could then jump far
    // ahead, pause there, and earn time from every report. A pause closer than
    // MAX_CREDIT_MS and this together still earns, no faster than playing.
    if (placeMs > limitMs + AHEAD_ALLOWANCE_MS) {
      return { state: "ahead" as const, limitMs, ...unchanged };
    }

    const positionMs = Math.min(placeMs, limitMs);
    const furthestMs = Math.max(watch.furthestMs, positionMs);
    await ctx.db.patch(watch._id, {
      report: args.report,
      positionMs,
      furthestMs,
      // Never back, so that no moment counts twice.
      reportedAt: Math.max(now, watch.reportedAt),
    });
    const finished = lengthMs !== null && furthestMs >= finishAt(lengthMs);
    if (finished) await finishAssignment(ctx, access, assignment, "video");
    return {
      state: "saved" as const,
      finished,
      furthestMs: Math.max(unchanged.furthestMs, positionMs),
      lengthMs,
    };
  },
});

/** Keeps the length the server measured from a version's own file. Nothing
 * calls it yet, so no video can be finished yet. The file never changes, so
 * its length can't either. */
export const setLength = internalMutation({
  args: { versionId: v.id("onboardingVersions"), lengthMs: v.number() },
  returns: v.null(),
  handler: async (ctx, { versionId, lengthMs }) => {
    if (!Number.isSafeInteger(lengthMs) || lengthMs <= 0) {
      throw new Error(`Not a length: ${lengthMs}`);
    }
    const version = await ctx.db.get(versionId);
    const task = version && (await ctx.db.get(version.taskId));
    if (task?.kind !== "video") throw new Error(`Not a video: ${versionId}`);
    const row = await lengthRowOf(ctx, versionId);
    if (row && row.lengthMs !== lengthMs) {
      throw new Error(`${versionId} already has another length`);
    }
    if (!row) {
      await ctx.db.insert("onboardingVideoLengths", {
        versionId,
        lengthMs,
        measuredAt: Date.now(),
      });
    }
    return null;
  },
});
