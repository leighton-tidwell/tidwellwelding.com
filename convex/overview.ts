import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { type QueryCtx, query } from "./_generated/server";
import { requireWidest } from "./lib/access";
import { isArchived, isLive } from "./lib/archive";
import { customerName } from "./lib/customers";
import { addDays, dayOf, dayToInstant } from "./lib/dates";
import { totalsFor } from "./lib/financials";
import {
  billedByMonth,
  chartsFrom,
  owedByAge,
  quotesThisYear,
} from "./lib/overview";
import { entryMinutes, shopDayStart } from "./lib/timesheet";

/** Who may open the Overview: anyone who may see a part of it. Each part comes
 * back null to someone who may see only the other, so the page can leave it
 * out. They are read apart, so one with too much to add up can't take the
 * other down. */
const requireOverview = (ctx: QueryCtx, token: string) =>
  requireWidest(ctx, token, ["financials.read", "time.read.all"]);

/** How far a caller's day may be from the server's: a wrong time zone, or a
 * page left open overnight. An older one would only read more records. */
const DAYS_APART = 2;

export const money = query({
  args: {
    token: v.string(),
    // The shop's day, "YYYY-MM-DD", by the caller's clock, as the lists behind
    // the charts have it. A query runs again only when a record or an argument
    // changes, so by its own clock a page left open would keep yesterday.
    day: v.string(),
  },
  handler: async (ctx, { token, day }) => {
    const access = await requireOverview(ctx, token);
    const noon = dayToInstant(day);
    const today = dayOf(Date.now());
    if (
      noon === null ||
      dayOf(noon) < addDays(today, -DAYS_APART) ||
      dayOf(noon) > addDays(today, DAYS_APART)
    ) {
      throw new ConvexError("That is not a date.");
    }
    return access.permissions.has("financials.read")
      ? await moneyFigures(ctx, noon)
      : null;
  },
});

export const hours = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const access = await requireOverview(ctx, token);
    return access.permissions.has("time.read.all")
      ? await hoursByJob(
          ctx,
          Date.now(),
          access.permissions.has("jobs.read.all"),
        )
      : null;
  },
});

const priced = <T extends Doc<"invoices"> | Doc<"shopQuotes">>(records: T[]) =>
  records
    .filter(isLive)
    .map((record) => ({ ...record, totals: totalsFor(record) }));

/** Reads this year and the last six months by date, and everything still owed
 * however old it is. */
async function moneyFigures(ctx: QueryCtx, now: number) {
  const from = shopDayStart(dayToInstant(chartsFrom(now)) as number);
  const invoices = priced(
    await ctx.db
      .query("invoices")
      .withIndex("by_issuedAt", (q) => q.gte("issuedAt", from))
      .collect(),
  );
  const unpaid = priced(
    await ctx.db
      .query("invoices")
      .withIndex("by_status", (q) => q.eq("status", "sent"))
      .collect(),
  );
  const offers = priced(
    await ctx.db
      .query("shopQuotes")
      .withIndex("by_issuedAt", (q) => q.gte("issuedAt", from))
      .collect(),
  );
  // So "none sent yet" and "none lately" can be told apart.
  const everPaid = await ctx.db
    .query("invoices")
    .withIndex("by_status", (q) => q.eq("status", "paid"))
    .filter((q) => q.eq(q.field("archivedAt"), undefined))
    .first();
  return {
    everBilled: unpaid.length > 0 || everPaid !== null,
    billed: billedByMonth(invoices, now),
    owed: owedByAge(unpaid, now),
    quotes: quotesThisYear(
      offers.filter(({ proposal }) => !proposal),
      now,
    ),
    proposals: quotesThisYear(
      offers.filter(({ proposal }) => proposal),
      now,
    ),
  };
}

const MOST = 5;

/** The jobs under way with the most hours on them. Each adds up the way its
 * own page does (timeClock.jobHours). A timesheet names the job, but not whose
 * it is, so that is left out for someone who may not read jobs. */
async function hoursByJob(ctx: QueryCtx, now: number, readsJobs: boolean) {
  const jobs = [];
  for (const job of await ctx.db
    .query("jobs")
    .withIndex("by_status", (q) => q.eq("status", "in_progress"))
    .collect()) {
    if (isArchived(job)) continue;
    const entries = await ctx.db
      .query("timeEntries")
      .withIndex("by_job", (q) => q.eq("jobId", job._id))
      .collect();
    jobs.push({
      job,
      minutes: entries.reduce((sum, e) => sum + entryMinutes(e, now), 0),
    });
  }
  jobs.sort((a, b) => b.minutes - a.minutes);
  const most = [];
  for (const { job, minutes } of jobs.slice(0, MOST)) {
    if (minutes === 0) break;
    most.push({
      _id: job._id,
      number: job.number,
      title: job.title,
      customerName: readsJobs
        ? customerName(await ctx.db.get(job.customerId))
        : null,
      minutes,
    });
  }
  return {
    jobCount: jobs.length,
    totalMinutes: jobs.reduce((sum, { minutes }) => sum + minutes, 0),
    most,
  };
}
