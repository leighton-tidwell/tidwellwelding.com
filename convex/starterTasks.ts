import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { audienceValidator } from "./lib/onboarding";
import { isInUse, requireTask } from "./lib/onboardingCatalog";
import { lockIsOn } from "./lib/onboardingLock";
import { isWithdrawn } from "./lib/paperJobs";
import { internalMutation } from "./lib/server";
import { signingIsOn, w9IsOn } from "./lib/signSwitches";
import {
  type Behind,
  isCovered,
  missingToday,
  type StarterKey,
  starterKeyValidator,
  starterMisfit,
  tasksBehind,
} from "./lib/starterTasks";

type Ctx = Pick<QueryCtx, "db">;
type Row = Pick<Doc<"onboardingStarterTasks">, "key" | "taskId">;

const audience = v.union(audienceValidator, v.null());
const edition = v.union(v.string(), v.null());

/** What a person can know a task by. */
const shownValidator = v.object({
  taskId: v.id("onboardingTasks"),
  title: v.string(),
  /** `null` for a video. */
  audience,
  /** As printed on the current version of a document. `null` for a video, and
   * for the W-9, which has none stored. */
  edition,
  /** The video in Resources. */
  resource: v.union(
    v.object({ resourceId: v.id("resources"), name: v.string() }),
    v.null(),
  ),
});

async function shownOf(ctx: Ctx, task: Doc<"onboardingTasks">) {
  const { _id, title, currentVersion, resourceId } = task;
  const signVersion =
    currentVersion &&
    (await ctx.db
      .query("signVersions")
      .withIndex("by_version", (q) => q.eq("versionId", currentVersion))
      .unique());
  const resource = resourceId ? await ctx.db.get(resourceId) : null;
  return {
    taskId: _id,
    title,
    audience: task.audience ?? null,
    edition: signVersion?.editionLabel ?? null,
    resource: resource && { resourceId: resource._id, name: resource.name },
  };
}

/** Whether the current version of a document was withdrawn. */
async function isPaperWithdrawn(
  ctx: Ctx,
  { currentVersion }: Doc<"onboardingTasks">,
): Promise<boolean> {
  const version = currentVersion && (await ctx.db.get(currentVersion));
  return version ? await isWithdrawn(ctx, version.file) : false;
}

async function behindOf(ctx: Ctx, rows: Row[]): Promise<Behind> {
  const tasks = await Promise.all(
    rows.map(async ({ taskId }) => {
      const task = await ctx.db.get(taskId);
      return task && { ...task, active: await isInUse(ctx, task) };
    }),
  );
  return tasksBehind(
    rows,
    tasks.filter((task) => task !== null),
  );
}

/** How many covered people have the key today and wouldn't after the change. */
async function countNewlyMissing(
  ctx: Ctx,
  key: StarterKey,
  before: Row[],
  after: Row[],
): Promise<number> {
  const now = { signingOn: await signingIsOn(ctx), w9On: await w9IsOn(ctx) };
  const [old, next] = [await behindOf(ctx, before), await behindOf(ctx, after)];
  let count = 0;
  for (const person of await ctx.db.query("adminUsers").collect()) {
    if (!isCovered(person)) continue;
    const given = await ctx.db
      .query("onboardingAssignments")
      .withIndex("by_user_state", (q) => q.eq("userId", person._id))
      .collect();
    const misses = (behind: Behind) =>
      missingToday(person, behind, given, now).includes(key);
    if (misses(next) && !misses(old)) count += 1;
  }
  return count;
}

/**
 * Sets the task behind one starter key, or clears the key when `task` is null.
 * Either one also repairs a key that has two rows. Run by hand. Without
 * `save: true` it only says what it would change. It gives nobody a task, and
 * changes no task and nothing that was given.
 */
