import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import {
  type Access,
  isInTeam,
  openAssignments,
  requireAccess,
  requireAccessEvenLocked,
  requireSession,
  requireWidest,
  statusOf,
} from "./lib/access";
import { assertNotArchived, isArchived } from "./lib/archive";
import { requireDate } from "./lib/dates";
import { shownName } from "./lib/names";
import { LOCKED_MESSAGE } from "./lib/onboardingLock";
import { isLockedNow } from "./lib/onboardingLockNow";
import { isPayRate } from "./lib/payRate";
import { JOB_READ } from "./lib/permissions";
import {
  punchLocationValidator,
  type storedPunchLocationValidator,
} from "./lib/punchLocation";
import { requireReason } from "./lib/reason";
import {
  payrollCsv as buildPayrollCsv,
  dayMinutes,
  entryMinutes,
  isLongOpenShift,
  nextWeekStart,
  rateOn,
  shopDayStart,
  shopWeekStart,
  weekLabel,
  weekTotals,
} from "./lib/timesheet";

/**
 * The time clock: shifts, the entries inside them, weekly approval, HR edits,
 * pay rates and the payroll export. Spec: docs/admin-rbac-jobs.md.
 *
 * Who may do what, all re-checked here whatever the console shows:
 * - time.own: punch, and read your own time. Time goes on a job only while
 *   the person is on its crew. Somebody whom open onboarding tasks lock can
 *   only leave a job and clock out (docs/onboarding-lock.md).
 * - time.read.team / time.read.all: read reports' or everyone's time.
 * - time.approve.team: approve a report's week (HR, holding time.edit.all,
 *   may approve anyone's). Never your own.
 * - time.edit.all: add, correct and remove entries and reopen approved weeks, with a reason.
 * - wages.read / wages.write: pay rates and the payroll CSV.
 */

type Ctx = Pick<QueryCtx, "db">;
type Kind = Doc<"timeEntries">["kind"];

const REFUSED = "You do not have access to that.";
/** Longest stretch one typed-in entry may cover; past it is a typing slip. */
const MAX_TYPED_MS = 24 * 60 * 60 * 1000;

function refuse(message = REFUSED): never {
  throw new ConvexError(message);
}

export async function openShiftOf(ctx: Ctx, userId: Id<"adminUsers">) {
  return await ctx.db
    .query("shifts")
    .withIndex("by_user_open", (q) =>
      q.eq("userId", userId).eq("endedAt", undefined),
    )
    .unique();
}

async function openEntryOf(ctx: Ctx, shiftId: Id<"shifts">) {
  const entries = await ctx.db
    .query("timeEntries")
    .withIndex("by_shift", (q) => q.eq("shiftId", shiftId))
    .collect();
  return entries.find((e) => e.endedAt === undefined) ?? null;
}

/**
 * A person's entries that touch [from, to): every one that starts inside it,
 * plus the one before `from` if it runs on into it. Entries never overlap, so
 * at most that one crosses the left edge.
 */
async function entriesTouching(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  from: number,
  to: number,
): Promise<Doc<"timeEntries">[]> {
  const inside = await ctx.db
    .query("timeEntries")
    .withIndex("by_user_start", (q) =>
      q.eq("userId", userId).gte("startedAt", from).lt("startedAt", to),
    )
    .collect();
  const before = await ctx.db
    .query("timeEntries")
    .withIndex("by_user_start", (q) =>
      q.eq("userId", userId).lt("startedAt", from),
    )
    .order("desc")
    .first();
  const crosses =
    before && (before.endedAt === undefined || before.endedAt > from);
  return crosses ? [before, ...inside] : inside;
}

/**
 * Where a corrected entry really starts, or a refusal if it overlaps others.
 * Punches carry seconds the timesheet doesn't show, so a start typed as the
 * minute someone clocked out means "from that punch on", not an overlap.
 */
async function startClearOfOthers(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  startedAt: number,
  endedAt: number,
  self?: Id<"timeEntries">,
): Promise<number> {
  const minute = (ms: number) => Math.floor(ms / 60_000);
  const others = (
    await entriesTouching(ctx, userId, startedAt, endedAt)
  ).filter((e) => e._id !== self);
  const start = Math.max(
    startedAt,
    ...others.flatMap((e) =>
      e.endedAt !== undefined && minute(e.endedAt) === minute(startedAt)
        ? e.endedAt
        : [],
    ),
  );
  if (others.some((e) => e.endedAt === undefined || e.endedAt > start)) {
    refuse("That would overlap time already recorded. Edit that instead.");
  }
  if (endedAt <= start) refuse("An entry has to end after it starts.");
  return start;
}

async function approvalOf(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  weekStart: number,
) {
  return await ctx.db
    .query("timesheetApprovals")
    .withIndex("by_user_week", (q) =>
      q.eq("userId", userId).eq("weekStart", weekStart),
    )
    .order("desc")
    .first();
}

/** Every approval and reopen of a week, oldest first. */
async function approvalHistoryOf(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  weekStart: number,
) {
  return await ctx.db
    .query("timesheetApprovals")
    .withIndex("by_user_week", (q) =>
      q.eq("userId", userId).eq("weekStart", weekStart),
    )
    .collect();
}

/** Time is corrected by someone else, never by the person it belongs to. */
function refuseOwnTime(access: Access, userId: Id<"adminUsers">): void {
  if (userId === access.user._id) {
    refuse("Nobody corrects their own time. Someone else in HR can.");
  }
}

async function assertWeekOpen(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  at: number,
): Promise<void> {
  const approval = await approvalOf(ctx, userId, shopWeekStart(at));
  if (approval?.status === "approved") {
    refuse("That week is approved and locked. HR can reopen it.");
  }
}

/** assertWeekOpen for every week a stretch of time touches, not only the ones
 * its ends fall in. */
async function assertWeeksOpen(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  startedAt: number,
  endedAt: number,
): Promise<void> {
  for (
    let week = shopWeekStart(startedAt);
    week < endedAt;
    week = nextWeekStart(week)
  ) {
    await assertWeekOpen(ctx, userId, week);
  }
}

