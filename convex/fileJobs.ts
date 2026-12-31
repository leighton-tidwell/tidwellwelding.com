import { v } from "convex/values";
import { internal } from "./_generated/api";
import { endLate, endRead, startReads } from "./lib/fileAttempts";
import { filesAreRead } from "./lib/filesAreRead";
import { fileFailure, filePart } from "./lib/onboarding";
import { readFile } from "./lib/readFile";
import { internalAction, internalMutation } from "./lib/server";

const attemptFields = {
  versionId: v.id("onboardingVersions"),
  part: filePart,
  run: v.number(),
  attempt: v.number(),
};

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

/** Runs one attempt. If this throws, `startNext` ends the attempt at its end time. */
export const read = internalAction({
  args: { ...attemptFields, endsAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { endsAt, ...attempt }): Promise<null> => {
    const result = await readFile(ctx, attempt, endsAt);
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
