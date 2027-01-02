"use node";

import { type Infer, v } from "convex/values";
import {
  finishSignedPdf,
  sha256Hex,
} from "../src/lib/signed-pdf/finish-signed-pdf";
import { fingerprint, pageTexts } from "../src/lib/signed-pdf/page-texts";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction } from "./lib/server";
import { duringTurn } from "./paperTurn";
import type { signCopyProblem } from "./signedCopies";

/** The biggest file that can be opened (convex/papers.ts). */
export const MAX_COPY_BYTES = 15 * 1024 * 1024;

type CopyProblem = Infer<typeof signCopyProblem>;
type File = { sha256: string; bytes: number };
/** One try, with the turn that `start` took for it. */
type Try = { jobId: Id<"signCopyJobs">; turn?: number };

/** The stored file, if it is exactly this one. */
export async function readStored(
  ctx: ActionCtx,
  storageId: Id<"_storage">,
  { sha256, bytes }: File,
): Promise<Uint8Array<ArrayBuffer> | "missing" | "changed"> {
  const stored = await ctx.storage.get(storageId);
  if (!stored) return "missing";
  if (stored.size !== bytes) return "changed";
  const file = new Uint8Array(await stored.arrayBuffer());
  return (await sha256Hex(file)) === sha256 ? file : "changed";
}

/** Makes the copy and keeps it, or says why not. */
async function makeCopy(
  ctx: ActionCtx,
  { jobId, turn }: Try,
): Promise<CopyProblem | undefined> {
  const loaded = await ctx.runQuery(internal.signedCopies.load, { jobId });
  if (!loaded) return "rows missing";
  const { facts, original } = loaded;
  if (!original.storageId) return "original missing";
  if (original.sha256 !== facts.sha256) return "original changed";
  const file = await readStored(ctx, original.storageId, original);
  if (typeof file === "string") return `original ${file}`;
  if ((await fingerprint(pageTexts(facts))) !== facts.textsSha256) {
    return "texts changed";
  }

  const copy = await finishSignedPdf(file, facts.layoutVersion, facts);
  if (copy.byteLength > MAX_COPY_BYTES) return "too big";
  const made = { sha256: await sha256Hex(copy), bytes: copy.byteLength };
  const storageId = await ctx.storage.store(
    new Blob([copy], { type: "application/pdf" }),
  );
  if (typeof (await readStored(ctx, storageId, made)) === "string") {
    return "not stored";
  }
  await ctx.runMutation(internal.signedCopies.keep, {
    ...{ jobId, turn },
    storageId,
    ...made,
  });
}

/** Makes the copy, or saves and logs why there is none. */
async function tryOnce(ctx: ActionCtx, one: Try) {
  let problem: CopyProblem | undefined;
  try {
    problem = await makeCopy(ctx, one);
  } catch {
    // Never the error's own words: they could hold what was typed.
    problem = "not made";
  }
  if (problem) {
    console.error("No signed copy", one.jobId, problem);
    await ctx.runMutation(internal.signedCopies.note, { ...one, problem });
  }
}

/**
 * One try at the lasting copy of a signature: the document as it was, with the
 * signature pages after it. It is made only when the document's file and every
 * text are still what was signed. Node, because the original, the copy and the
 * font don't fit in the memory Convex's own runtime has.
 *
 * Without its turn it does nothing. Another try comes.
 */
export const make = internalAction({
  args: { jobId: v.id("signCopyJobs"), turn: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, one) => {
    await duringTurn(ctx, one.turn, () => tryOnce(ctx, one));
    return null;
  },
});
