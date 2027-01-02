"use node";

import { type ObjectType, v } from "convex/values";
import { sha256Hex } from "../src/lib/signed-pdf/finish-signed-pdf";
import { cleanUpload, RULES_VERSION } from "../src/lib/signed-pdf/upload-rules";
import { internal } from "./_generated/api";
import { type ActionCtx, internalAction } from "./lib/server";
import { signPaperWords } from "./lib/signPapers";
import { duringTurn } from "./paperTurn";
import { type Answer, answer } from "./paperUpload";
import { readStored } from "./signedCopyPdf";

const args = {
  token: v.string(),
  attempt: v.string(),
  file: v.bytes(),
  words: signPaperWords,
  changes: v.optional(v.string()),
  wordsSha256: v.optional(v.string()),
  turn: v.number(),
};
type Sent = ObjectType<typeof args>;

async function cleanAndSave(
  ctx: ActionCtx,
  { file, ...sent }: Sent,
): Promise<Answer> {
  const original = new Uint8Array(file);
  const made = await cleanUpload(original, "sign");
  if ("problems" in made) return { result: "refused", ...made };

  const { sha256, pages } = made;
  const bytes = made.bytes.length;
  const storageId = await ctx.storage.store(
    new Blob([made.bytes], { type: "application/pdf" }),
  );
  try {
    const stored = await readStored(ctx, storageId, { sha256, bytes });
    if (typeof stored === "string") return { result: "notChecked" };
    const rawSha256 = await sha256Hex(original);
    return await ctx.runMutation(internal.paperUpload.save, {
      ...sent,
      ...{ storageId, sha256, bytes, pages, rawSha256 },
      rulesVersion: RULES_VERSION,
    });
  } finally {
    // Only if no draft has it, so also when the answer got lost.
    await ctx.runMutation(internal.uploads.discardFiles, {
      storageIds: [storageId],
    });
  }
}

/** Cleans and checks an uploaded paper, and saves its draft. Only for `upload`
 * (convex/paperUpload.ts). The file as it was sent is stored nowhere. Node, for
 * the same reason as the signed copy (convex/signedCopyPdf.ts). */
export const clean = internalAction({
  args,
  returns: answer,
  handler: async (ctx, sent): Promise<Answer> => {
    const done = await duringTurn(ctx, sent.turn, () =>
      cleanAndSave(ctx, sent),
    );
    return done?.result ?? { result: "notChecked" };
  },
});