/** May this caller read this person's time? */
export async function canReadTimeOf(
  ctx: Ctx,
  access: Access,
  userId: Id<"adminUsers">,
): Promise<boolean> {
  const has = (p: Parameters<Access["permissions"]["has"]>[0]) =>
    access.permissions.has(p);
  if (userId === access.user._id)
    return has("time.own") || has("time.read.all");
  if (has("time.read.all")) return true;
  return (
    has("time.read.team") && (await isInTeam(ctx, access.user._id, userId))
  );
}

async function requireTimeReader(
  ctx: Ctx,
  token: string,
  userId: Id<"adminUsers">,
): Promise<Access> {
  const access = await requireSession(ctx, token);
  if (!(await canReadTimeOf(ctx, access, userId))) refuse();
  return access;
}

/** Everyone whose time this caller may read, not counting themself. */
async function visiblePeople(ctx: Ctx, access: Access) {
  const people = (await ctx.db.query("adminUsers").collect()).filter(
    (u) => u._id !== access.user._id && statusOf(u) !== "deactivated",
  );
  if (access.permissions.has("time.read.all")) return people;
  if (!access.permissions.has("time.read.team")) refuse();
  const team = [];
  for (const u of people) {
    if (await isInTeam(ctx, access.user._id, u._id)) team.push(u);
  }
  return team;
}

/** A job that is closed, went nowhere or is archived takes no new time. */
function takesNoTime(job: Doc<"jobs">): boolean {
  return job.status === "closed" || job.status === "lost" || isArchived(job);
}

/** Whether this person may start time on this job now: on its crew, and the
 * job still open for work. */
async function canPutTimeOn(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  jobId: Id<"jobs">,
): Promise<boolean> {
  const job = await ctx.db.get(jobId);
  if (!job || takesNoTime(job)) return false;
  const crew = await openAssignments(ctx, jobId);
  return crew.some((row) => row.userId === userId);
}

/** Refuse new time on a job unless this person may put time on it now. */
async function assertOnJob(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  jobId: Id<"jobs">,
): Promise<void> {
  const job = await ctx.db.get(jobId);
  if (job && takesNoTime(job)) {
    refuse("That job is no longer taking time.");
  }
  if (!(await canPutTimeOn(ctx, userId, jobId))) {
    refuse("This account is not on that job.");
  }
}

/** For time recorded after the fact (corrections, the seed): the person has
 * been on the job's crew at some point, now or before, and the job is not
 * archived. */
async function assertHasBeenOnJob(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  jobId: Id<"jobs">,
): Promise<void> {
  const job = await ctx.db.get(jobId);
  if (job) assertNotArchived(job, "job");
  const rows = await ctx.db
    .query("jobAssignments")
    .withIndex("by_job", (q) => q.eq("jobId", jobId))
    .collect();
  if (!rows.some((row) => row.userId === userId)) {
    refuse("That person was not on that job.");
  }
}

/** The entry a person's clock is running on, when it is time on this job. */
export async function runningOnJob(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  jobId: Id<"jobs">,
): Promise<Doc<"timeEntries"> | null> {
  const shift = await openShiftOf(ctx, userId);
  const open = shift ? await openEntryOf(ctx, shift._id) : null;
  return open?.kind === "job" && open.jobId === jobId ? open : null;
}

export type Running = {
  user: Doc<"adminUsers">;
  jobId: Id<"jobs">;
  entryId: Id<"timeEntries">;
};

/** Everyone clocked in to one of these jobs now, and which. Looked up by
 * person, because a job can have years of entries and a person has one open. */
export async function runningOnJobs(
  ctx: Ctx,
  jobIds: ReadonlySet<Id<"jobs">>,
): Promise<Running[]> {
  const running: Running[] = [];
  for (const user of await ctx.db.query("adminUsers").collect()) {
    const shift = await openShiftOf(ctx, user._id);
    const open = shift ? await openEntryOf(ctx, shift._id) : null;
    if (open?.jobId && jobIds.has(open.jobId)) {
      running.push({ user, jobId: open.jobId, entryId: open._id });
    }
  }
  return running;
}

/**
 * When someone comes off a job, their running time on it moves to shop time
 * so no more accrues there. That changes their timesheet, so when someone else
 * does it a reason is required and the trail gets a row. Taking yourself off is
 * the same as switching to shop time on the punch card, which has neither.
 * Archiving the job always leaves the row, with what `archived` says of it, even
 * on the time of the person who archived it: they did not punch.
 * Called by jobs:unassign and archive:setAll.
 */
export async function moveOffJob(
  ctx: MutationCtx,
  userId: Id<"adminUsers">,
  jobId: Id<"jobs">,
  by: { userId: Id<"adminUsers"> } & (
    | { reason: string | undefined }
    | { archived: string }
  ),
): Promise<void> {
  const open = await runningOnJob(ctx, userId, jobId);
  if (!open) return;
  const now = Date.now();
  await ctx.db.patch(open._id, { endedAt: now });
  const entryId = await ctx.db.insert("timeEntries", {
    shiftId: open.shiftId,
    userId,
    kind: "shop",
    startedAt: now,
  });
  let reason: string;
  if ("archived" in by) {
    reason = by.archived;
  } else {
    if (by.userId === userId) return;
    reason = requireReason(
      by.reason ?? "",
      "they are coming off the job while clocked in to it",
    );
  }
  await ctx.db.insert("timeEdits", {
    entryId,
    userId,
    editedBy: by.userId,
    reason,
    before: { startedAt: now, kind: "job", jobId },
    after: { startedAt: now, kind: "shop" },
    at: now,
  });
}

/** Where "Back to work" goes from a break: the job worked on before it if it
 * can still take this person's time, otherwise shop time. Shop time too for a
 * locked person. Kept on the server so a reload or another device resumes the
 * same way. */
async function resumeAfterBreak(
  ctx: Ctx,
  user: Doc<"adminUsers">,
  shift: Doc<"shifts">,
) {
  const shopTime = { kind: "shop" as const, job: null };
  if (await isLockedNow(ctx, user)) return shopTime;
  const entries = await ctx.db
    .query("timeEntries")
    .withIndex("by_shift", (q) => q.eq("shiftId", shift._id))
    .order("desc")
    .collect();
  const before = entries.find((e) => e.kind !== "break");
  if (
    before?.kind === "job" &&
    before.jobId &&
    (await canPutTimeOn(ctx, shift.userId, before.jobId))
  ) {
    return { kind: "job" as const, job: await jobLabel(ctx, before.jobId) };
  }
  return shopTime;
}

