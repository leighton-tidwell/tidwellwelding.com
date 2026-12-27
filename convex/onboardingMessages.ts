import { v } from "convex/values";
import { messageKindValidator } from "./lib/onboarding";
import { sendMessage } from "./lib/onboardingMessages";
import { mutation } from "./lib/server";

/**
 * What people tell HR about their onboarding tasks. A message changes nothing
 * about the task itself, and no email or text goes out for one. The rules are in
 * lib/onboardingMessages.ts.
 */

/** Tells HR something about one of the caller's own open tasks. Needs no
 * permission and works while locked. */
export const send = mutation({
  args: {
    token: v.string(),
    assignmentId: v.id("onboardingAssignments"),
    /** `wontSign` is only for a document to acknowledge or sign. */
    kind: messageKindValidator,
    /** Required for a question. At most 500 characters. */
    text: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { token, assignmentId, kind, text }) => {
    await sendMessage(ctx, token, assignmentId, kind, text);
    return null;
  },
});
