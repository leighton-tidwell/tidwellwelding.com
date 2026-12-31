import { v } from "convex/values";
import type { QueryCtx } from "./_generated/server";
import { requireAccess } from "./lib/access";
import { shownName } from "./lib/names";
import { assignPaper, requirePaperPerson } from "./lib/onboardingAssign";
import { mutation, query } from "./lib/server";
import type { signInvitedBy } from "./lib/signPapers";

/** Giving somebody a document to sign. The rules are in lib/paperTrial.ts. */

/** Whose account it is. `createdAt` is when the account was made. */
const personFields = {
  name: v.string(),
  email: v.string(),
  createdAt: v.number(),
  invitedBy: v.union(
    v.object({ name: v.string() }),
    v.literal("commandLine"),
    v.literal("notKnown"),
  ),
};

/** The inviter by name instead of by id. One whose account is gone isn't known. */
async function shownInviter(
  ctx: Pick<QueryCtx, "db">,
  invitedBy: typeof signInvitedBy.type,
) {
  if (typeof invitedBy === "string") return invitedBy;
  const inviter = await ctx.db.get(invitedBy.userId);
  return inviter ? { name: shownName(inviter) } : ("notKnown" as const);
}

/** Whose account would get the document, to check before giving it. Only for
 * the two accounts that run signing, and only about somebody who can have one. */
export const person = query({
  args: { token: v.string(), userId: v.id("adminUsers") },
  returns: v.object(personFields),
  handler: async (ctx, { token, userId }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const found = await requirePaperPerson(ctx, access, userId);
    const { email, createdAt } = found.person;
    return {
      name: shownName(found.person),
      email,
      createdAt,
      invitedBy: await shownInviter(ctx, found.invitedBy),
    };
  },
});

/** `password` is the caller's own. A wrong one and a limit are answers, not
 * errors, because an error would undo the count of tries. */
export const give = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    taskId: v.id("onboardingTasks"),
    password: v.string(),
  },
  returns: v.union(
    v.object({ result: v.literal("given"), ...personFields }),
    v.object({ result: v.literal("wrong") }),
    v.object({ result: v.literal("limited"), retryAt: v.number() }),
  ),
  handler: async (ctx, { token, userId, taskId, password }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const answer = await assignPaper(ctx, access, userId, taskId, password);
    if (answer.result !== "given") return answer;
    return { ...answer, invitedBy: await shownInviter(ctx, answer.invitedBy) };
  },
});
