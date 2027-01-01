import { type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { requireAccess } from "./lib/access";
import { shownName } from "./lib/names";
import { query } from "./lib/server";

/** Who published a document to sign, and who stopped using it. */

type Ctx = Pick<QueryCtx, "db">;

export const doneValidator = v.object({
  /** Their name, never their email. `null` when the account is gone. */
  by: v.union(v.string(), v.null()),
  at: v.number(),
});
type Done = Infer<typeof doneValidator>;

export async function done(
  ctx: Ctx,
  userId: Id<"adminUsers"> | undefined,
  at: number,
): Promise<Done> {
  const user = userId && (await ctx.db.get(userId));
  return { by: user ? shownName(user) : null, at };
}

/** From the version people are given now, so a new edition counts anew. */
export async function publishedOf(
  ctx: Ctx,
  { currentVersion }: Doc<"onboardingTasks">,
) {
  const version = currentVersion && (await ctx.db.get(currentVersion));
  return version ? done(ctx, version.createdBy, version.createdAt) : null;
}

/** From the newest line in the audit log that says so. A task that was replaced
 * or renamed after that has newer lines, and those don't count. */
export async function stoppedOf(
  ctx: Ctx,
  { _id, active }: Doc<"onboardingTasks">,
) {
  if (active) return null;
  const row = await ctx.db
    .query("auditLog")
    .withIndex("by_record", (q) => q.eq("recordId", _id))
    .order("desc")
    .filter((q) =>
      q.and(
        q.eq(q.field("action"), "onboarding.task.updated"),
        q.eq(q.field("after.active"), false),
      ),
    )
    .first();
  return row && done(ctx, row.actorId, row.at);
}

/** Every document to sign, archived ones too. */
export const list = query({
  args: { token: v.string() },
  returns: v.array(
    v.object({
      taskId: v.id("onboardingTasks"),
      published: v.union(doneValidator, v.null()),
      /** `null` while it is in use, and when nothing says who stopped it. */
      stopped: v.union(doneValidator, v.null()),
    }),
  ),
  handler: async (ctx, { token }) => {
    await requireAccess(ctx, token, "onboarding.manage");
    const tasks = await ctx.db.query("onboardingTasks").collect();
    return Promise.all(
      tasks
        .filter(({ kind }) => kind === "sign")
        .map(async (task) => ({
          taskId: task._id,
          published: await publishedOf(ctx, task),
          stopped: await stoppedOf(ctx, task),
        })),
    );
  },
});
