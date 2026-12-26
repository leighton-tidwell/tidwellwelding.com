import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { type MutationCtx, mutation } from "./_generated/server";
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

async function setActive(
  ctx: MutationCtx,
  token: string,
  taskId: Id<"onboardingTasks">,
  active: boolean,
): Promise<null> {
  const access = await requireAccess(ctx, token, "onboarding.manage");
  const task = await requireTask(ctx, taskId);
  if (task.active === active) return null;
  if (active && task.replacedBy) {
    const { title } = await requireTask(ctx, task.replacedBy);
    throw new ConvexError(`${task.title} was replaced by ${title}.`);
  }
  await ctx.db.patch(taskId, { active, updatedAt: Date.now() });
  await writeAudit(ctx, {
    actorId: access.user._id,
    action: "onboarding.task.updated",
    recordId: taskId,
    before: { active: task.active },
    after: { active },
  });
  return null;
}

/** Whoever has the task open still has to do it. */
export const retireTask = mutation({
  args: { token: v.string(), taskId: v.id("onboardingTasks") },
  returns: v.null(),
  handler: (ctx, { token, taskId }) => setActive(ctx, token, taskId, false),
});

/** Brings a retired task back. Without this, the next edition of a retired
 * document would need a new task, and an earlier refusal would be lost. One
 * that was replaced stays retired. */
export const unretireTask = mutation({
  args: { token: v.string(), taskId: v.id("onboardingTasks") },
  returns: v.null(),
  handler: (ctx, { token, taskId }) => setActive(ctx, token, taskId, true),
});