/** A job as the time screens name it: number and title, never money. */
async function jobLabel(ctx: Ctx, jobId: Id<"jobs"> | undefined) {
  if (!jobId) return null;
  const job = await ctx.db.get(jobId);
  if (!job) return null;
  const { _id, number, title } = job;
  return { _id, number, title, archived: isArchived(job) };
}

/** Entries with the job each one is on, for the screens that list them. */
async function withJobs(ctx: Ctx, entries: Doc<"timeEntries">[]) {
  const out = [];
  for (const entry of entries) {
    out.push({ ...entry, job: await jobLabel(ctx, entry.jobId) });
  }
  return out;
}

// --- Punching ---------------------------------------------------------------

type PunchLocation = Infer<typeof punchLocationValidator>;
type StoredLocation = Infer<typeof storedPunchLocationValidator>;

/** What a shift says until the location of a punch arrives, if it ever does. */
const NO_LOCATION = "No location sent";

/** How long after a punch its location may still be added. Time enough to
 * answer the browser's permission question, too short to add one from home. */
const LOCATION_WINDOW_MS = 5 * 60_000;

/**
 * The location to store for a punch. Missing or failed GPS never blocks a
 * punch (nobody loses pay to a dead signal); it is recorded so the manager
 * sees it. Coordinates that cannot exist are refused outright.
 */
function punchLocation(location: PunchLocation): PunchLocation {
  if (!location.ok) {
    return { ok: false, reason: location.reason.slice(0, 200) || "Unknown" };
  }
  const { lat, lng, accuracyM } = location;
  const valid =
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Number.isFinite(accuracyM) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    accuracyM >= 0;
  if (!valid) refuse("That location is not a real place on the map.");
  return { ok: true, lat, lng, accuracyM };
}

/** The location of a punch made `now`, or that it is still to come. */
function locationAt(
  now: number,
  location: PunchLocation | undefined,
): StoredLocation {
  return location
    ? punchLocation(location)
    : { ok: false, reason: NO_LOCATION, waitingSince: now };
}

export const clockIn = mutation({
  args: {
    token: v.string(),
    // Start on this job; without one the shift starts on shop time.
    jobId: v.optional(v.id("jobs")),
    location: v.optional(punchLocationValidator),
  },
  returns: v.id("shifts"),
  handler: async (ctx, { token, jobId, location }) => {
    const { user } = await requireAccessEvenLocked(ctx, token, "time.own");
    const locked = await isLockedNow(ctx, user);
    if (locked && jobId) refuse(LOCKED_MESSAGE);
    if (await openShiftOf(ctx, user._id)) refuse("Already clocked in.");
    if (locked) refuse("You can clock in when your required tasks are done.");
    if (jobId) await assertOnJob(ctx, user._id, jobId);
    const now = Date.now();
    await assertWeekOpen(ctx, user._id, now);
    const shiftId = await ctx.db.insert("shifts", {
      userId: user._id,
      startedAt: now,
      clockInLocation: locationAt(now, location),
    });
    await ctx.db.insert("timeEntries", {
      shiftId,
      userId: user._id,
      ...(jobId ? { kind: "job" as const, jobId } : { kind: "shop" as const }),
      startedAt: now,
    });
    return shiftId;
  },
});

/** What a locked person gets for starting a break, and for coming back. */
const NO_BREAK =
  "You can't come back from a break until your required tasks are done. Clock out instead.";
const NO_RETURN =
  "You can go back to work when your required tasks are done. You can still clock out.";

export const switchTo = mutation({
  args: {
    token: v.string(),
    kind: v.union(v.literal("shop"), v.literal("job"), v.literal("break")),
    // Required for kind "job", ignored otherwise.
    jobId: v.optional(v.id("jobs")),
  },
  returns: v.null(),
  handler: async (ctx, { token, kind, jobId }) => {
    const { user } = await requireAccessEvenLocked(ctx, token, "time.own");
    // Before anything about the job is read.
    if (kind === "job" && (await isLockedNow(ctx, user))) {
      refuse(LOCKED_MESSAGE);
    }
    const shift = await openShiftOf(ctx, user._id);
    if (!shift) refuse("Not clocked in.");
    const onJob = kind === "job" ? jobId : undefined;
    if (kind === "job") {
      if (!onJob) refuse("Pick a job to put time on.");
      await assertOnJob(ctx, user._id, onJob);
    }
    const now = Date.now();
    await assertWeekOpen(ctx, user._id, now);
    const open = await openEntryOf(ctx, shift._id);
    if (open?.kind === kind && open.jobId === onJob) return null;
    // The lock never stops leaving a job for shop time.
    const leavesJob = kind === "shop" && open?.kind === "job";
    if (kind !== "job" && !leavesJob && (await isLockedNow(ctx, user))) {
      refuse(kind === "break" ? NO_BREAK : NO_RETURN);
    }
    if (open) await ctx.db.patch(open._id, { endedAt: now });
    await ctx.db.insert("timeEntries", {
      shiftId: shift._id,
      userId: user._id,
      kind,
      ...(onJob ? { jobId: onJob } : {}),
      startedAt: now,
    });
    return null;
  },
});

export const clockOut = mutation({
  args: { token: v.string(), location: v.optional(punchLocationValidator) },
  returns: v.id("shifts"),
  handler: async (ctx, { token, location }) => {
    const { user } = await requireAccessEvenLocked(ctx, token, "time.own");
    const shift = await openShiftOf(ctx, user._id);
    if (!shift) refuse("Not clocked in.");
    const now = Date.now();
    const open = await openEntryOf(ctx, shift._id);
    if (open) await ctx.db.patch(open._id, { endedAt: now });
    await ctx.db.patch(shift._id, {
      endedAt: now,
      clockOutLocation: locationAt(now, location),
    });
    return shift._id;
  },
});

