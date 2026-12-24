import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { query } from "./_generated/server";
import { requireAccess, requireWidest } from "./lib/access";
import { archivableValidator } from "./lib/archive";
import {
  invoiceStatusValidator,
  quoteStatusValidator,
} from "./lib/documentStatus";
import { shownName } from "./lib/names";
import { JOB_READ, type Permission } from "./lib/permissions";
import { reasonValidator } from "./lib/reason";

/** What was done to one record, by whom and why, read from auditLog for the
 * record's own page. */

const recordValidator = v.union(
  ...archivableValidator.members,
  v.object({ kind: v.literal("customer"), id: v.id("customers") }),
);
type RecordRef = typeof recordValidator.type;

/** What it takes to open each record's page. A job also has to be in reach.
 * Quotes and invoices show money, so their amounts and statuses need the same
 * permission as the rest of the page. */
const NEEDS: Record<Exclude<RecordRef["kind"], "job">, Permission> = {
  request: "quotes.inbox",
  quote: "financials.read",
  invoice: "financials.read",
  slip: "jobs.read.all",
  customer: "businesses.read",
};

const statusValidator = v.union(quoteStatusValidator, invoiceStatusValidator);

const changeValidator = v.union(
  v.object({ kind: v.literal("archived") }),
  v.object({ kind: v.literal("restored") }),
  v.object({
    kind: v.literal("status"),
    from: statusValidator,
    to: statusValidator,
  }),
  v.object({
    kind: v.literal("payments"),
    fromCents: v.number(),
    toCents: v.number(),
  }),
);

/** The change a row stands for, or null for one this page does not show. */
function changeIn(row: Doc<"auditLog">): typeof changeValidator.type | null {
  const [, what] = row.action.split(".");
  switch (what) {
    case "archive":
      return { kind: "archived" };
    case "restore":
      return { kind: "restored" };
    case "status":
      return { kind: "status", from: row.before, to: row.after };
    case "payments":
      return { kind: "payments", fromCents: row.before, toCents: row.after };
    default:
      return null;
  }
}

/** Enough for any real record, and a bound on what one page reads. */
export const HISTORY_ROWS = 50;

export const list = query({
  args: { token: v.string(), record: recordValidator },
  returns: v.object({
    /** Newest first. */
    rows: v.array(
      v.object({
        _id: v.id("auditLog"),
        at: v.number(),
        /** Null when the account is gone, or nobody was signed in. */
        by: v.union(v.string(), v.null()),
        change: changeValidator,
        reason: v.union(reasonValidator, v.null()),
      }),
    ),
    /** Older changes were left out. */
    more: v.boolean(),
  }),
  handler: async (ctx, { token, record }) => {
    if (record.kind === "job") {
      await requireWidest(ctx, token, JOB_READ, { kind: "job", id: record.id });
    } else {
      await requireAccess(ctx, token, NEEDS[record.kind]);
    }
    const found = await ctx.db
      .query("auditLog")
      .withIndex("by_record", (q) => q.eq("recordId", record.id))
      .order("desc")
      .take(HISTORY_ROWS + 1);
    const rows = [];
    for (const row of found.slice(0, HISTORY_ROWS)) {
      const change = changeIn(row);
      if (!change) continue;
      const by = row.actorId && (await ctx.db.get(row.actorId));
      rows.push({
        _id: row._id,
        at: row.at,
        by: by ? shownName(by) : null,
        change,
        reason: row.reason ?? null,
      });
    }
    return { rows, more: found.length > HISTORY_ROWS };
  },
});
