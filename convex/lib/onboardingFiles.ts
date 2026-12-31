import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { putInLine, rowOf } from "./fileAttempts";
import { filesAreRead } from "./filesAreRead";

/** Reading the files of a video task's version is asked for here, and only
 * here. `saveResourceTask` calls it once for each version it makes, in the same
 * mutation, once the row is saved. Giving the video calls it for the current
 * version, also when the person has it open and didn't start it: that is how to
 * ask again. It never makes a save or a give fail: a file that gets no place stays
 * as it was. */
export async function askToReadFiles(
  ctx: MutationCtx,
  version: Doc<"onboardingVersions">,
  askedBy: Id<"adminUsers">,
): Promise<void> {
  if (!filesAreRead()) return;
  // One call for all that are due at the same moment.
  const due = new Set<number>();
  for (const part of ["file", "captions", "cover"] as const) {
    const at = await putInLine(ctx, askedBy, version, part);
    if (at !== null) due.add(at);
  }
  for (const at of due) {
    await ctx.scheduler.runAt(at, internal.fileJobs.startNext, {});
  }
}

type Ctx = Pick<QueryCtx, "db">;
type Row = Doc<"onboardingFiles">;
type Version = Doc<"onboardingVersions">;

const isRead = (row: Row | null): row is Row & { etag: string; size: number } =>
  Boolean(row?.state === "ready" && row.etag && row.size);

/** Anything but a whole number above 0 is no length. */
const lengthIn = (video: Row | null) => {
  const lengthMs = isRead(video) ? (video?.lengthMs ?? 0) : 0;
  return Number.isSafeInteger(lengthMs) && lengthMs > 0 ? lengthMs : null;
};

/** The length the server read from a version's own video, or null while its row
 * isn't ready or misses its etag, size or a valid length. Never
 * `onboardingVersions.seconds`, which a browser made up. Versions with the same
 * video have the same length. */
export const lengthOf = async (
  ctx: Ctx,
  { file }: Pick<Version, "file">,
): Promise<number | null> => lengthIn(await rowOf(ctx, file.key));

/** The etag and size a file had when the server read it. Both null unless its
 * row is ready and has both. */
export async function savedFileOf(ctx: Ctx, key: string) {
  const row = await rowOf(ctx, key);
  return isRead(row)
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
  { file, captions, cover }: Version,
): Promise<Row["state"]> {
  const video = await rowOf(ctx, file.key);
  const rows = [video];
  for (const part of [captions, cover]) {
    if (part) rows.push(await rowOf(ctx, part.key));
  }
  if (rows.some((row) => row?.state === "failed")) return "failed";
  return rows.every(isRead) && lengthIn(video) ? "ready" : "waiting";
}