export const setTask = internalMutation({
  args: {
    key: starterKeyValidator,
    task: v.union(
      v.object({
        taskId: v.id("onboardingTasks"),
        // What it should be, `null` for none. Refused when the stored task says
        // something else. All three are needed to save.
        title: v.optional(v.string()),
        audience: v.optional(audience),
        edition: v.optional(edition),
      }),
      v.null(),
    ),
    save: v.optional(v.boolean()),
  },
  returns: v.object({
    /** What the key has before this: more than one is a mistake. The title is
     * `null` when the task doesn't exist. */
    before: v.array(
      v.object({
        taskId: v.id("onboardingTasks"),
        title: v.union(v.string(), v.null()),
      }),
    ),
    after: v.union(shownValidator, v.null()),
    lockOn: v.boolean(),
    /** Covered people who have the key today and wouldn't after this. */
    newlyMissing: v.number(),
    result: v.union(
      v.literal("nothing to change"),
      v.literal("would change, nothing saved"),
      v.literal("would be refused, nothing saved"),
      v.literal("saved"),
    ),
  }),
  handler: async (ctx, { key, task: expected, save }) => {
    // One for each key, so all are read.
    const all = await ctx.db.query("onboardingStarterTasks").collect();
    const rows = all.filter((row) => row.key === key);
    const others = all.filter((row) => row.key !== key);

    let after = null;
    if (expected) {
      const task = await requireTask(ctx, expected.taskId);
      const misfit = starterMisfit(key, task);
      if (misfit) throw new ConvexError(`${task.title} ${misfit}.`);
      const other = others.find((row) => row.taskId === task._id);
      if (other) {
        throw new ConvexError(`${task.title} is already behind ${other.key}.`);
      }
      after = await shownOf(ctx, task);
      if (
        (task.kind === "sign" || task.kind === "acknowledge") &&
        after.edition === null
      ) {
        throw new ConvexError(`${task.title} has no edition.`);
      }
      if (await isPaperWithdrawn(ctx, task)) {
        throw new ConvexError(`${task.title} was withdrawn.`);
      }
      if (task.kind === "video" && !after.resource) {
        throw new ConvexError(`${task.title} has no video in Resources.`);
      }
      for (const field of ["title", "audience", "edition"] as const) {
        const said = expected[field];
        if (said === undefined && save === true) {
          throw new ConvexError(`Say the ${field} it should have.`);
        }
        if (said !== undefined && said !== after[field]) {
          throw new ConvexError(
            `The ${field} is ${JSON.stringify(after[field])}, not ${JSON.stringify(said)}.`,
          );
        }
      }
    }

    const taskId: Id<"onboardingTasks"> | undefined = after?.taskId;
    const next = taskId ? [...others, { key, taskId }] : others;
    const newlyMissing = await countNewlyMissing(ctx, key, all, next);
    const lockOn = await lockIsOn(ctx);
    const before = await Promise.all(
      rows.map(async (row) => ({
        taskId: row.taskId,
        title: (await ctx.db.get(row.taskId))?.title ?? null,
      })),
    );
    const answer = { before, after, lockOn, newlyMissing };

    const [first, ...extra] = rows;
    if (extra.length === 0 && first?.taskId === taskId) {
      return { ...answer, result: "nothing to change" as const };
    }
    const refused = lockOn && newlyMissing > 0;
    if (save !== true) {
      return {
        ...answer,
        result: refused
          ? ("would be refused, nothing saved" as const)
          : ("would change, nothing saved" as const),
      };
    }
    if (refused) {
      throw new ConvexError(
        `The lock is on, and ${newlyMissing} of the people here would miss ${key}. Give them the new task first.`,
      );
    }

    for (const row of rows) await ctx.db.delete(row._id);
    if (taskId) {
      const updatedAt = Date.now();
      await ctx.db.insert("onboardingStarterTasks", { key, taskId, updatedAt });
    }
    const recordId = taskId ?? first?.taskId;
    if (!recordId) throw new Error("Nothing to set and nothing to clear");
    await writeAudit(ctx, {
      action: `onboarding.starterTask.${taskId ? "set" : "clear"}`,
      recordId,
      before: first && { key, taskIds: rows.map((row) => row.taskId) },
      after: taskId && { key, taskIds: [taskId] },
      reason: "by hand",
    });
    return { ...answer, result: "saved" as const };
  },
});
