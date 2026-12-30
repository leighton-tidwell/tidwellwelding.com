import { type Infer, v } from "convex/values";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import {
  designatedOwner,
  isName,
  isPublished,
  isWithdrawn,
  papersHere,
} from "./lib/paperJobs";
import {
  areWords,
  isPastDay,
  sentPaperWords,
  wordsSha256,
} from "./lib/paperWords";
import { internalMutation, type MutationCtx } from "./lib/server";
import {
  areSoundLists,
  isSha256,
  REAL_PAPERS,
  type SignPaper,
  type signLoadReason,
  TEST_PAPERS,
} from "./lib/signPapers";

type Reason = Infer<typeof signLoadReason>;
const ACCEPTED: readonly Reason[] = ["stored", "already there", "stored again"];

/** Reads a stored file back and says what is wrong with it, if anything. The PDF
 * reader only gets a file whose SHA-256 is the paper's. */
async function problemWith(
  ctx: MutationCtx,
  storageId: Id<"_storage">,
  paper: SignPaper,
): Promise<Reason | undefined> {
  const file = await (await ctx.storage.get(storageId))?.arrayBuffer();
  if (file?.byteLength !== paper.bytes) return "not stored";
  if ((await sha256Hex(file)) !== paper.cleaned) return "not stored";
  try {
    const pdf = await PDFDocument.load(file, {
      // Any other speed uses a timer, which a mutation doesn't have.
      parseSpeed: ParseSpeeds.Fastest,
      // Otherwise it writes to the log and goes on.
      throwOnInvalidObject: true,
      updateMetadata: false,
    });
    if (pdf.getPageCount() !== paper.pages) return "wrong pages";
  } catch {
    return "not readable";
  }
}

type Sent = {
  file: ArrayBuffer;
  sha256: string;
  words?: Infer<typeof sentPaperWords>;
  yesOn?: string;
  storeLostFileAgain?: boolean;
};

/** Checks everything, then stores the file and saves its draft. */
async function load(
  ctx: MutationCtx,
  { file, sha256, words, yesOn, storeLostFileAgain }: Sent,
  isNamed: boolean,
): Promise<Reason> {
  const list = papersHere();
  if (!list) return "unknown site";
  if (!isNamed) return "bad name";
  if (!isSha256(sha256)) return "bad SHA-256";
  const ownerId = await designatedOwner(ctx);
  if (!ownerId) return "no owner";
  if (!areSoundLists(REAL_PAPERS, TEST_PAPERS)) return "bad list";
  const paper = list.find(({ cleaned }) => cleaned === sha256);
  if (!paper) return "not on the list";
  if (await isWithdrawn(ctx, { sha256 })) return "withdrawn";
  if (await isPublished(ctx, sha256)) return "published";
  if (!yesOn || !isPastDay(yesOn)) return "bad day";
  if (!words || !areWords(words)) return "bad words";
  if ((await wordsSha256(words)) !== paper.words) return "other words";
  // No paper on a sound list is over the limit.
  if (file.byteLength !== paper.bytes) return "wrong size";
  if ((await sha256Hex(file)) !== paper.cleaned) return "wrong file";

  const draft = await ctx.db
    .query("signDrafts")
    .withIndex("by_sha256", (q) => q.eq("sha256", sha256))
    .unique();
  if (draft) {
    const { bytes, pages } = draft;
    const isSame =
      draft.ownerId === ownerId &&
      bytes === paper.bytes &&
      pages === paper.pages &&
      draft.yesOn === yesOn &&
      draft.words !== undefined &&
      (await wordsSha256(draft.words)) === paper.words;
    if (!isSame) return "other draft";
    // A file is lost only when storage doesn't know its ID. One that can't be
    // read ends the whole run with an error.
    if (await ctx.db.system.get(draft.storageId)) {
      const problem = await problemWith(ctx, draft.storageId, paper);
      return problem ? "different" : "already there";
    }
    if (!storeLostFileAgain) return "file gone";
  }

  const storageId = await ctx.storage.store(
    new Blob([file], { type: "application/pdf" }),
  );
  const problem = await problemWith(ctx, storageId, paper);
  if (problem) {
    await ctx.storage.delete(storageId);
    return problem;
  }
  if (draft) {
    await ctx.db.patch(draft._id, { storageId });
    return "stored again";
  }
  await ctx.db.insert("signDrafts", {
    storageId,
    sha256,
    bytes: paper.bytes,
    pages: paper.pages,
    ownerId,
    loadedAt: Date.now(),
    words,
    yesOn,
  });
  return "stored";
}

/**
 * Loads one paper as a draft, from the command line only. A refusal is an
 * answer, not an error, so that its record is saved. The answer says nothing
 * more than accepted or refused: the reason is in `signLoads`.
 */
export const loadPaper = internalMutation({
  args: {
    /** The cleaned file. */
    file: v.bytes(),
    /** Its SHA-256. */
    sha256: v.string(),
    /** Who is at the command line, as typed. */
    typedName: v.string(),
    /** What was approved with the file: its title, edition, date, act, statement
     * and audience. Refused when left out. */
    words: v.optional(sentPaperWords),
    /** The day of the owner's yes, "YYYY-MM-DD". Refused when left out. */
    yesOn: v.optional(v.string()),
    /** Only for a draft whose file storage no longer has. Off if left out. */
    storeLostFileAgain: v.optional(v.boolean()),
  },
  returns: v.union(v.literal("accepted"), v.literal("refused")),
  handler: async (ctx, { typedName, ...sent }) => {
    const isNamed = isName(typedName);
    const reason = await load(ctx, sent, isNamed);
    const result = ACCEPTED.includes(reason) ? "accepted" : "refused";
    await ctx.db.insert("signLoads", {
      at: Date.now(),
      by: "command line",
      ...(isNamed && { typedName }),
      ...(isSha256(sent.sha256) && { sha256: sent.sha256 }),
      result,
      reason,
    });
    return result;
  },
});
