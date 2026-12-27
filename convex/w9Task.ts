import { v } from "convex/values";
import { makeW9Task } from "./lib/onboardingCatalog";
import { internalMutation } from "./lib/server";

/**
 * Makes the one W-9 task, out of use. Run by hand, once, after the official
 * blank form is stored in the signing bucket, which isn't set up yet. If there
 * is one already, nothing changes and `made` is false.
 */
export const make = internalMutation({
  args: {
    /** Whose account the task is made under. */
    createdBy: v.id("adminUsers"),
    /** The stored blank form. */
    file: v.object({ key: v.string(), sha256: v.string(), bytes: v.number() }),
  },
  returns: v.object({ made: v.boolean(), taskId: v.id("onboardingTasks") }),
  handler: (ctx, { createdBy, file }) => makeW9Task(ctx, createdBy, file),
});
