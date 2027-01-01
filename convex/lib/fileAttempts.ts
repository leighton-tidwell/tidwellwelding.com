import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { limitFileRead } from "../rateLimits";
import { isWithdrawn } from "./paperJobs";

/** The most files that are read at once, and the most tickets open at once: in
 * all, and for one person, who asked for the read. */
export const MOST_AT_ONCE = { all: 4, person: 2 } as const;
/** The longest one attempt goes on. Convex lets an action run longer than this. */
const ATTEMPT_MS = 5 * 60_000;
/** How long after its first and its second try a file is tried again. The third
 * try of a run is its last. */
const PAUSES_MS = [60_000, 10 * 60_000];
/** The reasons that are no fault in the file, so the same run tries again. */
const TRIED_AGAIN: Reason[] = [
  "missing",
  "timeout",
  "badAnswer",
  "changedWhileReading",
  "noResult",
];
/** A failed file can be asked for again after an hour, in three runs at most. */
const ASK_AGAIN_MS = 60 * 60_000;
const MOST_RUNS = 3;

type Ctx = Pick<MutationCtx, "db">;
type Row = Doc<"onboardingFiles">;
type Version = Doc<"onboardingVersions">;
type Part = Doc<"fileReadTickets">["part"];
type Reason = NonNullable<Row["reason"]>;
export type Attempt = Pick<
  Doc<"fileReadTickets">,
  "versionId" | "part" | "run" | "attempt"
>;
/** An attempt to run, with its end time. */
type Started = Attempt & { endsAt: number };
/** What `readFile` gives. */
type Result =
  { etag: string; size: number; lengthMs?: number } | { reason: Reason } | null;

/** The one row of a file, by its key in the bucket. */
export const rowOf = (ctx: Pick<QueryCtx, "db">, key: string) =>
  ctx.db
    .query("onboardingFiles")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();

/** The file's row and the version, while exactly this attempt is going on. */
export async function goingOn(ctx: Ctx, attempt: Attempt) {
  const version = await ctx.db.get(attempt.versionId);
  const key = version?.[attempt.part]?.key;
  const file = key ? await rowOf(ctx, key) : null;
  return version &&
    file?.state === "waiting" &&
    file.versionId === attempt.versionId &&
    file.part === attempt.part &&
    file.run === attempt.run &&
    file.attempt === attempt.attempt &&
    isAhead(file.endsAt)
    ? { version, file }
    : null;
}

/** No end time, or one that is no number, isn't ahead. */
const isAhead = (endsAt: number | undefined) =>
  Number.isFinite(endsAt) && Date.now() < Number(endsAt);

/** Whether a file of a version may be read: its task isn't retired, its resource
 * still has the file, and the file isn't withdrawn. */
export async function mayBeRead(ctx: Ctx, version: Version, part: Part) {
  const file = version[part];
  if (!file || version.bucket !== "resources" || !version.resourceId) {
    return false;
  }
  const task = await ctx.db.get(version.taskId);
  const resource = await ctx.db.get(version.resourceId);
  return (
    task?.active === true &&
    resource?.[part] === file.key &&
    !(await isWithdrawn(ctx, file))
  );
}

/** Whether one more fits. `askers` has a person once for each one they have. */
export const hasRoom = (
  askers: (Id<"adminUsers"> | undefined)[],
  askedBy: Id<"adminUsers"> | undefined,
) =>
  askers.length < MOST_AT_ONCE.all &&
  askers.filter((one) => one === askedBy).length < MOST_AT_ONCE.person;

/** Whether a file is in line or being read. */
export const isPlanned = (row: Row | null): boolean =>
  row?.inLineSince !== undefined || row?.endsAt !== undefined;

/** Whether a file may be asked for, going by its row alone: `putInLine` checks the
 * rest. Not for a file that is read, in line or being read, whoever asked for that,
 * and for a failed one only if it can help. */