/**
 * Adds where a punch was made. The punch card saves the punch first and sends
 * this after, so a slow location can't lose the punch or change its time.
 * Fills only a location still missing, on the caller's own recent punch.
 */
export const addPunchLocation = mutation({
  args: {
    token: v.string(),
    shiftId: v.id("shifts"),
    punch: v.union(v.literal("in"), v.literal("out")),
    location: punchLocationValidator,
  },
  returns: v.null(),
  handler: async (ctx, { token, shiftId, punch, location }) => {
    const { user } = await requireAccessEvenLocked(ctx, token, "time.own");
    const shift = await ctx.db.get(shiftId);
    if (shift?.userId !== user._id) refuse("That is not your shift.");
    const field = punch === "in" ? "clockInLocation" : "clockOutLocation";
    const stored = shift[field];
    if (!stored || stored.ok || stored.waitingSince === undefined) {
      refuse("That punch is not waiting for a location.");
    }
    const addedAfterMs = Date.now() - stored.waitingSince;
    if (addedAfterMs > LOCATION_WINDOW_MS) {
      refuse("It is too late to add a location to that punch.");
    }
    const sent = punchLocation(location);
    await ctx.db.patch(shiftId, {
      [field]: sent.ok ? { ...sent, addedAfterMs } : sent,
    });
    return null;
  },
});

/** The caller's clock: what is running now, and today's and this week's totals. */
export const myDay = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { user } = await requireAccessEvenLocked(ctx, token, "time.own");
    const now = Date.now();
    const shift = await openShiftOf(ctx, user._id);
    const open = shift ? await openEntryOf(ctx, shift._id) : null;
    const dayStart = shopDayStart(now);
    const weekStart = shopWeekStart(now);
    const today = await entriesTouching(ctx, user._id, dayStart, now + 1);
    const week = await entriesTouching(ctx, user._id, weekStart, now + 1);
    // weekTotals clips to a whole week; clip the day by hand.
    const dayTotals = weekTotals(
      today.map((e) => ({
        kind: e.kind,
        startedAt: Math.max(e.startedAt, dayStart),
        endedAt: e.endedAt,
      })),
      dayStart,
      now,
    );
    return {
      open: open
        ? {
            kind: open.kind as Kind,
            job: await jobLabel(ctx, open.jobId),
            since: open.startedAt,
            shiftStartedAt: shift?.startedAt ?? open.startedAt,
          }
        : null,
      resume:
        shift && open?.kind === "break"
          ? await resumeAfterBreak(ctx, user, shift)
          : null,
      longOpenShift: shift ? isLongOpenShift(shift, now) : false,
      todayWorkedMinutes: dayTotals.workedMinutes,
      todayBreakMinutes: dayTotals.breakMinutes,
      weekWorkedMinutes: weekTotals(week, weekStart, now).workedMinutes,
    };
  },
});

/** The jobs the caller can put time on now: the ones whose crew they're on. */
export const myJobs = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { user } = await requireAccess(ctx, token, "time.own");
    const rows = await ctx.db
      .query("jobAssignments")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    const jobs = [];
    // Someone taken off a job and put back on has a row for each time.
    const seen = new Set<string>();
    for (const row of rows) {
      if (seen.has(row.jobId)) continue;
      seen.add(row.jobId);
      if (!(await canPutTimeOn(ctx, user._id, row.jobId))) continue;
      const job = await jobLabel(ctx, row.jobId);
      if (job) jobs.push(job);
    }
    return jobs.sort((a, b) => a.number.localeCompare(b.number));
  },
});

// --- Reading timesheets -----------------------------------------------------

/** One person's workweek: entries, totals, approval and the edit trail. */
export const week = query({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    weekStart: v.number(),
  },
  handler: async (ctx, { token, userId, weekStart: anyTime }) => {
    await requireTimeReader(ctx, token, userId);
    const now = Date.now();
    const weekStart = shopWeekStart(anyTime);
    const weekEnd = nextWeekStart(weekStart);
    const entries = await entriesTouching(ctx, userId, weekStart, weekEnd);
    const edits = await ctx.db
      .query("timeEdits")
      .withIndex("by_user", (q) => q.eq("userId", userId).gte("at", weekStart))
      .collect();
    // By the times on each side, not by the entries still here: a removed
    // entry, or one moved out of this week, has to keep its trail.
    const inThisWeek = (side: WorkSide | undefined) =>
      side !== undefined &&
      side.startedAt < weekEnd &&
      (side.endedAt ?? side.startedAt + 1) > weekStart;
    const history = await approvalHistoryOf(ctx, userId, weekStart);
    const approval = history.at(-1) ?? null;
    const shiftIds = [...new Set(entries.map((e) => e.shiftId))];
    const shifts = [];
    for (const id of shiftIds) {
      const shift = await ctx.db.get(id);
      if (shift) {
        shifts.push({
          _id: shift._id,
          startedAt: shift.startedAt,
          endedAt: shift.endedAt,
          clockInLocation: shift.clockInLocation ?? null,
          clockOutLocation: shift.clockOutLocation ?? null,
        });
      }
    }
    return {
      weekStart,
      weekEnd,
      entries: await withJobs(ctx, entries),
      shifts,
      totals: weekTotals(entries, weekStart, now),
      approval: approval
        ? { status: approval.status, at: approval.at, reason: approval.reason }
        : null,
      approvalHistory: await Promise.all(
        history.map(async ({ status, at, reason, by }) => ({
          status,
          at,
          reason,
          by: await personName(ctx, by),
        })),
      ),
      edits: await Promise.all(
        edits
          .filter((e) => inThisWeek(e.before) || inThisWeek(e.after))
          .map(async ({ entryId, reason, before, after, at, editedBy }) => ({
            entryId,
            reason,
            before,
            after,
            at,
            by: await personName(ctx, editedBy),
            workBefore: await workLabel(ctx, before),
            workAfter: await workLabel(ctx, after),
          })),
      ),
    };
  },
});

