import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import { requireAccess } from "./lib/access";
import {
  type ArchivableId,
  type ArchivableRef,
  archivableValidator,
  assertNotBilledTwice,
  hasPayment,
  isArchived,
  liveInvoiceOf,
  liveQuoteFor,
} from "./lib/archive";
import {
  archivedParent,
  findRoot,
  parentFirst,
  parentValidator,
  planAll,
  planValidator,
  refusalValidator,
  rootValidator,
  seesJobs,
  whyPaid,
} from "./lib/archiveAll";
import { writeAudit } from "./lib/audit";
import { requireJobScope } from "./lib/jobs";
import { assertMilestoneStillFits } from "./lib/milestones";
import { ARCHIVE_NEEDS } from "./lib/permissions";
import { quoteNoun } from "./lib/proposals";
import {
  ARCHIVE_REASONS,
  reasonValidator,
  refuseUnusedReason,
  requireArchiveReason,
  requireReason,
} from "./lib/reason";
import { moveOffJob } from "./timeClock";

/** Archive a record or restore it, alone or, for a customer or a job, with
 * everything on it. What archiving means is in convex/lib/archive.ts, and what
 * goes with what in convex/lib/archiveAll.ts. */

async function assertMayArchive(ctx: MutationCtx, record: ArchivableRef) {
  if (record.kind === "quote") {
    const quote = await ctx.db.get(record.id);
    const invoice = await liveInvoiceOf(ctx, record.id);
    if (quote && invoice) {
      throw new ConvexError(
        `Invoice ${invoice.number} bills this ${quoteNoun(quote)}. Void or archive the invoice first.`,
      );
    }
  }
  if (record.kind === "invoice") {
    const invoice = await ctx.db.get(record.id);
    if (invoice && hasPayment(invoice)) {
      throw new ConvexError(`This invoice ${whyPaid(invoice)}`);
    }
  }
}

async function assertMayRestore(ctx: MutationCtx, record: ArchivableRef) {
  if (record.kind === "quote") {
    const quote = await ctx.db.get(record.id);
    const other = quote?.requestId
      ? await liveQuoteFor(ctx, quote.requestId)
      : null;
    if (other) {
      throw new ConvexError(
        `Quote ${other.number} already answers the same request. Archive it first.`,
      );
    }
  }
  if (record.kind === "invoice") {
    const invoice = await ctx.db.get(record.id);
    if (invoice && invoice.status !== "void") {
      await assertNotBilledTwice(ctx, invoice, invoice._id);
      await assertMilestoneStillFits(ctx, invoice);
    }
  }
}

/** The record, for a caller who may archive this kind, and the job they have to
 * be able to open for it. */
async function loadRecord(
  ctx: Pick<QueryCtx, "db">,
  token: string,
  record: ArchivableRef,
) {
  const access = await requireAccess(ctx, token, ARCHIVE_NEEDS[record.kind]);
  // Only people who see every packing slip can open one.
  if (record.kind === "slip") await requireAccess(ctx, token, "jobs.read.all");
  const id: ArchivableId = record.id;
  const existing = await ctx.db.get(id);
  if (!existing) throw new Error("That record no longer exists");
  let jobId: Id<"jobs"> | undefined;
  if (record.kind === "job") jobId = record.id;
  // Every website request is open to the inbox, whatever job it became.
  else if (record.kind !== "request" && "jobId" in existing) {
    jobId = existing.jobId;
  }
  return { access, existing, jobId };
}

const JOB_GOES_WHOLE =
  "Reload this page. A job is now archived and restored with everything on it.";

export const set = mutation({
  args: {
    token: v.string(),
    record: archivableValidator,
    archived: v.boolean(),
    /** Tabs from before it was asked for don't send it, and are refused. */
    reason: v.optional(reasonValidator),
  },
  returns: v.null(),
  handler: async (ctx, { token, record, archived, reason }) => {
    const { access, existing, jobId } = await loadRecord(ctx, token, record);
    await requireJobScope(ctx, token, jobId);
    const { user } = access;
    // Only tabs from before a job took everything on it with it ask for this.
    if (record.kind === "job") throw new ConvexError(JOB_GOES_WHOLE);
    if (isArchived(existing) === archived) {
      refuseUnusedReason(reason);
      return null;
    }
    if (archived) await assertMayArchive(ctx, record);
    else {
      const parent = await archivedParent(ctx, access, existing);
      if (parent) throw new ConvexError(parentFirst(parent));
      await assertMayRestore(ctx, record);
    }
    const why = archived
      ? requireArchiveReason(reason)
      : requireReason(reason, "you are restoring it");
    const archivedAt = archived ? Date.now() : undefined;
    await ctx.db.patch(existing._id, {
      archivedAt,
      archivedBy: archived ? user._id : undefined,
    });
    await writeAudit(ctx, {
      actorId: user._id,
      action: `${record.kind}.${archived ? "archive" : "restore"}`,
      recordId: existing._id,
      before: { archivedAt: existing.archivedAt },
      after: { archivedAt },
      reason: why,
    });
    return null;
  },
});