export function canBeAsked(row: Row | null) {
  if (!row) return true;
  if (isPlanned(row)) return false;
  if (row.state !== "failed") return row.state === "waiting";
  const { reason, run = 0, failedAt = 0 } = row;
  return (
    reason !== undefined &&
    (reason === "notSetUp" || TRIED_AGAIN.includes(reason)) &&
    run < MOST_RUNS &&
    Date.now() >= failedAt + ASK_AGAIN_MS
  );
}

/**
 * Puts one file of a version in line to be read, and gives from when. That is a new
 * run, unless its last one left the line before its first try.
 * Null when it may not be read or asked for, and "full" when the limits have no place
 * left, both with nothing changed. `askedBy` is the person whose places it counts for.
 */
export async function putInLine(
  ctx: MutationCtx,
  askedBy: Id<"adminUsers">,
  version: Version,
  part: Part,
): Promise<number | null | "full"> {
  const key = version[part]?.key;
  if (!key || !(await mayBeRead(ctx, version, part))) return null;
  const row = await rowOf(ctx, key);
  if (!canBeAsked(row)) return null;
  const wait = await limitFileRead(ctx, askedBy);
  if (wait === null) return "full";
  const inLineSince = Date.now() + wait;
  const { run = 0, attempt } = row ?? {};
  const asked = {
    state: "waiting" as const,
    askedBy,
    versionId: version._id,
    part,
    inLineSince,
    run: run > 0 && attempt === undefined ? run : run + 1,
    attempt: undefined,
    reason: undefined,
    failedAt: undefined,
  };
  if (row) await ctx.db.patch(row._id, asked);
  else await ctx.db.insert("onboardingFiles", { key, ...asked });
  return inLineSince;
}

/** Who asked for the reads that are going on, once for each. An attempt holds its
 * place until its end time, unless `endRead` ends it. */
async function askersNow(ctx: Ctx) {
  const running = await ctx.db
    .query("onboardingFiles")
    .withIndex("by_end", (q) => q.gt("endsAt", Date.now()))
    .take(MOST_AT_ONCE.all);
  return running.map((row) => row.askedBy);
}

/** Starts the next attempt of a file in line. Null when the file may not be read any
 * more: it leaves the line then. The caller checks whether it is due and has a place. */
async function startRow(ctx: Ctx, row: Row): Promise<Started | null> {
  const { _id, versionId, part, run } = row;
  const version = versionId && (await ctx.db.get(versionId));
  if (!version || !part || !run || !(await mayBeRead(ctx, version, part))) {
    await ctx.db.patch(_id, { inLineSince: undefined });
    return null;
  }
  const attempt = (row.attempt ?? 0) + 1;
  const endsAt = Date.now() + ATTEMPT_MS;
  await ctx.db.patch(_id, { attempt, endsAt, inLineSince: undefined });
  return { versionId, part, run, attempt, endsAt };
}

/**
 * Starts the reads that are due, the oldest first, as long as there is a place, and
 * gives the attempts to run, with their end times. A person who has no place left is
 * passed over, so those behind them don't wait. A file that may not be read any more
 * leaves the line.
 */
export async function startReads(ctx: Ctx): Promise<Started[]> {
  const now = Date.now();
  const askers = await askersNow(ctx);
  const started: Started[] = [];
  const line = ctx.db
    .query("onboardingFiles")
    .withIndex("by_line", (q) =>
      q.gt("inLineSince", 0).lte("inLineSince", now),
    );
  for await (const row of line) {
    if (askers.length >= MOST_AT_ONCE.all) break;
    if (!hasRoom(askers, row.askedBy)) continue;
    const one = await startRow(ctx, row);
    if (!one) continue;
    askers.push(row.askedBy);
    started.push(one);
  }
  return started;
}

/**
 * Starts the read of this one file, by the same rules as `putInLine` and
 * `startReads`, and touches no other file. Only for `fileJobs.tryOne`. Gives the
 * attempt to run, or why there is none. A last attempt that nobody ended is ended
 * first, as of its end time. A file that is in line already keeps who asked for it.
 */