/** A row per person the caller may see, for the week holding `weekStart`. */
export const team = query({
  args: { token: v.string(), weekStart: v.number() },
  handler: async (ctx, { token, weekStart: anyTime }) => {
    const access = await requireSession(ctx, token);
    const people = await visiblePeople(ctx, access);
    const now = Date.now();
    const weekStart = shopWeekStart(anyTime);
    const weekEnd = nextWeekStart(weekStart);
    const rows = [];
    for (const person of people) {
      const entries = await entriesTouching(
        ctx,
        person._id,
        weekStart,
        weekEnd,
      );
      const shift = await openShiftOf(ctx, person._id);
      const running = shift ? await openEntryOf(ctx, shift._id) : null;
      const approval = await approvalOf(ctx, person._id, weekStart);
      rows.push({
        userId: person._id,
        name: shownName(person),
        role: person.role ?? null,
        now:
          running === null
            ? ("out" as const)
            : running.kind === "break"
              ? ("break" as const)
              : ("working" as const),
        longOpenShift: shift ? isLongOpenShift(shift, now) : false,
        totals: weekTotals(entries, weekStart, now),
        days: dayMinutes(entries, weekStart, now),
        approval: approval?.status ?? null,
      });
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/**
 * Hours worked on a job, by person and stretch by stretch, so they can be
 * billed. The caller must be able to see the job, and each person's hours
 * appear (and count in the total) only if the caller may read that person's
 * time.
 */
export const jobHours = query({
  args: { token: v.string(), jobId: v.id("jobs") },
  handler: async (ctx, { token, jobId }) => {
    const access = await requireWidest(ctx, token, JOB_READ, {
      kind: "job",
      id: jobId,
    });
    const now = Date.now();
    const entries = await ctx.db
      .query("timeEntries")
      .withIndex("by_job", (q) => q.eq("jobId", jobId))
      .collect();
    const byPerson = new Map<Id<"adminUsers">, typeof entries>();
    for (const e of entries) {
      byPerson.set(e.userId, [...(byPerson.get(e.userId) ?? []), e]);
    }
    const people = [];
    for (const [userId, theirs] of byPerson) {
      if (!(await canReadTimeOf(ctx, access, userId))) continue;
      const lines = theirs.map((e) => ({
        _id: e._id,
        startedAt: e.startedAt,
        endedAt: e.endedAt ?? null,
        minutes: entryMinutes(e, now),
      }));
      people.push({
        userId,
        name: await personName(ctx, userId),
        // The sum of the lines as shown, so a bill built from them adds up.
        minutes: lines.reduce((sum, line) => sum + line.minutes, 0),
        entries: lines,
      });
    }
    people.sort((a, b) => b.minutes - a.minutes);
    return {
      people,
      totalMinutes: people.reduce((sum, p) => sum + p.minutes, 0),
    };
  },
});

// --- Approving and correcting -----------------------------------------------

export const approveWeek = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    weekStart: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { token, userId, weekStart: anyTime }) => {
    const access = await requireAccess(ctx, token, "time.approve.team");
    if (userId === access.user._id) refuse("Nobody approves their own week.");
    const inReach =
      access.permissions.has("time.edit.all") ||
      (await isInTeam(ctx, access.user._id, userId));
    if (!inReach) refuse();
    const weekStart = shopWeekStart(anyTime);
    // A week still under way can't be locked: it would stop them punching.
    if (Date.now() < nextWeekStart(weekStart)) {
      refuse("A week can be approved once it has ended.");
    }
    const entries = await entriesTouching(
      ctx,
      userId,
      weekStart,
      nextWeekStart(weekStart),
    );
    if (entries.some((e) => e.endedAt === undefined)) {
      refuse("A shift in that week is still open. HR closes it first.");
    }
    // Only a clock-out that was forgotten for days makes one this long.
    if (entries.some((e) => (e.endedAt ?? 0) - e.startedAt > MAX_TYPED_MS)) {
      refuse(
        "One stretch in that week is longer than 24 hours. HR corrects it first.",
      );
    }
    // Switching jobs splits a forgotten shift into stretches that each look
    // possible.
    for (const shiftId of new Set(entries.map((e) => e.shiftId))) {
      if ((await workedMs(ctx, shiftId)) > MAX_TYPED_MS) {
        refuse(
          "One shift in that week has more than 24 hours of work. HR corrects it first.",
        );
      }
    }
    const current = await approvalOf(ctx, userId, weekStart);
    if (current?.status === "approved") return null;
    await ctx.db.insert("timesheetApprovals", {
      userId,
      weekStart,
      status: "approved",
      by: access.user._id,
      at: Date.now(),
    });
    return null;
  },
});

export const reopenWeek = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    weekStart: v.number(),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { token, userId, weekStart: anyTime, reason }) => {
    const access = await requireAccess(ctx, token, "time.edit.all");
    refuseOwnTime(access, userId);
    const why = requireReason(reason, "the week is being reopened");
    const weekStart = shopWeekStart(anyTime);
    const approval = await approvalOf(ctx, userId, weekStart);
    if (approval?.status !== "approved") refuse("That week is not approved.");
    await ctx.db.insert("timesheetApprovals", {
      userId,
      weekStart,
      status: "reopened",
      by: access.user._id,
      at: Date.now(),
      reason: why,
    });
    return null;
  },
});

type WorkSide = NonNullable<Doc<"timeEdits">["before"]>;

async function personName(ctx: Ctx, userId: Id<"adminUsers">) {
  const user = await ctx.db.get(userId);
  return user ? shownName(user) : "(removed)";
}

/** What one side of a correction was on: a job's number, "Shop time" or
 * "Break". Undefined for a row written before corrections always recorded it. */
async function workLabel(
  ctx: Ctx,
  side: WorkSide | undefined,
): Promise<string | undefined> {
  if (!side?.kind) return undefined;
  if (side.kind === "break") return "Break";
  if (!side.jobId) return "Shop time";
  const job = await ctx.db.get(side.jobId);
  if (!job) return "a removed job";
  return isArchived(job) ? `${job.number} (archived)` : job.number;
}

/** Every job a person has been on, now or before, that is not archived: where
 * a correction may move their time. Only for people who correct time. */
