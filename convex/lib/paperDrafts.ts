import { UPLOAD_LIMITS } from "../../src/lib/signed-pdf/limits";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  isKnownSite,
  isPublished,
  isWithdrawn,
  testPapersHere,
} from "./paperJobs";
import { areWords, type PaperWords, wordsSha256 } from "./paperWords";

type Ctx = Pick<QueryCtx, "db">;
type Draft = Doc<"signDrafts">;

/** A draft that somebody can look at, and publish if it isn't yet. */
export type ReadyDraft = Draft & {
  words: PaperWords;
  /** One SHA-256 over the words. */
  wordsSha256: string;
};

/** Whether the server cleaned this file itself and these are the words it checked,
 * or it is one of the test papers of a local backend. */
function isChecked(
  { sha256, bytes, pages, words, upload }: Draft,
  print: string,
): boolean {
  if (upload) {
    const most = UPLOAD_LIMITS[upload.kind];
    const isSmall = bytes <= most.bytes && pages <= most.pages;
    return (
      isSmall && upload.wordsSha256 === print && !!words && areWords(words)
    );
  }
  const paper = testPapersHere()?.find(({ cleaned }) => cleaned === sha256);
  return (
    paper?.bytes === bytes && paper.pages === pages && paper.words === print
  );
}

/** The draft, if it was checked and isn't withdrawn. One that is published was
 * checked before that, in whichever way was there then. */
async function readyOne(
  ctx: Ctx,
  draft: Draft,
): Promise<ReadyDraft | undefined> {
  const { words, sha256 } = draft;
  if (!isKnownSite() || !words || (await isWithdrawn(ctx, draft))) return;
  const print = await wordsSha256(words);
  if (!isChecked(draft, print) && !(await isPublished(ctx, sha256))) return;
  return { ...draft, words, wordsSha256: print };
}

/** The draft with this file, if it is ready. */
export async function readyDraft(
  ctx: Ctx,
  sha256: string,
): Promise<ReadyDraft | undefined> {
  const draft = await ctx.db
    .query("signDrafts")
    .withIndex("by_sha256", (q) => q.eq("sha256", sha256))
    .unique();
  return draft ? await readyOne(ctx, draft) : undefined;
}

/** All of them, the one loaded last first. */
export async function readyDrafts(ctx: Ctx): Promise<ReadyDraft[]> {
  const drafts = await ctx.db.query("signDrafts").order("desc").collect();
  const ready = await Promise.all(drafts.map((d) => readyOne(ctx, d)));
  return ready.filter((draft) => draft !== undefined);
}