export async function startOne(
  ctx: MutationCtx,
  askedBy: Id<"adminUsers">,
  version: Version,
  part: Part,
): Promise<Started | string> {
  const key = version[part]?.key;
  if (!key) return "the video doesn't have that file.";
  let row = await rowOf(ctx, key);
  if (row?.state === "ready") return "the file is already read.";
  if (isAhead(row?.endsAt)) return "the file is being read.";
  if (!(await mayBeRead(ctx, version, part))) return "it may not be read.";
  if (row?.endsAt !== undefined) {
    await endWithout(ctx, row, "noResult", row.endsAt);
    row = await rowOf(ctx, key);
  }
  const isInLine = row?.inLineSince !== undefined;
  if (!hasRoom(await askersNow(ctx), isInLine ? row?.askedBy : askedBy)) {
    return "too many files are being read. Run this again in a few minutes.";
  }
  if (!isInLine) {
    const at = await putInLine(ctx, askedBy, version, part);
    if (at === "full") return "the reading limit is full. Try again later.";
    if (at === null) {
      return `it failed (${row?.reason}) and can't be asked for again now.`;
    }
    row = await rowOf(ctx, key);
  }
  const { inLineSince = 0 } = row ?? {};
  if (inLineSince > Date.now()) {
    const from = new Date(inLineSince).toISOString();
    return `the next try can start from ${from}. Run this again then.`;
  }
  return (row && (await startRow(ctx, row))) ?? "it may not be read.";
}

/** Ends an attempt that has no facts to save, as of `at`. Gives when the file is
 * tried again, or null when it has failed. */
async function endWithout(
  ctx: Ctx,
  file: Row,
  reason: Reason,
  at = Date.now(),
) {
  const pause = TRIED_AGAIN.includes(reason)
    ? PAUSES_MS[(file.attempt ?? 0) - 1]
    : undefined;
  if (pause === undefined) {
    const failed = { state: "failed" as const, reason, failedAt: at };
    await ctx.db.patch(file._id, { ...failed, endsAt: undefined });
    return null;
  }
  const inLineSince = at + pause;
  await ctx.db.patch(file._id, { inLineSince, endsAt: undefined });
  return inLineSince;
}

/** Ends the attempts that are past their end time, as `noResult`. Gives when their
 * files are tried again. */
export async function endLate(ctx: Ctx): Promise<number[]> {
  const late = await ctx.db
    .query("onboardingFiles")
    .withIndex("by_end", (q) => q.gt("endsAt", 0).lte("endsAt", Date.now()))
    .collect();
  const again: number[] = [];
  for (const row of late) {
    const at = await endWithout(ctx, row, "noResult");
    if (at !== null) again.push(at);
  }
  return again;
}

/**
 * Ends an attempt with what `readFile` gave: saves it, frees the place and deletes
 * the attempt's tickets. After null the file has no result and isn't in line. Gives
 * the times from which another read can start: now, for the place, and later, when
 * this file is tried again. None, and nothing changed, when this attempt isn't the
 * one going on, also from its end time on.
 */
export async function endRead(
  ctx: Ctx,
  attempt: Attempt,
  result: Result,
): Promise<number[]> {
  const going = await goingOn(ctx, attempt);
  if (!going) return [];
  const { versionId, part } = attempt;
  // Tickets of earlier attempts are no good any more, so they go too.
  const tickets = await ctx.db
    .query("fileReadTickets")
    .withIndex("by_version_part", (q) =>
      q.eq("versionId", versionId).eq("part", part),
    )
    .collect();
  for (const { _id } of tickets) await ctx.db.delete(_id);
  const now = Date.now();
  if (result && "reason" in result) {
    const again = await endWithout(ctx, going.file, result.reason);
    return again === null ? [now] : [now, again];
  }
  const ready = result && { state: "ready" as const, readAt: now, ...result };
  await ctx.db.patch(going.file._id, { ...ready, endsAt: undefined });
  return [now];
}