export const jobsOf = query({
  args: { token: v.string(), userId: v.id("adminUsers") },
  handler: async (ctx, { token, userId }) => {
    await requireAccess(ctx, token, "time.edit.all");
    const rows = await ctx.db
      .query("jobAssignments")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const seen = new Set<Id<"jobs">>();
    const jobs: NonNullable<Awaited<ReturnType<typeof jobLabel>>>[] = [];
    for (const row of rows) {
      if (seen.has(row.jobId)) continue;
      seen.add(row.jobId);
      const job = await ctx.db.get(row.jobId);
      if (!job || isArchived(job)) continue;
      const label = await jobLabel(ctx, row.jobId);
      if (label) jobs.push(label);
    }
    return jobs.sort((a, b) => a.number.localeCompare(b.number));
  },
});

const correctedWork = v.union(
  v.object({ kind: v.literal("shop") }),
  v.object({ kind: v.literal("job"), jobId: v.id("jobs") }),
);

/** The entry as the person correcting it saw it when they opened the form. */
const seenEntry = v.object({
  startedAt: v.number(),
  endedAt: v.optional(v.number()),
  jobId: v.optional(v.id("jobs")),
});

/** Refuse a correction made from an out-of-date screen: it would undo what
 * someone else saved in the meantime without telling anyone. */
function assertUnchanged(
  entry: Doc<"timeEntries">,
  seen: Infer<typeof seenEntry>,
): void {
  if (
    entry.startedAt !== seen.startedAt ||
    entry.endedAt !== seen.endedAt ||
    entry.jobId !== seen.jobId
  ) {
    refuse(
      "Nothing was saved. Someone else changed this time after you opened it. Cancel, then open it again.",
    );
  }
}

/** Worked time in a shift, breaks aside. A stretch still running counts up to
 * now. */
async function workedMs(ctx: Ctx, shiftId: Id<"shifts">): Promise<number> {
  const now = Date.now();
  const entries = await ctx.db
    .query("timeEntries")
    .withIndex("by_shift", (q) => q.eq("shiftId", shiftId))
    .collect();
  return entries
    .filter((e) => e.kind !== "break")
    .reduce((sum, e) => sum + (e.endedAt ?? now) - e.startedAt, 0);
}

/** Refuse times a typed-in entry could not have. */
function requireSpan(startedAt: number, endedAt: number): void {
  requireDate(startedAt, "The start time");
  requireDate(endedAt, "The end time");
  if (endedAt <= startedAt) refuse("An entry has to end after it starts.");
  if (endedAt > Date.now()) refuse("An entry cannot end in the future.");
  if (endedAt - startedAt > MAX_TYPED_MS) {
    refuse("One entry can be 24 hours at most. Put each day on its own.");
  }
}

/**
 * Hours nobody punched, put in by hand: a forgotten clock-in, a day worked
 * with no phone. It is a shift of its own with no punch locations. A break
 * goes into the gap it left in a shift, since a break on its own means
 * nothing. The trail records who added it and why.
 */
export const addEntry = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    startedAt: v.number(),
    endedAt: v.number(),
    work: v.union(correctedWork, v.object({ kind: v.literal("break") })),
    reason: v.string(),
  },
  returns: v.id("timeEntries"),
  handler: async (ctx, { token, userId, endedAt, work, reason, ...typed }) => {
    const access = await requireAccess(ctx, token, "time.edit.all");
    refuseOwnTime(access, userId);
    const why = requireReason(reason, "the time is being added");
    if (!(await ctx.db.get(userId))) refuse("That person no longer exists.");
    requireSpan(typed.startedAt, endedAt);
    await assertWeeksOpen(ctx, userId, typed.startedAt, endedAt);
    const startedAt = await startClearOfOthers(
      ctx,
      userId,
      typed.startedAt,
      endedAt,
    );
    if (work.kind === "job") await assertHasBeenOnJob(ctx, userId, work.jobId);

    const around =
      work.kind === "break"
        ? await shiftAround(ctx, userId, startedAt, endedAt)
        : null;
    if (work.kind === "break" && !around) {
      refuse("A break has to fall inside a shift, between two times worked.");
    }
    const shiftId =
      around?._id ??
      (await ctx.db.insert("shifts", { userId, startedAt, endedAt }));
    const entryId = await ctx.db.insert("timeEntries", {
      shiftId,
      userId,
      ...work,
      startedAt,
      endedAt,
    });
    await ctx.db.insert("timeEdits", {
      entryId,
      userId,
      editedBy: access.user._id,
      reason: why,
      after: { startedAt, endedAt, ...work },
      at: Date.now(),
    });
    return entryId;
  },
});

/** The person's shift that starts before this time and ends after it. */
async function shiftAround(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  startedAt: number,
  endedAt: number,
): Promise<Doc<"shifts"> | null> {
  // A person's shifts never overlap, so only the last one before it can.
  const shift = await ctx.db
    .query("shifts")
    .withIndex("by_user_start", (q) =>
      q.eq("userId", userId).lt("startedAt", startedAt),
    )
    .order("desc")
    .first();
  return shift && (shift.endedAt ?? Date.now()) > endedAt ? shift : null;
}

/** Take out time that was never worked. The trail keeps what it said. */
export const removeEntry = mutation({
  args: {
    token: v.string(),
    entryId: v.id("timeEntries"),
    seen: seenEntry,
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { token, entryId, seen, reason }) => {
    const access = await requireAccess(ctx, token, "time.edit.all");
    const why = requireReason(reason, "the time is being removed");
    const entry = await ctx.db.get(entryId);
    if (!entry) refuse("That entry no longer exists.");
    refuseOwnTime(access, entry.userId);
    if (entry.endedAt === undefined) {
      refuse("That entry is still running. Close the shift instead.");
    }
    assertUnchanged(entry, seen);
    await assertWeeksOpen(ctx, entry.userId, entry.startedAt, entry.endedAt);
    const was = await ctx.db.get(entry.shiftId);
    await ctx.db.delete(entry._id);
    await fitShiftToEntries(ctx, entry.shiftId);
    const now = await ctx.db.get(entry.shiftId);
    // A punch's location goes with the punch: the shift's new edge isn't it.
    // The trail keeps where it was made.
    const lostIn = was?.startedAt !== now?.startedAt;
    const lostOut = !now || was?.endedAt !== now.endedAt;
    if (now) {
      await ctx.db.patch(now._id, {
        ...(lostIn ? { clockInLocation: undefined } : {}),
        ...(lostOut ? { clockOutLocation: undefined } : {}),
      });
    }
    await ctx.db.insert("timeEdits", {
      entryId,
      userId: entry.userId,
      editedBy: access.user._id,
      reason: why,
      before: {
        startedAt: entry.startedAt,
        endedAt: entry.endedAt,
        kind: entry.kind,
        jobId: entry.jobId,
        clockInLocation: lostIn ? was?.clockInLocation : undefined,
        clockOutLocation: lostOut ? was?.clockOutLocation : undefined,
      },
      at: Date.now(),
    });
    return null;
  },
});

