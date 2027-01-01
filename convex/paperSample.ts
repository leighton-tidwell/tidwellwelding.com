"use node";

import { ConvexError, type Infer, v } from "convex/values";
import {
  finishSignedPdf,
  sha256Hex,
} from "../src/lib/signed-pdf/finish-signed-pdf";
import {
  LAYOUT_VERSION,
  type SignatureFacts,
} from "../src/lib/signed-pdf/page-texts";
import { addSampleBand, SAMPLE_TEXT } from "../src/lib/signed-pdf/sample-band";
import { SignedPdfError } from "../src/lib/signed-pdf/signature-page";
import { currentWording } from "./lib/consent";
import { dayAt } from "./lib/paperWords";
import { type ActionCtx, internalAction } from "./lib/server";
import { signPaperWords } from "./lib/signPapers";
import { duringTurn, TURN_TAKEN } from "./paperTurn";

/** At the top of each signature page of the sample. */
const RECORD_ID = "SAMPLE-nobody-signed-this";
/** Always the same, so that the sample is too. */
const SAMPLE_TIME = Date.UTC(2026, 0, 2, 18);

const paper = v.object({
  storageId: v.id("_storage"),
  sha256: v.string(),
  bytes: v.number(),
  words: signPaperWords,
  /** Not needed here: `find` in paperLook.ts and `start` in
   * paperPublishing.ts give all of this. */
  wordsSha256: v.string(),
  /** The turn they took for it. Without one it makes nothing. */
  turn: v.optional(v.number()),
});
const made = v.union(
  v.object({
    file: v.bytes(),
    sample: v.bytes(),
    /** The wording in it. */
    consent: v.object({ version: v.string(), sha256: v.string() }),
  }),
  v.literal("changed"),
  /** The signature pages or the band can't go on this paper, now or later. */
  v.literal("noSample"),
);

/** The file and its sample, or why there is none. */
async function makeSample(
  ctx: ActionCtx,
  { storageId, sha256, bytes, words }: Infer<typeof paper>,
): Promise<Infer<typeof made>> {
  const stored = await ctx.storage.get(storageId);
  if (stored?.size !== bytes) return "changed";
  const file = await stored.arrayBuffer();
  if ((await sha256Hex(new Uint8Array(file))) !== sha256) return "changed";

  const { title, editionLabel, act, statement } = words;
  const editionDate = dayAt(words.editionDate);
  if (editionDate === undefined) throw new Error("Not a day");
  const { version, wording, sha256: wordingSha256 } = await currentWording();
  const facts: SignatureFacts = {
    recordId: RECORD_ID,
    ...{ title, editionLabel, editionDate, sha256, act, statement },
    consentWording: wording,
    consentVersion: version,
    typedName: SAMPLE_TEXT,
    accountName: SAMPLE_TEXT,
    accountEmail: SAMPLE_TEXT,
    releasedAt: SAMPLE_TIME,
    passwordCheckedAt: SAMPLE_TIME,
    signedAt: SAMPLE_TIME,
  };
  const copy = await finishSignedPdf(
    new Uint8Array(file),
    LAYOUT_VERSION,
    facts,
  ).catch((error) => {
    if (error instanceof SignedPdfError) return null;
    throw error;
  });
  const sample = copy && (await addSampleBand(copy).catch(() => null));
  if (!sample) return "noSample";
  return {
    ...{ file, sample: sample.buffer },
    consent: { version, sha256: wordingSha256 },
  };
}

/**
 * Reads a loaded paper from storage and makes the sample of its signed copy: the
 * same file with the signature pages a signer's copy gets, made by the same code,
 * and then a band above every page that says it is a sample. The same paper gives
 * the same sample every time, until that code or the wording to agree to changes.
 * Nothing is saved. Node, as in signedCopyPdf.ts.
 */
export const make = internalAction({
  args: paper,
  returns: made,
  handler: async (ctx, asked): Promise<Infer<typeof made>> => {
    const done = await duringTurn(ctx, asked.turn, () =>
      makeSample(ctx, asked),
    );
    if (!done) throw new ConvexError(TURN_TAKEN);
    return done.result;
  },
});
