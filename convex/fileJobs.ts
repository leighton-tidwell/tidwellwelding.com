import { v } from "convex/values";
import { internal } from "./_generated/api";
import {
  endLate,
  endRead,
  putInLine,
  startOne,
  startReads,
} from "./lib/fileAttempts";
import { filesAreRead } from "./lib/filesAreRead";
import { fileFailure, filePart } from "./lib/onboarding";
import { taskOfResource } from "./lib/onboardingCatalog";
import { readFile } from "./lib/readFile";
import { internalAction, internalMutation } from "./lib/server";

const attemptFields = {
  versionId: v.id("onboardingVersions"),
  part: filePart,
  run: v.number(),
  attempt: v.number(),
};

/** Puts the files of all these versions in line and plans their starts.
 * `askToReadFiles` plans it, with who asked. It stops at the first file the limits
 * have no place for: that one and those after it stay as they were. */
export const lineUp = internalMutation({
  args: {
    versionIds: v.array(v.id("onboardingVersions")),
    askedBy: v.id("adminUsers"),
  },
  returns: v.null(),
  handler: async (ctx, { versionIds, askedBy }): Promise<null> => {
    if (!filesAreRead()) return null;
    // One start for all that are due at the same moment.
    const due = new Set<number>();
    all: for (const versionId of versionIds) {
      const version = await ctx.db.get(versionId);
      if (!version) continue;
      for (const part of ["file", "captions", "cover"] as const) {
        const at = await putInLine(ctx, askedBy, version, part);
        if (at === "full") break all;
        if (at !== null) due.add(at);
      }
    }
    for (const at of due) {
      await ctx.scheduler.runAt(at, internal.fileJobs.startNext, {});
    }
    return null;
  },
});

/** Ends the attempts that are past their end time and starts the reads that are due.
 * Planned for every moment a read can start: when a file is due, and when an attempt
 * ends. Runs every hour too (crons.ts). A call too many finds nothing to do. */
export const startNext = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    if (!filesAreRead()) return null;
    const moments = await endLate(ctx);
    for (const attempt of await startReads(ctx)) {
      await ctx.scheduler.runAfter(0, internal.fileJobs.read, attempt);
      moments.push(attempt.endsAt);
    }
    for (const at of new Set(moments)) {
      await ctx.scheduler.runAt(at, internal.fileJobs.startNext, {});
    }
    return null;
  },
});

/**
 * Reads one file of a video while reading is switched off. Run by hand, to see
 * whether a real read works. The switch is the only thing it passes over, and only
 * for this file: nothing else is started, and nothing tries again by itself. Counts
 * for the person who added the video. Says that it started, or why not.
 */
export const tryOne = internalMutation({
  args: { resourceId: v.id("resources"), part: filePart },
  returns: v.string(),
  handler: async (ctx, { resourceId, part }): Promise<string> => {
    if (filesAreRead()) return "Not started: reading is switched on.";
    const resource = await ctx.db.get(resourceId);
    if (resource?.kind !== "video") return "Not started: that is no video.";
    const task = await taskOfResource(ctx, resourceId);
    const version =
      task?.currentVersion && (await ctx.db.get(task.currentVersion));
    if (!version) return "Not started: the video has no task.";
    const one = await startOne(ctx, resource.createdBy, version, part);
    if (typeof one === "string") return `Not started: ${one}`;
    await ctx.scheduler.runAfter(0, internal.fileJobs.read, one);
    return `Started. It ends by ${new Date(one.endsAt).toISOString()}.`;
  },
});

/** Runs one attempt, and logs the reason when it gives no facts: the file's row has
 * it only after the last try. If this throws, the attempt ends at its end time:
 * `startNext` saves that, or the next `tryOne` while reading is switched off. */
export const read = internalAction({
  args: { ...attemptFields, endsAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { endsAt, ...attempt }): Promise<null> => {
    const result = await readFile(ctx, attempt, endsAt);
    if (!result) console.warn("A file wasn't read: refused");
    else if ("reason" in result) {
      console.warn(`A file wasn't read: ${result.reason}`);
    }
    await ctx.runMutation(internal.fileJobs.end, { ...attempt, result });
    return null;
  },
});

/** Saves what an attempt gave, and plans the reads that can start because of it. */
export const end = internalMutation({
  args: {
    ...attemptFields,
    result: v.union(
      v.null(),
      v.object({ reason: fileFailure }),
      v.object({
        etag: v.string(),
        size: v.number(),
        lengthMs: v.optional(v.number()),
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { result, ...attempt }): Promise<null> => {
    for (const at of await endRead(ctx, attempt, result)) {
      await ctx.scheduler.runAt(at, internal.fileJobs.startNext, {});
    }
    return null;
  },
});
