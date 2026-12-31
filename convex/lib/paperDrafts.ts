import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isWithdrawn, listedPaper } from "./paperJobs";
import { type PaperWords, wordsSha256 } from "./paperWords";

type Ctx = Pick<QueryCtx, "db">;
type Draft = Doc<"signDrafts">;

/** A draft that somebody can look at and publish. */
export type ReadyDraft = Draft & {
  words: PaperWords;
  yesOn: string;
  /** One SHA-256 over the words, the same as on the list. */
  wordsSha256: string;
};

/** The draft, if it is still exactly a paper on the list for this site: the same
 * file, size, pages and words, with a yes, and not withdrawn. Whose account it
 * was loaded for doesn't matter. */
async function readyOne(
  ctx: Ctx,
  draft: Draft,
): Promise<ReadyDraft | undefined> {
  const paper = listedPaper(draft.sha256);
  const { words, yesOn } = draft;
  if (!paper || !words || !yesOn) return;
  if (draft.bytes !== paper.bytes || draft.pages !== paper.pages) return;
  const print = await wordsSha256(words);
  if (print !== paper.words || (await isWithdrawn(ctx, draft))) return;
  return { ...draft, words, yesOn, wordsSha256: print };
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
