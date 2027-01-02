import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mayGiveAnyone, requireAccess } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { requireDueDay } from "./lib/dates";
import { shownName } from "./lib/names";
import { isRequired } from "./lib/onboarding";
import {
  notReadyValidator,
  planTasks,
  requireAccountOn,
  requireMayGive,
  requireNotToSign,
  requireOnce,
  requireTasksOf,
  savePlans,
  tasksToGive,
  videoToGiveValidator,
} from "./lib/onboardingAssign";
import { mutation } from "./lib/server";

/** Giving tasks to several people in one go, and the due date of a task somebody
 * has open (docs/onboarding-due-dates.md). */

export const MAX_PEOPLE = 25;
/** People times tasks. Each one costs 15 to 18 of the 4,096 database calls that
 * Convex lets one mutation make, so this uses less than half. */
export const MAX_PAIRS = 100;

const NOT_OWN_DATE = "You can't set your own due date.";

/** Runs one person's checks, and puts their name in front of a refusal. Only for
 * somebody the caller may see. */
async function named<Result>(
  person: Doc<"adminUsers">,
  check: () => Promise<Result>,
): Promise<Result> {
  try {
    return await check();
  } catch (error) {
    if (!(error instanceof ConvexError)) throw error;
    throw new ConvexError(`${shownName(person)}: ${error.data}`);
  }
}

/** Gives everybody in `userIds` all of the tasks by the rules of
 * `onboarding.assign`, or nobody anything. `dueOn` goes on everything given in
 * this call. The caller can be in the list with one only with
 * `onboarding.give.anyone`. What somebody has open
 * stays as it is, date too, and counts in `alreadyHad`. With `notReady`, the
 * videos that can't be required yet, nothing was given and `people` is empty. */
export const giveToPeople = mutation({
  args: {
    token: v.string(),
    userIds: v.array(v.id("adminUsers")),
    taskIds: v.array(v.id("onboardingTasks")),
    resources: v.optional(v.array(videoToGiveValidator)),
    dueOn: v.optional(v.string()),
  },
  returns: v.object({
    /** In the order of `userIds`. */
    people: v.array(
      v.object({
        userId: v.id("adminUsers"),
        given: v.number(),
        /** Open optional videos that are required now. */
        madeRequired: v.number(),
        alreadyHad: v.number(),
      }),
    ),
    notReady: v.optional(v.array(notReadyValidator)),
  }),
  handler: async (ctx, { token, userIds, taskIds, resources = [], dueOn }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    if (userIds.length === 0) {
      throw new ConvexError("Choose at least one person.");
    }
    if (userIds.length > MAX_PEOPLE) {
      throw new ConvexError(`Choose at most ${MAX_PEOPLE} people at a time.`);
    }
    if (new Set(userIds).size < userIds.length) {
      throw new ConvexError("A person is in the list twice.");
    }
    if (userIds.length * (taskIds.length + resources.length) > MAX_PAIRS) {
      throw new ConvexError(
        `That is more than ${MAX_PAIRS} tasks for everybody together. Choose fewer people or fewer tasks.`,
      );
    }
    const day =
      dueOn === undefined ? undefined : requireDueDay(dueOn, Date.now());

    // Everybody is seen before anything names one of them.
    const people: Doc<"adminUsers">[] = [];
    for (const userId of userIds) {
      people.push(await requireTasksOf(ctx, access, userId, "give"));
    }
    if (day && !mayGiveAnyone(access) && userIds.includes(access.user._id)) {
      throw new ConvexError(NOT_OWN_DATE);
    }
    for (const person of people) {
      await named(person, () => requireMayGive(ctx, access, person._id));
    }
    const asked = await tasksToGive(ctx, access, taskIds, resources);
    // Also when everybody has it open, which `planTasks` would skip.
    for (const { task } of asked) requireNotToSign(access, task);
    requireOnce(asked);
    const undated = day && asked.find(({ required }) => required === false);
    if (undated) {
      throw new ConvexError(
        `${undated.task.title} is optional, so it can't have a due date.`,
      );
    }
    const plans = [];
    for (const person of people) {
      const userId = person._id;
      const plan = await named(person, () =>
        planTasks(ctx, access, userId, asked, day),
      );
      plans.push({ userId, ...plan });
    }
    const notReady = await savePlans(ctx, access, plans);
    if (notReady.length > 0) return { people: [], notReady };
    return {
      people: plans.map(({ userId, fresh, optional }) => ({
        userId,
        given: fresh.length,
        madeRequired: optional.length,
        alreadyHad: asked.length - fresh.length - optional.length,
      })),
    };
  },
});

/** Sets, moves or, with null, removes the due date of an open required task of
 * somebody whose tasks the caller can see. Never their own, and not of a document
 * to sign. The same date again saves nothing. */
export const setDueDate = mutation({
  args: {
    token: v.string(),
    assignmentId: v.id("onboardingAssignments"),
    dueOn: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { token, assignmentId, dueOn }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const assignment = await ctx.db.get(assignmentId);
    if (!assignment) throw new ConvexError("You do not have access to that.");
    const { userId, taskId, versionId, kind, dueOn: before } = assignment;
    requireAccountOn(await requireTasksOf(ctx, access, userId));
    if (userId === access.user._id) {
      throw new ConvexError(NOT_OWN_DATE);
    }
    if (kind === "sign") {
      throw new ConvexError("A document to sign can't have a due date.");
    }
    if (assignment.state !== "open") {
      throw new ConvexError("That task has already ended.");
    }
    if (!isRequired(assignment)) {
      throw new ConvexError("Only a required task can have a due date.");
    }
    const day = dueOn?.trim();
    // Before the rule for days: the same one is fine after it has passed.
    if (day === before) return null;
    const after =
      day === undefined ? undefined : requireDueDay(day, Date.now());
    await ctx.db.patch(assignmentId, { dueOn: after });
    await writeAudit(ctx, {
      actorId: access.user._id,
      action: "onboarding.dueDate",
      targetId: userId,
      before: { dueOn: before ?? null },
      after: { assignmentId, taskId, versionId, dueOn: after ?? null },
    });
    return null;
  },
});
