import { ConvexError } from "convex/values";
import type { QueryCtx } from "../_generated/server";
import { type Access, isAdminOwnerId, mayRunSigning } from "./access";

/** Which of the two accounts that run signing did something, as audit rows say
 * it. */
export type SigningRight = "signingOwner" | "signingDeveloper";

/** Refuses everybody but the two accounts that may run signing, with the answer
 * that tells nothing. Ask it before anything that has a reason of its own. */
export async function requireRunsSigning(
  ctx: Pick<QueryCtx, "db">,
  { user }: Pick<Access, "user">,
): Promise<SigningRight> {
  if (!(await mayRunSigning(ctx, user))) {
    throw new ConvexError("You do not have access to that.");
  }
  return isAdminOwnerId(user._id) ? "signingOwner" : "signingDeveloper";
}
