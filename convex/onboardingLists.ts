import { v } from "convex/values";
import { requireAccess } from "./lib/access";
import {
  listToSaveValidator,
  saveUsualLists,
} from "./lib/onboardingUsualLists";
import { mutation } from "./lib/server";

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
