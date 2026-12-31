import type { FunctionArgs } from "convex/server";
import { internal } from "../_generated/api";
import { randomHex, sha256Hex } from "../auth";
import type { ActionCtx } from "./server";

type Piece = Omit<FunctionArgs<typeof internal.fileReads.saveTicket>, "hash">;

/**
 * A ticket that opens one piece of a file once (docs/onboarding-video-files.md),
 * or why there is none. Only for an action, which keeps the ticket in memory and
 * sends it in one request header. Never put it in an address, a log, an error, a
 * row or the arguments of a function that is scheduled.
 *
 * It can also throw when many ask at the same moment. Nothing was saved then: wait
 * and ask again, as for "busy". Neither means that the file is bad.
 */
export async function makeTicket(
  ctx: Pick<ActionCtx, "runMutation">,
  piece: Piece,
): Promise<{ ticket: string } | "busy" | "refused"> {
  const ticket = randomHex(32);
  const hash = await sha256Hex(ticket);
  const answer: "saved" | "busy" | "refused" = await ctx.runMutation(
    internal.fileReads.saveTicket,
    { ...piece, hash },
  );
  return answer === "saved" ? { ticket } : answer;
}
