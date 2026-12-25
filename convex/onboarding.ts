import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server";
import { requireAccess } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { requireTask, requireTitle } from "./lib/onboardingCatalog";

/**
 * Required onboarding: what a manager may do to the list of tasks. Nothing here
 * takes or returns where a file is kept, its size or its fingerprint. Tasks and
 * versions are made in lib/onboardingCatalog.ts, by server code only.
 */

/** Only the name on the managers' list: versions and assignments stay as they
 * are. A document is signed under its title, so that one changes only with a
 * new version. */
export const renameTask = mutation({
  args: {
    token: v.string(),
    taskId: v.id("onboardingTasks"),
    title: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { token, taskId, title }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const task = await requireTask(ctx, taskId);
    if (task.kind !== "video") {
      throw new ConvexError(
        "A document's title changes only when a new version is published.",
      );
    }
    const after = requireTitle(title);
    if (after === task.title) return null;
    await ctx.db.patch(taskId, { title: after, updatedAt: Date.now() });
    await writeAudit(ctx, {
      actorId: access.user._id,
      action: "onboarding.task.updated",
      recordId: taskId,
      before: { title: task.title },
      after: { title: after },
    });
    return null;
  },
});

/** For good. Whoever has the task open still has to do it. */
export const retireTask = mutation({
  args: { token: v.string(), taskId: v.id("onboardingTasks") },
  returns: v.null(),
  handler: async (ctx, { token, taskId }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const task = await requireTask(ctx, taskId);
    if (!task.active) return null;
    await ctx.db.patch(taskId, { active: false, updatedAt: Date.now() });
    await writeAudit(ctx, {
      actorId: access.user._id,
      action: "onboarding.task.updated",
      recordId: taskId,
      before: { active: true },
      after: { active: false },
    });
    return null;
  },
});
