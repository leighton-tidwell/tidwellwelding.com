import { v } from "convex/values";
import { requireAccess } from "./lib/access";
import { shownName } from "./lib/names";
import { assignPaper } from "./lib/onboardingAssign";
import { mutation } from "./lib/server";

/** Giving somebody a document to sign. The rules are in lib/paperTrial.ts. */

const given = v.object({
  result: v.literal("given"),
  /** Whose account got it. `createdAt` is when the account was made. */
  name: v.string(),
  email: v.string(),
  createdAt: v.number(),
  invitedBy: v.union(
    v.object({ name: v.string() }),
    v.literal("commandLine"),
    v.literal("notKnown"),
  ),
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
    given,
    v.object({ result: v.literal("wrong") }),
    v.object({ result: v.literal("limited"), retryAt: v.number() }),
  ),
  handler: async (ctx, { token, userId, taskId, password }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const answer = await assignPaper(ctx, access, userId, taskId, password);
    if (answer.result !== "given") return answer;
    const { invitedBy } = answer;
    if (typeof invitedBy === "string") return { ...answer, invitedBy };
    const inviter = await ctx.db.get(invitedBy.userId);
    return {
      ...answer,
      invitedBy: inviter ? { name: shownName(inviter) } : ("notKnown" as const),
    };
  },
});
