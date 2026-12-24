import { ConvexError, v } from "convex/values";
import { type MutationCtx, mutation } from "./_generated/server";
import { requireAccess, requireWidest } from "./lib/access";
import {
  type ArchivableId,
  type ArchivableRef,
  archivableValidator,
  assertNotBilledTwice,
  isArchived,
  liveInvoiceOf,
  liveQuoteFor,
} from "./lib/archive";
import { writeAudit } from "./lib/audit";
import { requireJobScope } from "./lib/jobs";
import { JOB_READ, type Permission } from "./lib/permissions";
import {
  reasonValidator,
  refuseUnusedReason,
  requireArchiveReason,
  requireReason,
} from "./lib/reason";

/** Archive a record or restore it. What archiving means is in
 * convex/lib/archive.ts. */

/** Whoever may change a record may archive it. */
const NEEDS: Record<ArchivableRef["kind"], Permission> = {
  request: "quotes.inbox",
  job: "jobs.write",
  quote: "financials.write",
  invoice: "financials.write",
  slip: "jobs.write",
};

async function assertMayArchive(ctx: MutationCtx, record: ArchivableRef) {
  if (record.kind === "job") {
    const entries = await ctx.db
      .query("timeEntries")
      .withIndex("by_job", (q) => q.eq("jobId", record.id))
      .collect();
    if (entries.some((entry) => entry.endedAt === undefined)) {
      throw new ConvexError(
        "Someone is clocked in to this job. Archive it once they are off it.",
      );
    }
  }
  if (record.kind === "quote") {
    const invoice = await liveInvoiceOf(ctx, record.id);
    if (invoice) {
      throw new ConvexError(
        `Invoice ${invoice.number} bills this quote. Void or archive the invoice first.`,
      );
    }
  }
  if (record.kind === "invoice") {
    const invoice = await ctx.db.get(record.id);
    if (invoice?.status === "sent" || invoice?.status === "paid") {
      throw new ConvexError(
        "This invoice went to the customer. Set its status to Void instead, and it leaves the lists and totals.",
      );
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
    }
  }
}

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
    const { user } = await requireAccess(ctx, token, NEEDS[record.kind]);
    if (record.kind === "job") {
      // jobs.write says what; the job must also be one the caller can see.
      await requireWidest(ctx, token, JOB_READ, { kind: "job", id: record.id });
    }
    // Only people who see every packing slip can open one.
    if (record.kind === "slip")
      await requireAccess(ctx, token, "jobs.read.all");
    const id: ArchivableId = record.id;
    const existing = await ctx.db.get(id);
    if (!existing) throw new Error("That record no longer exists");
    // Every website request is open to the inbox, whatever job it became.
    if (record.kind !== "request" && "jobId" in existing) {
      await requireJobScope(ctx, token, existing.jobId);
    }
    if (isArchived(existing) === archived) {
      refuseUnusedReason(reason);
      return null;
    }
    if (archived) await assertMayArchive(ctx, record);
    else await assertMayRestore(ctx, record);
    const why = archived
      ? requireArchiveReason(reason)
      : requireReason(reason, "you are restoring it");
    const archivedAt = archived ? Date.now() : undefined;
    await ctx.db.patch(id, {
      archivedAt,
      archivedBy: archived ? user._id : undefined,
    });
    await writeAudit(ctx, {
      actorId: user._id,
      action: `${record.kind}.${archived ? "archive" : "restore"}`,
      recordId: id,
      before: { archivedAt: existing.archivedAt },
      after: { archivedAt },
      reason: why,
    });
    return null;
  },
});
