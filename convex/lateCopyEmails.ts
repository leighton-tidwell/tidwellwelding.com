import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { sendAccountEmail } from "./accountEmails";
import { isSigningDeveloper, statusOf } from "./lib/access";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "./lib/server";

/** The email that says a signature still has no copy a day after signing. */

/** Every word of it. The owner approved them: a changed character needs a new
 * yes. */
const SUBJECT = "A signed copy isn't ready";
const TEXT =
  "A signed copy isn't ready a day after signing. The signature is saved. Sign in to the site to see which one.";
const EMAIL = { subject: SUBJECT, text: TEXT, html: `<p>${TEXT}</p>` };

const HOUR = 60 * 60 * 1000;
/** How long after signing somebody is told. */
export const TOLD_AFTER = 24 * HOUR;
/** The most emails one run sends. */
export const MOST_EMAILS = 5;
/** How long a copy belongs to the run that took it: longer than an action can go
 * on, and shorter than the hour until the next run. */
export const TAKEN_FOR = HOUR / 2;

const job = { jobId: v.id("signCopyJobs") };

/** The one place that says who gets it: the account in
 * `ADMIN_SIGNING_DEVELOPER_ID`, while it is an active Developer. Nobody else
 * stands in for it. `ADMIN_OWNER_ID` plays no part, so a mistake there can't
 * stop the email. */
async function reader(ctx: QueryCtx): Promise<Doc<"adminUsers"> | null> {
  const setting = process.env.ADMIN_SIGNING_DEVELOPER_ID ?? "";
  const id = ctx.db.normalizeId("adminUsers", setting);
  const user = id && (await ctx.db.get(id));
  if (!user || !isSigningDeveloper(user)) return null;
  return statusOf(user) === "active" ? user : null;
}

/** Takes the next copies to tell about, so that two runs at once never take the
 * same one: first those nobody tried to tell about, then those whose last try is
 * longest ago. One that fails each time can't keep the others waiting. */
export const take = internalMutation({
  args: {},
  returns: v.array(job.jobId),
  handler: async (ctx) => {
    const now = Date.now();
    const late = await ctx.db
      .query("signCopyJobs")
      .withIndex("by_done_queued", (q) =>
        q.eq("doneAt", undefined).lte("queuedAt", now - TOLD_AFTER),
      )
      .collect();
    const all = await Promise.all(
      late.map(async ({ _id: jobId }) => {
        const row = await ctx.db
          .query("lateCopyEmails")
          .withIndex("by_job", (q) => q.eq("jobId", jobId))
          .unique();
        return { jobId, row, takenAt: row?.takenAt ?? 0 };
      }),
    );
    const next = all
      .filter(({ row, takenAt }) => !row?.sentAt && now - takenAt >= TAKEN_FOR)
      .sort((a, b) => a.takenAt - b.takenAt)
      .slice(0, MOST_EMAILS);
    for (const { jobId, row } of next) {
      if (row) await ctx.db.patch(row._id, { takenAt: now });
      else await ctx.db.insert("lateCopyEmails", { jobId, takenAt: now });
    }
    return next.map(({ jobId }) => jobId);
  },
});

/** For the moment right before sending: whether the copy is still missing, and the
 * address as it is now. */
export const look = internalQuery({
  args: job,
  returns: v.object({
    missing: v.boolean(),
    to: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, { jobId }) => {
    const row = await ctx.db.get(jobId);
    const user = await reader(ctx);
    return {
      missing: row !== null && row.doneAt === undefined,
      to: user?.email ?? null,
    };
  },
});

/** Notes that the email went out, so that nobody is told twice. */
export const sent = internalMutation({
  args: job,
  returns: v.null(),
  handler: async (ctx, { jobId }) => {
    const row = await ctx.db
      .query("lateCopyEmails")
      .withIndex("by_job", (q) => q.eq("jobId", jobId))
      .unique();
    if (row) await ctx.db.patch(row._id, { sentAt: Date.now() });
    return null;
  },
});

/** Every hour, sends one email for each copy that is a day late. One that was
 * refused, or that may not have arrived, is sent again by the next run: twice is
 * better than never. The log never says which copy it is. */
export const send = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const jobs = await ctx.runMutation(internal.lateCopyEmails.take, {});
    // One after the other, because Resend refuses too many at once.
    for (const jobId of jobs) {
      try {
        const { missing, to } = await ctx.runQuery(
          internal.lateCopyEmails.look,
          { jobId },
        );
        if (!missing) continue;
        if (to === null) {
          console.warn(
            "ADMIN_SIGNING_DEVELOPER_ID names no active Developer. Nobody was told about a late signed copy.",
          );
          break;
        }
        const outcome = await sendAccountEmail(ctx, { to, ...EMAIL });
        if (outcome !== "sent") continue;
        await ctx.runMutation(internal.lateCopyEmails.sent, { jobId });
      } catch {
        // Without the error, which could name the copy. The others still go out.
        console.error("An email about a late signed copy failed.");
      }
    }
    return null;
  },
});
