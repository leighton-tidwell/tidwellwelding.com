import { ConvexError, type Infer, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { type Access, requireAccess, roleOf } from "./lib/access";
import { shownName } from "./lib/names";
import {
  audienceValidator,
  taskKindValidator,
  type WorkType,
  workTypeOf,
  workTypeValidator,
} from "./lib/onboarding";
import {
  CantGive,
  canBeGiven,
  cantGiveReason,
  maySeeTasksOf,
  requireGivableNow,
  requireMayGiveVideo,
  requireReady,
  seesTask,
} from "./lib/onboardingAssign";
import { roleValidator } from "./lib/permissions";
import { query } from "./lib/server";
import { MAX_PAIRS, MAX_PEOPLE } from "./onboardingGroups";

/** What the page for giving tasks offers (docs/onboarding-give-choices.md). It
 * asks the checks that `onboardingGroups.giveToPeople` runs, and has no rule of
 * its own about who can be given what. */

type Ctx = Pick<QueryCtx, "db">;
type Person = Doc<"adminUsers">;
type Task = Doc<"onboardingTasks">;
type Reason = Infer<typeof cantGiveReason>;

/** Whether this caller may give this person the task, if it is a video. */
function mayGiveVideo(access: Access, person: Person, task: Task): boolean {
  try {
    requireMayGiveVideo(access, person._id, task);
    return true;
  } catch (error) {
    if (error instanceof ConvexError) return false;
    throw error;
  }
}

/** Why this person can't be given the task as required now, or null. */
async function reasonNow(
  ctx: Ctx,
  person: Person,
  task: Task,
): Promise<Reason | null> {
  try {
    const versionId = await requireGivableNow(ctx, person, task);
    if (task.kind === "video") {
      const version = await ctx.db.get(versionId);
      if (!version) throw new Error(`No version ${versionId}`);
      await requireReady(ctx, task, version);
    }
    return null;
  } catch (error) {
    if (error instanceof CantGive) return error.reason;
    throw error;
  }
}

/** The task for the list, or null for one that doesn't belong on it. */
async function choiceOf(
  ctx: Ctx,
  access: Access,
  people: Person[],
  task: Task,
) {
  const { _id: taskId, title, kind } = task;
  if (kind === "sign" || !(await seesTask(ctx, access, task))) return null;
  const allowed = people.filter((one) => mayGiveVideo(access, one, task));
  // Of a person, `requireGivableNow` looks only at the work type that counts, so
  // one person of each is enough.
  const reasons = new Map<WorkType | undefined, Reason | null>();
  for (const person of allowed) {
    const workType = workTypeOf(person);
    if (reasons.has(workType)) continue;
    reasons.set(workType, await reasonNow(ctx, person, task));
  }
  const found = [...reasons.values()];
  if (found.length === 0 || found.includes("notInUse")) return null;
  const refused = people.filter(
    (one) =>
      !allowed.includes(one) || reasons.get(workTypeOf(one)) === "workType",
  );
  return {
    ...{ taskId, title, kind },
    audience: task.audience ?? null,
    reason: found.find((reason) => reason && reason !== "workType") ?? null,
    notFor: refused.map(({ _id }) => _id),
  };
}

/** What a row on the page shows of somebody. */
const looksOf = (one: Person) =>
  JSON.stringify([shownName(one), roleOf(one), one.workType]);

/** The people the caller may give tasks to, the caller too, and the tasks, with
 * what can't be given now. What one person had before isn't looked at. */
export const choices = query({
  args: { token: v.string() },
  returns: v.object({
    people: v.array(
      v.object({
        userId: v.id("adminUsers"),
        name: v.string(),
        role: v.union(roleValidator, v.null()),
        /** As saved. `null` when nobody has said. */
        workType: v.union(workTypeValidator, v.null()),
        /** Only when somebody else in `people` has the same name, role and work
         * type, and the caller may see accounts in People. */
        email: v.optional(v.string()),
      }),
    ),
    /** In use, and none to sign. Without the videos that the caller can't see,
     * or can give nobody in `people`. */
    tasks: v.array(
      v.object({
        taskId: v.id("onboardingTasks"),
        title: v.string(),
        kind: taskKindValidator,
        /** `null` for a video, and for a document that doesn't say. */
        audience: v.union(audienceValidator, v.null()),
        /** Why nobody can be given it now. Never `workType`: see `notFor`. */
        reason: v.union(cantGiveReason, v.null()),
        /** Who in `people` can't be given it: a document that doesn't fit their
         * work type, or a video and the caller. Empty for a document with a
         * `reason`. */
        notFor: v.array(v.id("adminUsers")),
      }),
    ),
    /** How many people one call of `giveToPeople` takes. */
    maxPeople: v.number(),
    /** The same for people times tasks. */
    maxPairs: v.number(),
  }),
  handler: async (ctx, { token }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const people = (await ctx.db.query("adminUsers").collect())
      .filter((one) => maySeeTasksOf(access, one) && canBeGiven(one))
      .sort((a, b) => shownName(a).localeCompare(shownName(b), "en-US"));
    const looks = people.map(looksOf);
    const needsEmail = (one: Person) =>
      access.permissions.has("users.read") &&
      looks.filter((other) => other === looksOf(one)).length > 1;
    const rows = await ctx.db.query("onboardingTasks").collect();
    rows.sort((a, b) => a.title.localeCompare(b.title, "en-US"));
    const tasks = await Promise.all(
      rows.map((task) => choiceOf(ctx, access, people, task)),
    );
    return {
      people: people.map((one) => ({
        userId: one._id,
        name: shownName(one),
        role: roleOf(one),
        workType: one.workType ?? null,
        ...(needsEmail(one) && { email: one.email }),
      })),
      tasks: tasks.filter((task) => task !== null),
      maxPeople: MAX_PEOPLE,
      maxPairs: MAX_PAIRS,
    };
  },
});
