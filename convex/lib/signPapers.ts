import { v } from "convex/values";
import {
  MAX_ORIGINAL_BYTES,
  UPLOAD_LIMITS,
} from "../../src/lib/signed-pdf/limits";

/**
 * Which papers may be loaded, by the SHA-256 of their files and of their words.
 * This repo is public, so there is no title and no wording here.
 */

export type SignPaper = {
  /** SHA-256 of the file as it was handed over. Never loaded. */
  original: string;
  /** SHA-256 of the cleaned file, the one that is loaded. */
  cleaned: string;
  /** Size of the cleaned file. */
  bytes: number;
  pages: number;
  /** SHA-256 of its words, as `wordsSha256` (paperWords.ts) makes it. */
  words: string;
};

/** Whether a signer says they received a document, or that they agree to it. */
export const signAct = v.union(v.literal("received"), v.literal("agreed"));

/** The words of a paper. They are sent with its file and kept with its draft. */
export const signPaperWords = v.object({
  title: v.string(),
  editionLabel: v.string(),
  /** The day printed on the document, "YYYY-MM-DD". */
  editionDate: v.string(),
  act: signAct,
  statement: v.string(),
  audience: v.literal("contractor"),
});

/** The live site's backend, the same as in `.env.production`. */
export const LIVE_URL = "https://resilient-mockingbird-325.convex.cloud";

/** 4 MiB, the most that can be signed. Only a test paper may be this big. */
export const MAX_PAPER_BYTES = MAX_ORIGINAL_BYTES;
/** As many as `cleanOriginal` takes. */
export const MAX_PAPER_PAGES = 150;
/** The most for the cleaned file of a real one, as for an uploaded one. */
export const MAX_REAL_PAPER_BYTES = UPLOAD_LIMITS.sign.bytes;
export const MAX_REAL_PAPER_PAGES = UPLOAD_LIMITS.sign.pages;

/** The real ones, for the live site only. */
export const REAL_PAPERS: readonly SignPaper[] = [
  {
    original:
      "03a8d8552cdfcadf86a3a014d47f71b86a89471546509b0e9d1bd042fabc577a",
    cleaned: "28ea9513bce8ec7be410f784448edcc0715cfa6af84871be76be67cb306b2663",
    bytes: 36_990,
    pages: 1,
    words: "01f9afd3c475b280963f6f61030b45b66b6af7c1e4954db01957f60e6eb59647",
  },
];

/** Test papers, for a local backend only. `testPaper` (convex/testPaper.setup.ts)
 * makes their files, and `testWords` their words, except for the local seed. */
export const TEST_PAPERS: readonly SignPaper[] = [
  {
    original:
      "2b2caabdb50ca6419787303c177f7de73edfd49a31a25ee54115f70c04a32cc8",
    cleaned: "963f77d8fb1915d7818a41a9e8e8568ed11d3801807982847e6af2415555b699",
    bytes: 419,
    pages: 2,
    words: "f49ecb34cde459da2ef58c02afad99384a7b333cd3c630c9d3dfc435975ea1db",
  },
  {
    original:
      "051723eecde8fe37c30b5634456af1c2669b7824bf19eda295fa0d5544a95f78",
    cleaned: "f7f13ecae03fc143b2293463120b02271b581085c4c46cc0d53dceea34587e06",
    bytes: 510,
    pages: 3,
    words: "f44e205c7abdefa61bd78ea054aca2f89a7a24fff94e5b8e49efb3ee11463590",
  },
  // As big as a paper may be.
  {
    original:
      "da3895d11b00d42436b79a8887ee0a47b338a6dac3fa02a6cc5080b2790a91c4",
    cleaned: "ac26d29fe12ef28daf706fff6b3bf1c6ef511a8a77fb5e4b9994ff74d51e43e6",
    bytes: 4_194_304,
    pages: 1,
    words: "788d19d383137274c45299784af230bdb7b54b0a811546b1d68849ea1d4f787b",
  },
  // local/demo-agreement.mjs
  {
    original:
      "3cbecfa7b6364cf99a3d7951036a1a668c833222b4c4c0c631744c2192667b4c",
    cleaned: "38974a70c6020320d773d6233dbb61948bdb1628b522160428edaafd4466d348",
    bytes: 797,
    pages: 1,
    words: "7fe7dc93781cfa89a8d7dd7d6a5d82683fcdc8970683870ffd1b9499f6d4ed23",
  },
];

export const isSha256 = (text: string) => /^[0-9a-f]{64}$/.test(text);

const isCount = (value: number, most: number) =>
  Number.isSafeInteger(value) && value > 0 && value <= most;

/** Whether both lists can be used. Each has its own limits for a file. No fingerprint
 * may be there twice: not in one entry, not in two, and not in both lists. */
export function areSoundLists(
  real: readonly SignPaper[],
  test: readonly SignPaper[],
): boolean {
  const papers = [...real, ...test];
  const fits = (list: readonly SignPaper[], size: number, most: number) =>
    list.every(
      ({ bytes, pages }) => isCount(bytes, size) && isCount(pages, most),
    );
  const prints = papers.flatMap(({ original, cleaned, words }) => [
    original,
    cleaned,
    words,
  ]);
  return (
    prints.every(isSha256) &&
    new Set(prints).size === prints.length &&
    fits(real, MAX_REAL_PAPER_BYTES, MAX_REAL_PAPER_PAGES) &&
    fits(test, MAX_PAPER_BYTES, MAX_PAPER_PAGES)
  );
}

/** How a try at loading a paper ended. Fixed words only: never a value that was
 * sent, or the text of an error. */
export const signLoadReason = v.union(
  // Accepted.
  v.literal("stored"),
  v.literal("already there"),
  v.literal("stored again"),
  // Refused.
  v.literal("unknown site"),
  v.literal("bad name"),
  v.literal("bad SHA-256"),
  v.literal("no owner"),
  v.literal("bad list"),
  v.literal("not on the list"),
  v.literal("withdrawn"),
  v.literal("published"),
  v.literal("bad day"),
  v.literal("bad words"),
  v.literal("other words"),
  v.literal("wrong size"),
  v.literal("wrong file"),
  v.literal("other draft"),
  v.literal("different"),
  v.literal("file gone"),
  v.literal("not stored"),
  v.literal("not readable"),
  v.literal("wrong pages"),
);

/** How a try at withdrawing one ended. Fixed words only here too. */
export const signWithdrawReason = v.union(
  // Accepted.
  v.literal("withdrawn"),
  v.literal("already withdrawn"),
  // Refused.
  v.literal("unknown site"),
  v.literal("bad name"),
  v.literal("bad SHA-256"),
  // Only in older rows: no owner is needed any more.
  v.literal("no owner"),
  v.literal("bad version"),
  v.literal("other file"),
  v.literal("version needed"),
  v.literal("not known"),
);

/** Who made the account of somebody who is given a document to sign: a person,
 * or the command line. `notKnown` when the audit log doesn't say. */
export const signInvitedBy = v.union(
  v.object({ userId: v.id("adminUsers") }),
  v.literal("commandLine"),
  v.literal("notKnown"),
);