export const editEntry = mutation({
  args: {
    token: v.string(),
    entryId: v.id("timeEntries"),
    seen: seenEntry,
    startedAt: v.number(),
    endedAt: v.number(),
    // Moves the entry between shop time and a job. Breaks stay breaks.
    work: v.optional(correctedWork),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (
    ctx,
    { token, entryId, seen, endedAt, work, reason, ...typed },
  ) => {
    const access = await requireAccess(ctx, token, "time.edit.all");
    const why = requireReason(reason, "the time is changing");
    requireSpan(typed.startedAt, endedAt);
    const entry = await ctx.db.get(entryId);
    if (!entry) refuse("That entry no longer exists.");
    refuseOwnTime(access, entry.userId);
    if (entry.endedAt === undefined) {
      refuse("That entry is still running. Close the shift instead.");
    }
    assertUnchanged(entry, seen);
    // Every week it was in and every week it moves to must be open.
    await assertWeeksOpen(ctx, entry.userId, entry.startedAt, entry.endedAt);
    await assertWeeksOpen(ctx, entry.userId, typed.startedAt, endedAt);
    const startedAt = await startClearOfOthers(
      ctx,
      entry.userId,
      typed.startedAt,
      endedAt,
      entry._id,
    );
    if (work && entry.kind === "break") refuse("A break stays a break.");
    // Time already on an archived job may stay there while its hours change.
    if (work?.kind === "job" && work.jobId !== entry.jobId) {
      await assertHasBeenOnJob(ctx, entry.userId, work.jobId);
    }
    const before = { kind: entry.kind, jobId: entry.jobId };
    const after = work
      ? {
          kind: work.kind,
          jobId: work.kind === "job" ? work.jobId : undefined,
        }
      : before;
    if (
      startedAt === entry.startedAt &&
      endedAt === entry.endedAt &&
      after.kind === before.kind &&
      after.jobId === before.jobId
    ) {
      refuse("Nothing is different yet. Change the time or the work first.");
    }

    const workedBefore = await workedMs(ctx, entry.shiftId);
    await ctx.db.patch(entry._id, { startedAt, endedAt, ...after });
    const worked = await workedMs(ctx, entry.shiftId);
    // One already too long can still be corrected step by step.
    if (worked > MAX_TYPED_MS && worked > workedBefore) {
      refuse("That would put more than 24 hours of work in one shift.");
    }
    await ctx.db.insert("timeEdits", {
      entryId,
      userId: entry.userId,
      editedBy: access.user._id,
      reason: why,
      before: {
        startedAt: entry.startedAt,
        endedAt: entry.endedAt,
        ...before,
      },
      after: { startedAt, endedAt, ...after },
      at: Date.now(),
    });

    await fitShiftToEntries(ctx, entry.shiftId);
    return null;
  },
});

/** Keep a shift spanning exactly its entries after one of them changes: still
 * open while one is running, gone when none are left. */
async function fitShiftToEntries(
  ctx: MutationCtx,
  shiftId: Id<"shifts">,
): Promise<void> {
  const entries = await ctx.db
    .query("timeEntries")
    .withIndex("by_shift", (q) => q.eq("shiftId", shiftId))
    .collect();
  if (entries.length === 0) {
    await ctx.db.delete(shiftId);
    return;
  }
  const ends = entries.flatMap((e) => e.endedAt ?? []);
  await ctx.db.patch(shiftId, {
    startedAt: Math.min(...entries.map((e) => e.startedAt)),
    endedAt: ends.length === entries.length ? Math.max(...ends) : undefined,
  });
}

/**
 * Close a shift someone forgot to clock out of, at the time they really left.
 * HR only, with a reason, recorded in the edit trail like any correction. The
 * shift gets no clock-out location: nobody punched.
 */
export const closeShift = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    endedAt: v.number(),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { token, userId, endedAt, reason }) => {
    const access = await requireAccess(ctx, token, "time.edit.all");
    refuseOwnTime(access, userId);
    const why = requireReason(reason, "the shift is being closed");
    const shift = await openShiftOf(ctx, userId);
    if (!shift) refuse("They are not clocked in.");
    const entry = await openEntryOf(ctx, shift._id);
    if (!entry) refuse("That shift has no running entry.");
    requireDate(endedAt, "The end time");
    if (endedAt <= entry.startedAt)
      refuse("An entry has to end after it starts.");
    if (endedAt > Date.now()) refuse("A shift cannot end in the future.");
    if (endedAt - entry.startedAt > MAX_TYPED_MS) {
      refuse("One entry can be 24 hours at most. Check the day it ended.");
    }
    await assertWeeksOpen(ctx, userId, entry.startedAt, endedAt);
    await ctx.db.patch(entry._id, { endedAt });
    if ((await workedMs(ctx, shift._id)) > MAX_TYPED_MS) {
      refuse(
        "That would put more than 24 hours of work in one shift. Correct its earlier times first, or check the day it ended.",
      );
    }
    const { startedAt, kind, jobId } = entry;
    await ctx.db.insert("timeEdits", {
      entryId: entry._id,
      userId,
      editedBy: access.user._id,
      reason: why,
      before: { startedAt, kind, jobId },
      after: { startedAt, endedAt, kind, jobId },
      at: Date.now(),
    });
    await fitShiftToEntries(ctx, shift._id);
    return null;
  },
});

// --- Pay --------------------------------------------------------------------

