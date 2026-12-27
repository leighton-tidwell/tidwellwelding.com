import { ConvexError } from "convex/values";
import type { QueryCtx } from "../_generated/server";

/**
 * The owner's two switches: signing documents here, and W-9s. Both are off
 * unless the one row says true, and nothing writes that row yet. Apart from
 * signing.ts, so that onboarding.ts can ask too without importing it in a
 * circle.
 */

type Ctx = Pick<QueryCtx, "db">;

const switches = (ctx: Ctx) => ctx.db.query("signSettings").unique();

export async function signingIsOn(ctx: Ctx): Promise<boolean> {
  return (await switches(ctx))?.signingOn === true;
}

/** The W-9 switch alone. It says nothing about signing. */
export async function w9IsOn(ctx: Ctx): Promise<boolean> {
  return (await switches(ctx))?.w9On === true;
}

/** Whether a W-9 can be signed now: both switches are on. Bringing the W-9 task
 * into use, giving it and finishing it ask this, in the same mutation that acts
 * on the answer. */
export async function w9CanBeSigned(ctx: Ctx): Promise<boolean> {
  return (await signingIsOn(ctx)) && (await w9IsOn(ctx));
}

export async function requireW9CanBeSigned(
  ctx: Ctx,
  refusal = "W-9s can't be signed right now. Tell the owner.",
): Promise<void> {
  if (!(await w9CanBeSigned(ctx))) throw new ConvexError(refusal);
}
