import { type Infer, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { saveResourceTask } from "./lib/onboardingCatalog";
import { internalMutation, internalQuery, type QueryCtx } from "./lib/server";

const countsValidator = v.object({
  /** From `missing`: how many `makeMissing` would make. */
  made: v.number(),
  /** Has a task, retired or not. */
  alreadyThere: v.number(),
  skipped: v.object({ notVideo: v.number(), noFile: v.number() }),
});

/** The videos in Resources without a task, and how many there are of each kind. */
async function findMissing(ctx: QueryCtx) {
  const ids: Id<"resources">[] = [];
  let alreadyThere = 0;
  const skipped = { notVideo: 0, noFile: 0 };
  // There are few, so all are read.
  for (const { _id, kind, file } of await ctx.db.query("resources").collect()) {
    if (kind !== "video") {
      skipped.notVideo++;
      continue;
    }
    const task = await ctx.db
      .query("onboardingTasks")
      .withIndex("by_resource", (q) => q.eq("resourceId", _id))
      .first();
    if (task) alreadyThere++;
    else if (!file) skipped.noFile++;
    else ids.push(_id);
  }
  const counts: Infer<typeof countsValidator> = {
    made: ids.length,
    alreadyThere,
    skipped,
  };
  return { ids, counts };
}

/** What `makeMissing` would do now. Changes nothing. */
export const missing = internalQuery({
  args: {},
  returns: countsValidator,
  handler: async (ctx) => (await findMissing(ctx)).counts,
});

/**
 * Makes the task of each video that was in Resources before tasks existed. Run
 * by hand, once. A video with a task is left alone, even when a save would give
 * it a new version, so a second run changes nothing.
 */
export const makeMissing = internalMutation({
  args: {},
  returns: countsValidator,
  handler: async (ctx) => {
    const { ids, counts } = await findMissing(ctx);
    for (const id of ids) await saveResourceTask(ctx, null, id);
    return counts;
  },
});
