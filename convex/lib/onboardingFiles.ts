import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { canBeAsked, isPlanned, rowOf } from "./fileAttempts";
import { filesAreRead } from "./filesAreRead";

/** Reading the files of video tasks' versions is asked for here, and only here, except
 * by hand with `fileJobs.tryOne`. `saveResourceTask` calls it once for each version it
 * makes, in the same mutation, once the row is saved. Giving videos calls it once,
 * with the current version of each, also of one the person has open and didn't start:
 * that is how to ask again. It only plans `lineUp`, one job of its own for all
 * versions with a file that `canBeAsked` allows, so the save or the give doesn't wait
 * for a place. Without such a version it plans nothing. */
export async function askToReadFiles(
  ctx: MutationCtx,
  versions: Doc<"onboardingVersions">[],
  askedBy: Id<"adminUsers">,
): Promise<void> {
  if (!filesAreRead()) return;
  const versionIds: Id<"onboardingVersions">[] = [];
  for (const { _id, file, captions, cover } of versions) {
    for (const part of [file, captions, cover]) {
      if (!part || !canBeAsked(await rowOf(ctx, part.key))) continue;
      versionIds.push(_id);
      break;
    }
  }
  if (versionIds.length === 0) return;
  const asked = { versionIds, askedBy };
  await ctx.scheduler.runAfter(0, internal.fileJobs.lineUp, asked);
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

/** What to say about a video in the list of tasks. `filesStateOf` decides, and
 * this only splits its "waiting": "checking" while at least one of the files is in
 * line or being read, and "notChecked" when nothing is planned for any of them, or
 * while reading is switched off. */
export async function videoStateOf(
  ctx: Ctx,
  version: Version,
): Promise<"ready" | "checking" | "notChecked" | "failed"> {
  const state = await filesStateOf(ctx, version);
  if (state !== "waiting") return state;
  if (!filesAreRead()) return "notChecked";
  for (const part of [version.file, version.captions, version.cover]) {
    if (part && isPlanned(await rowOf(ctx, part.key))) return "checking";
  }
  return "notChecked";
}