/** A person's rates in the order they were set, which `rateOn` relies on. */
const ratesOf = (ctx: Ctx, userId: Id<"adminUsers">) =>
  ctx.db
    .query("payRates")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();

export const payRates = query({
  args: { token: v.string(), userId: v.id("adminUsers") },
  handler: async (ctx, { token, userId }) => {
    await requireAccess(ctx, token, "wages.read");
    const rates = await ratesOf(ctx, userId);
    return rates
      .map(({ centsPerHour, effectiveFrom, setAt }) => ({
        centsPerHour,
        effectiveFrom,
        setAt,
      }))
      .sort((a, b) => b.effectiveFrom - a.effectiveFrom || b.setAt - a.setAt);
  },
});

export const setPayRate = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    centsPerHour: v.number(),
    effectiveFrom: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { token, userId, centsPerHour, effectiveFrom }) => {
    const access = await requireAccess(ctx, token, "wages.write");
    if (userId === access.user._id) refuse("Nobody sets their own pay rate.");
    if (!isPayRate(centsPerHour)) {
      refuse("A pay rate must be from one cent to $1,000 an hour.");
    }
    if (!(await ctx.db.get(userId))) refuse("That person no longer exists.");
    requireDate(effectiveFrom, "The start date");
    // Rates change on pay-week boundaries, so no week is paid at two rates:
    // a date mid-week takes effect from the next Monday.
    const weekOf = shopWeekStart(effectiveFrom);
    const from = weekOf === effectiveFrom ? weekOf : nextWeekStart(weekOf);
    const rates = await ratesOf(ctx, userId);
    const next = [...rates, { centsPerHour, effectiveFrom: from }];
    const approvals = await ctx.db
      .query("timesheetApprovals")
      .withIndex("by_user_week", (q) =>
        q.eq("userId", userId).gte("weekStart", from),
      )
      .collect();
    for (const week of new Set(approvals.map((a) => a.weekStart))) {
      const was = rateOn(rates, week);
      // Filling in a rate nobody had set changes no pay that was approved.
      if (was === null || was === rateOn(next, week)) continue;
      if ((await approvalOf(ctx, userId, week))?.status === "approved") {
        refuse(
          "That would change the pay for a week that is already approved. Reopen the week first, or pick a later start.",
        );
      }
    }
    await ctx.db.insert("payRates", {
      userId,
      centsPerHour,
      effectiveFrom: from,
      setBy: access.user._id,
      setAt: Date.now(),
    });
    return null;
  },
});

/** The week's payroll as CSV: everyone with time that week, with their rate. */
export const payrollCsv = query({
  args: { token: v.string(), weekStart: v.number() },
  returns: v.string(),
  handler: async (ctx, { token, weekStart: anyTime }) => {
    await requireAccess(ctx, token, "wages.read");
    const now = Date.now();
    const weekStart = shopWeekStart(anyTime);
    const weekEnd = nextWeekStart(weekStart);
    const rows = [];
    for (const person of await ctx.db.query("adminUsers").collect()) {
      const entries = await entriesTouching(
        ctx,
        person._id,
        weekStart,
        weekEnd,
      );
      const totals = weekTotals(entries, weekStart, now);
      if (totals.workedMinutes === 0) continue;
      const rates = await ratesOf(ctx, person._id);
      rows.push({
        name: shownName(person),
        email: person.email,
        regularMinutes: totals.regularMinutes,
        overtimeMinutes: totals.overtimeMinutes,
        centsPerHour: rateOn(rates, weekStart),
        approved:
          (await approvalOf(ctx, person._id, weekStart))?.status === "approved",
      });
    }
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return buildPayrollCsv(weekLabel(weekStart), rows);
  },
});

// --- Seed -------------------------------------------------------------------

/**
 * Record a shift with explicit times. Internal only: the local and preview
 * seed uses it to lay down past weeks, since punching always stamps "now".
 * Entries must run back to back, at most the last may be open, and nothing
 * may overlap time the person already has.
 */
export const recordShift = internalMutation({
  args: {
    userId: v.id("adminUsers"),
    entries: v.array(
      v.object({
        kind: v.union(v.literal("shop"), v.literal("job"), v.literal("break")),
        jobId: v.optional(v.id("jobs")),
        startedAt: v.number(),
        endedAt: v.optional(v.number()),
      }),
    ),
    clockInLocation: v.optional(punchLocationValidator),
    clockOutLocation: v.optional(punchLocationValidator),
  },
  returns: v.id("shifts"),
  handler: async (ctx, { userId, entries, ...where }) => {
    const firstEntry = entries[0];
    const lastEntry = entries.at(-1);
    if (!firstEntry || !lastEntry) refuse("A shift needs at least one entry.");
    entries.forEach((e, i) => {
      const next = entries[i + 1];
      if (e.endedAt !== undefined && e.endedAt <= e.startedAt) {
        refuse("An entry has to end after it starts.");
      }
      if (next && e.endedAt !== next.startedAt) {
        refuse("Entries in a shift run back to back.");
      }
      if ((e.kind === "job") !== (e.jobId !== undefined)) {
        refuse("Job time names its job, and only job time does.");
      }
    });
    for (const e of entries) {
      if (e.jobId) await assertHasBeenOnJob(ctx, userId, e.jobId);
    }
    const open = lastEntry.endedAt === undefined;
    if (open && (await openShiftOf(ctx, userId))) {
      refuse("Already clocked in.");
    }
    const end = lastEntry.endedAt ?? Number.MAX_SAFE_INTEGER;
    const clash = await entriesTouching(ctx, userId, firstEntry.startedAt, end);
    if (clash.length) refuse("That shift would overlap time already recorded.");

    const shiftId = await ctx.db.insert("shifts", {
      userId,
      startedAt: firstEntry.startedAt,
      endedAt: lastEntry.endedAt,
      clockInLocation:
        where.clockInLocation && punchLocation(where.clockInLocation),
      clockOutLocation:
        where.clockOutLocation && punchLocation(where.clockOutLocation),
    });
    for (const e of entries) {
      await ctx.db.insert("timeEntries", { shiftId, userId, ...e });
    }
    return shiftId;
  },
});
