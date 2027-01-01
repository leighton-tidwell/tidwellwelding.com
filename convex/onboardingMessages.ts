import { v } from "convex/values";
import { requireAccess } from "./lib/access";
import { messageKindValidator } from "./lib/onboarding";
import {
  handleMessage,
  messageRowValidator,
  openMessages,
  removeMessageText,
  sendMessage,
} from "./lib/onboardingMessages";
import { mutation, query } from "./lib/server";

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

/** The messages that still have to be handled, never the caller's own. */
export const list = query({
  args: { token: v.string() },
  returns: v.object({
    messages: v.array(messageRowValidator),
    /** There are more than the 200 given. */
    more: v.boolean(),
  }),
  handler: async (ctx, { token }) =>
    openMessages(ctx, await requireAccess(ctx, token, "onboarding.manage")),
});

/** Takes a message off the list. It says nothing about the task, and there is no
 * undo. */
export const markHandled = mutation({
  args: { token: v.string(), messageId: v.id("onboardingMessages") },
  returns: v.null(),
  handler: async (ctx, { token, messageId }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    await handleMessage(ctx, access, messageId);
    return null;
  },
});

/** Removes what a message says, for good. The message stays, with who sent it
 * and when. Only for the account that decides about a refusal of that task
 * (`mayDecideAbout`). */
export const removeText = mutation({
  args: { token: v.string(), messageId: v.id("onboardingMessages") },
  returns: v.null(),
  handler: async (ctx, { token, messageId }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    await removeMessageText(ctx, access, messageId);
    return null;
  },
});
