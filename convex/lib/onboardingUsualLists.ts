import { type Infer, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  documentFits,
  newestReplacement,
  taskKindValidator,
  type WorkType,
  workTypeValidator,
} from "./onboarding";
import { isInUse, requireTask } from "./onboardingCatalog";
import { type Actor, assignableRoles, roleValidator } from "./permissions";

/**
 * The usual lists: what a new person gets, for each role and work type.
 */

type Ctx = Pick<QueryCtx, "db">;

const entryValidator = v.object({
  taskId: v.id("onboardingTasks"),
  title: v.string(),
  kind: taskKindValidator,
  /** False: retired (`isInUse`), so it is skipped when the list is given out. */
  active: v.boolean(),
  /** The newest document in its place, also when it can't be offered. */
  replacement: v.union(
    v.object({
      taskId: v.id("onboardingTasks"),
      title: v.string(),
      active: v.boolean(),
      /** Whether it is for the people of this list. It can be on it already. */
      fits: v.boolean(),
    }),
    v.null(),
  ),
});

export const usualListValidator = v.object({
  role: roleValidator,
  workType: workTypeValidator,
  /** In the order they are given out. */
  entries: v.array(entryValidator),
});
type UsualList = Infer<typeof usualListValidator>;

async function replacementOn(
  ctx: Ctx,
  task: Doc<"onboardingTasks">,
  workType: WorkType,
): Promise<UsualList["entries"][number]["replacement"]> {
  const newest = await newestReplacement(ctx, task);
  if (!newest) return null;
  const { _id, title, active, currentVersion } = newest;
  if (!currentVersion) throw new Error(`No version for task ${_id}`);
  const { fits } = await documentFits(ctx, currentVersion, workType);
  return { taskId: _id, title, active, fits };
}

async function entryOn(
  ctx: Ctx,
  taskId: Id<"onboardingTasks">,
  workType: WorkType,
): Promise<UsualList["entries"][number]> {
  const task = await requireTask(ctx, taskId);
  return {
    taskId,
    title: task.title,
    kind: task.kind,
    active: await isInUse(ctx, task),
    replacement: await replacementOn(ctx, task, workType),
  };
}

/** The lists this person may change, empty ones too, and no sign of the others.
 * It doesn't check `onboarding.manage`: the caller does. */
export async function readUsualLists(
  ctx: Ctx,
  actor: Actor,
): Promise<UsualList[]> {
  const workTypes = workTypeValidator.members.map(({ value }) => value);
  const wanted = assignableRoles(actor).flatMap((role) =>
    workTypes.map((workType) => ({ role, workType })),
  );
  return await Promise.all(
    wanted.map(async ({ role, workType }) => {
      const row = await ctx.db
        .query("onboardingDefaults")
        .withIndex("by_role_type", (q) =>
          q.eq("role", role).eq("workType", workType),
        )
        .unique();
      const taskIds = row?.taskIds ?? [];
      const entries = await Promise.all(
        taskIds.map((taskId) => entryOn(ctx, taskId, workType)),
      );
      return { role, workType, entries };
    }),
  );
}
