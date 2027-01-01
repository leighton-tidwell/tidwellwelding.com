import { ConvexError } from "convex/values";
import type { QueryCtx } from "../_generated/server";

/**
 * The owner's switch for W-9s. It is off unless the one row says true, and
 * nothing writes that row yet.
 */

type Ctx = Pick<QueryCtx, "db">;

/** Whether a W-9 can be signed now. Giving the W-9 task, each step of signing one
 * and finishing the task ask this, in the same mutation that acts on the answer. */
export async function w9CanBeSigned(ctx: Ctx): Promise<boolean> {
  return (await ctx.db.query("signSettings").unique())?.w9On === true;
}

export async function requireW9CanBeSigned(
  ctx: Ctx,
  refusal = "W-9s can't be signed right now. Tell the owner.",
): Promise<void> {
  if (!(await w9CanBeSigned(ctx))) throw new ConvexError(refusal);
}
