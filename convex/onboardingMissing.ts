import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { type Access, mayGiveAnyone, requireAccess } from "./lib/access";
import { shownName } from "./lib/names";
import { workTypeValidator } from "./lib/onboarding";
import { canBeGiven, maySeeTasksOf } from "./lib/onboardingAssign";
import {
  giveDefaultList,
  missedOf,
  missedValidator,
  notGivenValidator,
} from "./lib/onboardingGiveList";
import { roleValidator } from "./lib/permissions";
import { mutation, query } from "./lib/server";

/**
 * What people miss of their default list, and giving them one such task
 * (docs/onboarding-default-list.md).
 */

/** Whose missing tasks a caller sees and gives: people below them (a developer:
 * anyone), their own with permission, and no account that is off. */
const mayGiveTo = (access: Access, person: Doc<"adminUsers">): boolean =>
  (person._id !== access.user._id || mayGiveAnyone(access)) &&
  maySeeTasksOf(access, person) &&
  canBeGiven(person);

/** Everybody who misses something that is on the list of their role and work type
 * today, by name. What they ever had as required isn't missing, in any state, nor
 * is a video they finished as optional. */
export const list = query({
  args: { token: v.string() },
  returns: v.array(
    v.object({
      userId: v.id("adminUsers"),
      name: v.string(),
      you: v.optional(v.literal(true)),
      /** Which list it is. The work type is the one that counts, so also when
       * none is saved on the account. */
      role: roleValidator,
      workType: workTypeValidator,
      /** In the order of the list. */
      tasks: v.array(missedValidator),
    }),
  ),
  handler: async (ctx, { token }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const everybody = await ctx.db.query("adminUsers").collect();
    const people = everybody.filter((person) => mayGiveTo(access, person));
    const missed = await missedOf(ctx, access, people);
    return missed
      .map(({ person, ...rest }) => ({
        ...{ userId: person._id, name: shownName(person) },
        ...(person._id === access.user._id && { you: true as const }),
        ...rest,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "en-US"));
  },
});

/** Gives somebody one task they miss of their default list, as the list would
 * have: required and without a date. A video they have open as optional becomes
 * required. What is on the list and what they had is
 * read again here, and a task that isn't missing is refused. That is why a
 * document to sign needs no password here: the list says who gets it.
 *
 * With anything in `notGiven`, the task couldn't be given now. That is an answer
 * and no error, which would undo that a video's files are asked for. */
export const giveNow = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    taskId: v.id("onboardingTasks"),
  },
  returns: v.object({ notGiven: v.array(notGivenValidator) }),
  handler: async (ctx, { token, userId, taskId }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const person = await ctx.db.get(userId);
    // The same for somebody who isn't there.
    if (!person || !mayGiveTo(access, person)) {
      throw new ConvexError("You do not have access to that.");
    }
    const { notGiven } = await giveDefaultList(ctx, access, userId, taskId);
    return { notGiven };
  },
});
