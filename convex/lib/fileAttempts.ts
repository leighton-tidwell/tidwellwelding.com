import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { rowOf } from "./onboardingFiles";

/** The most files that are read at once, and the most tickets open at once: in
 * all, and for one person, who asked for the read. */
export const MOST_AT_ONCE = { all: 4, person: 2 } as const;
/** The longest one attempt goes on. Convex lets an action run longer than this. */
const ATTEMPT_MS = 5 * 60_000;

type Ctx = Pick<MutationCtx, "db">;
type Row = Doc<"onboardingFiles">;
type Version = Doc<"onboardingVersions">;
type Part = Doc<"fileReadTickets">["part"];
export type Attempt = Pick<
  Doc<"fileReadTickets">,
  "versionId" | "part" | "run" | "attempt"
>;
/** What `readFile` gives. */
type Result =
  | { etag: string; size: number; lengthMs?: number }
  | { reason: NonNullable<Row["reason"]> }
  | null;

/** The file's row and the version, while exactly this attempt is going on. */
export async function goingOn(ctx: Ctx, attempt: Attempt) {
  const version = await ctx.db.get(attempt.versionId);
  const key = version?.[attempt.part]?.key;
  const file = key ? await rowOf(ctx, key) : null;
  return version &&
    file?.state === "waiting" &&
    file.run === attempt.run &&
    file.attempt === attempt.attempt &&
    isAhead(file.endsAt)
    ? { version, file }
    : null;
}

/** No end time, or one that is no number, isn't ahead. */
const isAhead = (endsAt: number | undefined) =>
  Number.isFinite(endsAt) && Date.now() < Number(endsAt);

/** Whether a video's resource still has the file its version has: it wasn't
 * replaced or deleted. */
export async function resourceHas(ctx: Ctx, version: Version, part: Part) {
  const key = version[part]?.key;
  if (!key || version.bucket !== "resources" || !version.resourceId) {
    return false;
  }
  const resource = await ctx.db.get(version.resourceId);
  return resource?.[part] === key;
}

/** Whether one more fits. `askers` has a person once for each one they have. */
export const hasRoom = (
  askers: (Id<"adminUsers"> | undefined)[],
  askedBy: Id<"adminUsers"> | undefined,
) =>
  askers.length < MOST_AT_ONCE.all &&
  askers.filter((one) => one === askedBy).length < MOST_AT_ONCE.person;

/**
 * Puts one file of a version in line to be read, in a new run. Does nothing for a
 * file that is read, in line or being read, whoever asked for that. `askedBy` is
 * the person whose places the read counts for.
 */
export async function putInLine(
  ctx: Ctx,
  askedBy: Id<"adminUsers">,
  version: Version,
  part: Part,
): Promise<void> {
  const key = version[part]?.key;
  if (!key) return;
  const row = await rowOf(ctx, key);
  if (
    row?.state === "ready" ||
    row?.inLineSince !== undefined ||
    isAhead(row?.endsAt)
  ) {
    return;
  }
  const asked = {
    state: "waiting" as const,
    askedBy,
    versionId: version._id,
    part,
    inLineSince: Date.now(),
    run: (row?.run ?? 0) + 1,
    attempt: undefined,
    endsAt: undefined,
    reason: undefined,
  };
  if (row) await ctx.db.patch(row._id, asked);
  else await ctx.db.insert("onboardingFiles", { key, ...asked });
}

/**
 * Starts the reads that are in line, the oldest first, as long as there is a place,
 * and gives the attempts to run. A person who has no place left is passed over, so
 * those behind them don't wait. A file its resource no longer has leaves the line.
 */
export async function startReads(ctx: Ctx): Promise<Attempt[]> {
  const now = Date.now();
  // An attempt holds its place until its end time, unless `endRead` ends it.
  const running = await ctx.db
    .query("onboardingFiles")
    .withIndex("by_end", (q) => q.gt("endsAt", now))
    .take(MOST_AT_ONCE.all);
  const askers = running.map((row) => row.askedBy);
  const started: Attempt[] = [];
  const line = ctx.db
    .query("onboardingFiles")
    .withIndex("by_line", (q) => q.gt("inLineSince", 0));
  for await (const row of line) {
    if (askers.length >= MOST_AT_ONCE.all) break;
    if (!hasRoom(askers, row.askedBy)) continue;
    const { _id, versionId, part, run } = row;
    const version = versionId && (await ctx.db.get(versionId));
    if (!version || !part || !run || !(await resourceHas(ctx, version, part))) {
      await ctx.db.patch(_id, { inLineSince: undefined });
      continue;
    }
    const attempt = (row.attempt ?? 0) + 1;
    const endsAt = now + ATTEMPT_MS;
    await ctx.db.patch(_id, { attempt, endsAt, inLineSince: undefined });
    askers.push(row.askedBy);
    started.push({ versionId, part, run, attempt });
  }
  return started;
}

/**
 * Ends an attempt with what `readFile` gave: saves it, frees the place and deletes
 * the attempt's tickets. After null the file has no result and isn't in line. Gives
 * false and changes nothing when this attempt isn't the one going on, also from its
 * end time on.
 */
export async function endRead(
  ctx: Ctx,
  attempt: Attempt,
  result: Result,
): Promise<boolean> {
  const going = await goingOn(ctx, attempt);
  if (!going) return false;
  const { versionId, part } = attempt;
  // Tickets of earlier attempts are no good any more, so they go too.
  const tickets = await ctx.db
    .query("fileReadTickets")
    .withIndex("by_version_part", (q) =>
      q.eq("versionId", versionId).eq("part", part),
    )
    .collect();
  for (const { _id } of tickets) await ctx.db.delete(_id);
  const { _id } = going.file;
  if (!result) await ctx.db.patch(_id, { endsAt: undefined });
  else if ("reason" in result) {
    await ctx.db.patch(_id, { state: "failed", endsAt: undefined, ...result });
  } else {
    const readAt = Date.now();
    const ready = { state: "ready" as const, endsAt: undefined, readAt };
    await ctx.db.patch(_id, { ...ready, ...result });
  }
  return true;
}