/** What archiving or restoring a customer or a job would do now, for the screen
 * that asks. */
export const preview = query({
  args: {
    token: v.string(),
    // A string: the id comes from the page's address, which can hold anything.
    root: v.object({
      kind: v.union(v.literal("customer"), v.literal("job")),
      id: v.string(),
    }),
  },
  returns: v.union(
    v.object({
      label: v.string(),
      archived: v.boolean(),
      plan: v.union(planValidator, refusalValidator),
    }),
    v.null(),
  ),
  handler: async (ctx, { token, root }) => {
    const found = await findRoot(ctx, token, root);
    if (!found) return null;
    const plan = await planAll(ctx, found);
    return {
      label: found.label,
      archived: found.archived,
      plan: "refused" in plan ? plan : plan.shown,
    };
  },
});

/** Archive or restore a customer or a job with everything on it, all or
 * nothing. `seen` is what the preview said when the person agreed to it. */
export const setAll = mutation({
  args: {
    token: v.string(),
    root: rootValidator,
    archived: v.boolean(),
    seen: v.string(),
    reason: reasonValidator,
  },
  returns: v.null(),
  handler: async (ctx, { token, root, archived, seen, reason }) => {
    const found = await findRoot(ctx, token, root);
    if (!found) {
      throw new ConvexError(
        `That ${root.kind} no longer exists, or you can't open it.`,
      );
    }
    const { access } = found;
    if (found.archived === archived) {
      refuseUnusedReason(reason);
      return null;
    }
    const why = archived
      ? requireArchiveReason(reason)
      : requireReason(reason, "you are restoring it");
    const plan = await planAll(ctx, found);
    if ("refused" in plan) {
      const { refused } = plan;
      throw new ConvexError(
        typeof refused === "string" ? refused : parentFirst(refused),
      );
    }
    const [blocker] = plan.shown.blockers;
    if (blocker) throw new ConvexError(`${blocker.label} ${blocker.why}`);
    if (plan.shown.seen !== seen) {
      throw new ConvexError(
        `Nothing was ${archived ? "archived" : "restored"}. Something on this ${root.kind} changed since you opened the list. Check the new list first.`,
      );
    }

    const actorId = access.user._id;
    // Without the note: a worker reads this on their own timesheet, and may not
    // open the record the note is about.
    const picked = typeof why === "string" ? why : ARCHIVE_REASONS[why.kind];
    const what = root.kind === "job" ? "job" : "job's customer";
    for (const { user, jobId } of plan.running) {
      await moveOffJob(ctx, user._id, jobId, {
        userId: actorId,
        archived: `The ${what} was archived. Reason picked: ${picked}.`,
      });
    }
    const archivedAt = archived ? Date.now() : undefined;
    const archiveBatch = archived ? crypto.randomUUID() : undefined;
    const fields = {
      archivedAt,
      archivedBy: archived ? actorId : undefined,
      archiveBatch,
    };
    const verb = archived ? "archive" : "restore";
    for (const { kind, doc } of plan.rows) {
      await ctx.db.patch(doc._id, fields);
      await writeAudit(ctx, {
        actorId,
        action: `${kind}.${verb}`,
        recordId: doc._id,
        before: { archivedAt: doc.archivedAt },
        after: { archivedAt, with: root },
        reason: why,
      });
    }
    if (root.kind === "job") {
      await ctx.db.patch(root.id, fields);
    } else {
      await ctx.db.patch(root.id, {
        status: archived ? "archived" : "active",
        archiveBatch,
        updatedAt: Date.now(),
      });
    }
    await writeAudit(ctx, {
      actorId,
      action: `${root.kind}.${verb}`,
      recordId: root.id,
      before: { archived: !archived },
      after: { archived },
      reason: why,
    });
    return null;
  },
});

/** The archived customer or job that an archived record comes back with, or
 * null when it can be restored by itself. "hidden" when it is on a job the
 * caller can't open: they may still be reading its page, but can't restore it. */
export const parent = query({
  args: { token: v.string(), record: archivableValidator },
  returns: v.union(parentValidator, v.literal("hidden"), v.null()),
  handler: async (ctx, { token, record }) => {
    const { access, existing, jobId } = await loadRecord(ctx, token, record);
    if (jobId && !(await seesJobs(ctx, access, [jobId]))) return "hidden";
    return isArchived(existing)
      ? await archivedParent(ctx, access, existing)
      : null;
  },
});
