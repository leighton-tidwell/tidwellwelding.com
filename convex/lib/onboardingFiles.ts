import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/** Reading the files of a video task's version is asked for here, and only
 * here. `saveResourceTask` calls it once for each version it makes, in the same
 * mutation, once the row is saved. Nothing reads them yet, so it does nothing. */
export async function askToReadFiles(
  _ctx: MutationCtx,
  _version: Doc<"onboardingVersions">,
): Promise<void> {}

type Row = Doc<"onboardingFiles">;
type Ctx = Pick<QueryCtx, "db">;

const rowFor = (ctx: Ctx, key: string) =>
  ctx.db
    .query("onboardingFiles")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();

/** The etag and size a file had when the server read it. Both null unless its
 * row is ready and has both. */
export async function savedFileOf(ctx: Ctx, key: string) {
  const row = await rowFor(ctx, key);
  return row?.state === "ready" && row.etag && row.size
    ? { etag: row.etag, size: row.size }
    : { etag: null, size: null };
}

/**
 * Whether the server has read every file of a video's version: the video, and
 * the captions and cover when it has them. The only check on that, so ask it
 * wherever it matters whether a video can be started. "failed" when any of them
 * failed, and "waiting" for anything else that isn't ready, with no row too.
 */
export async function filesStateOf(
  ctx: Ctx,
  { file, captions, cover }: Doc<"onboardingVersions">,
): Promise<Row["state"]> {
  const rowOf = (part: typeof file | undefined) =>
    part && rowFor(ctx, part.key);
  const video = await rowOf(file);
  const rows = [video, await rowOf(captions), await rowOf(cover)].filter(
    (row) => row !== undefined,
  );
  if (rows.some((row) => row?.state === "failed")) return "failed";
  const read = rows.every(
    (row) => row?.state === "ready" && row.etag && row.size,
  );
  return read && video?.lengthMs ? "ready" : "waiting";
}
