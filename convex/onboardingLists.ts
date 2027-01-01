import { v } from "convex/values";
import { requireAccess } from "./lib/access";
import {
  fillMissingLists,
  listToSaveValidator,
  saveUsualLists,
} from "./lib/onboardingUsualLists";
import { internalMutation, mutation } from "./lib/server";

/** Saving the usual lists (docs/onboarding-save-lists.md). `onboarding.usualLists`
 * reads them. */
export const saveLists = mutation({
  args: { token: v.string(), lists: v.array(listToSaveValidator) },
  returns: v.null(),
  handler: async (ctx, { token, lists }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    await saveUsualLists(ctx, access, lists);
    return null;
  },
});

/** Last step of a deploy. Even a saved empty list is a choice to keep. */
export const fillMissing = internalMutation({
  args: {},
  returns: v.object({
    filled: v.number(),
    alreadyThere: v.number(),
    left: v.number(),
  }),
  handler: fillMissingLists,
});
