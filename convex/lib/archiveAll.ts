import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { sha256Hex } from "../auth";
import { canReadTimeOf, type Running, runningOnJobs } from "../timeClock";
import {
  type Access,
  inScope,
  requireAccess,
  requireWidest,
  scopeOf,
} from "./access";
import {
  alreadyBilledBy,
  hasPayment,
  isArchived,
  isLive,
  liveQuoteFor,
  requestStanding,
} from "./archive";
import { totalsFor } from "./financials";
import { milestoneFits } from "./milestones";
import { shownName } from "./names";
import { ARCHIVE_NEEDS, JOB_READ, READ_NEEDS } from "./permissions";
import { quoteNoun } from "./proposals";

/**
 * A customer or a job is archived with everything on it, and restored with
 * exactly what went with it. This works out what that is, what stands in the
 * way, and how the confirm screen shows it. convex/archive.ts does the writing,
 * from the same plan, so the two cannot disagree.
 */

type Ctx = Pick<QueryCtx, "db">;

export const rootValidator = v.union(
  v.object({ kind: v.literal("customer"), id: v.id("customers") }),
  v.object({ kind: v.literal("job"), id: v.id("jobs") }),
);
export type Root = typeof rootValidator.type;

/** The most records one change takes. Each is a read and two writes, and all
 * of it has to fit in one Convex transaction. */
export const MAX_AT_ONCE = 500;

const kindValidator = v.union(
  v.literal("request"),
  v.literal("job"),
  v.literal("quote"),
  v.literal("proposal"),
  v.literal("invoice"),
  v.literal("slip"),
);

export const planValidator = v.object({
  /** What goes, or what comes back, besides the customer or job itself. */
  records: v.array(
    v.object({
      kind: kindValidator,
      id: v.string(),
      label: v.string(),
      /** What a number alone does not say: a job's title. */
      about: v.union(v.string(), v.null()),
      status: v.union(v.string(), v.null()),
      /** The last day of a quote, or the day an invoice is due. The screen
       * reads "expired" and "overdue" off it, as the lists do. */
      until: v.union(v.number(), v.null()),
      files: v.number(),
    }),
  ),
  /** Owed on the sent invoices among them. */
  unpaidCents: v.number(),
  /** Who is clocked in to one of the jobs now. Null for a person whose time
   * the caller may not see. */
  clockedIn: v.array(v.union(v.string(), v.null())),
  /** The records that have to be dealt with first. */
  blockers: v.array(
    v.object({
      kind: v.union(
        v.literal("quote"),
        v.literal("proposal"),
        v.literal("invoice"),
      ),
      id: v.string(),
      label: v.string(),
      why: v.string(),
    }),
  ),
  /** Stands for all of the above. Sent back to say what was agreed to. */
  seen: v.string(),
});
type Shown = typeof planValidator.type;

type Row =
  | { kind: "request"; doc: Doc<"quoteRequests"> }
  | { kind: "job"; doc: Doc<"jobs"> }
  | { kind: "quote"; doc: Doc<"shopQuotes"> }
  | { kind: "invoice"; doc: Doc<"invoices"> }
  | { kind: "slip"; doc: Doc<"packingSlips"> };

type Plan = {
  rows: Row[];
  running: Running[];
  shown: Shown;
};

/** Says nothing about what it is that the caller can't see. */
const NOT_ALL_YOURS =
  "There is something here that you can't open or archive, so you can't archive or restore all of it. Ask the owner.";

/** The customer or job, for a caller who may archive it. Whether they may
 * archive everything on it is for planAll. Null when there is none, or it is a
 * job they can't open. */
export async function findRoot(
  ctx: Ctx,
  token: string,
  { kind, id }: { kind: Root["kind"]; id: string },
) {
  const access = await requireAccess(ctx, token, ARCHIVE_NEEDS[kind]);
  if (kind === "job") {
    await requireWidest(ctx, token, JOB_READ);
    const jobId = ctx.db.normalizeId("jobs", id);
    const job = jobId && (await ctx.db.get(jobId));
    if (!job || !(await seesJobs(ctx, access, [job._id]))) return null;
    return {
      root: { kind, id: job._id },
      access,
      row: job,
      label: job.number,
      archived: isArchived(job),
    };
  }
  await requireAccess(ctx, token, READ_NEEDS.customer);
  const customerId = ctx.db.normalizeId("customers", id);
  const customer = customerId && (await ctx.db.get(customerId));
  if (!customer) return null;
  return {
    root: { kind, id: customer._id },
    access,
    row: customer,
    label: customer.name,
    archived: customer.status === "archived",
  };
}
type Found = NonNullable<Awaited<ReturnType<typeof findRoot>>>;

/** Read one by one, so a large customer stops at the limit. */
async function pick<T>(
  rows: AsyncIterable<T>,
  wanted: (row: T) => boolean,
): Promise<T[]> {
  const picked = [];
  for await (const row of rows) {
    if (wanted(row)) picked.push(row);
    if (picked.length > MAX_AT_ONCE) break;
  }
  return picked;
}

/** What an invoice with a payment on it is refused with, after its number. An
 * archived or a void one can't be changed until that is undone. */
export function whyPaid(invoice: Doc<"invoices">): string {
  if (isArchived(invoice)) {
    return "is archived but has a payment on it. If that is wrong, first restore it, then change the payment back, with a reason.";
  }
  if (invoice.status === "void") {
    return "is void but has a payment on it. If that is wrong, first change its status back, then the amount paid, with a reason.";
  }
  return "has a payment on it. If that is wrong, first change its status or the amount paid back, with a reason.";
}

/** The records to change, and the invoices on it that have a payment, whether
 * or not they are live. A void invoice is on it like any other. */
async function recordsOn(ctx: Ctx, { root, row, archived }: Found) {
  const { db } = ctx;
  const customerId = "customerId" in row ? row.customerId : row._id;
  // One customer's job never takes another's paper with it (lib/customers.ts).
  const onIt = (doc: { customerId?: Id<"customers"> }) =>
    doc.customerId === customerId;
  const wanted = (doc: {
    customerId?: Id<"customers">;
    archivedAt?: number;
    archiveBatch?: string;
  }) =>
    onIt(doc) &&
    (archived
      ? row.archiveBatch !== undefined && doc.archiveBatch === row.archiveBatch
      : !isArchived(doc));

  const on =
    root.kind === "customer"
      ? {
          requests: db
            .query("quoteRequests")
            .withIndex("by_customer", (q) => q.eq("customerId", root.id)),
          jobs: db
            .query("jobs")
            .withIndex("by_customer", (q) => q.eq("customerId", root.id)),
          quotes: db
            .query("shopQuotes")
            .withIndex("by_customer", (q) => q.eq("customerId", root.id)),
          invoices: db
            .query("invoices")
            .withIndex("by_customer", (q) => q.eq("customerId", root.id)),
          slips: db
            .query("packingSlips")
            .withIndex("by_customer", (q) => q.eq("customerId", root.id)),
        }
      : {
          requests: db
            .query("quoteRequests")
            .withIndex("by_job", (q) => q.eq("jobId", root.id)),
          jobs: null,
          quotes: db
            .query("shopQuotes")
            .withIndex("by_job", (q) => q.eq("jobId", root.id)),
          invoices: db
            .query("invoices")
            .withIndex("by_job", (q) => q.eq("jobId", root.id)),
          slips: db
            .query("packingSlips")
            .withIndex("by_job", (q) => q.eq("jobId", root.id)),
        };
  const invoices = (await on.invoices.collect()).filter(onIt);
  const rows: Row[] = [
    ...(await pick(on.requests, wanted)).map(
      (doc) => ({ kind: "request", doc }) as const,
    ),
    ...(on.jobs ? await pick(on.jobs, wanted) : []).map(
      (doc) => ({ kind: "job", doc }) as const,
    ),
    ...(await pick(on.quotes, wanted)).map(
      (doc) => ({ kind: "quote", doc }) as const,
    ),
    ...invoices
      .filter(wanted)
      .map((doc) => ({ kind: "invoice", doc }) as const),
    ...(await pick(on.slips, wanted)).map(
      (doc) => ({ kind: "slip", doc }) as const,
    ),
  ];
  return { rows, paid: invoices.filter(hasPayment) };
}

type Blocker = { row: Row & { kind: "quote" | "invoice" }; why: string };

/** Money that came in is never hidden, and a quote never leaves its invoice
 * behind. */
async function archiveBlockers(
  ctx: Ctx,
  rows: Row[],
  paid: Doc<"invoices">[],
): Promise<Blocker[]> {
  const blockers: Blocker[] = paid.map((doc) => ({
    row: { kind: "invoice", doc },
    why: whyPaid(doc),
  }));
  const going = new Set<string>(rows.map((row) => row.doc._id));
  const listed = new Set<string>(paid.map((doc) => doc._id));
  for (const { kind, doc } of rows) {
    if (kind !== "quote") continue;
    for (const invoice of await ctx.db
      .query("invoices")
      .withIndex("by_shop_quote", (q) => q.eq("shopQuoteId", doc._id))
      .collect()) {
      if (going.has(invoice._id) || listed.has(invoice._id)) continue;
      // Not on the job, so it was not among the paid ones above.
      if (hasPayment(invoice)) {
        listed.add(invoice._id);
        blockers.push({
          row: { kind: "invoice", doc: invoice },
          why: whyPaid(invoice),
        });
        continue;
      }
      if (!isLive(invoice)) continue;
      blockers.push({
        row: { kind: "invoice", doc: invoice },
        why: `bills ${quoteNoun(doc)} ${doc.number} but is not on this job. Void or archive it first.`,
      });
    }
  }
  return blockers;
}

/** What was started since would double one of the records coming back, or an
 * invoice's milestone is no longer what it bills. */
async function restoreBlockers(ctx: Ctx, rows: Row[]): Promise<Blocker[]> {
  const blockers: Blocker[] = [];
  let invoices: Doc<"invoices">[] | null = null;
  // Everything comes back at once, so a proposal among them counts as back.
  const back = new Set<string>(rows.map((row) => row.doc._id));
  for (const { kind, doc } of rows) {
    if (kind === "quote" && doc.requestId) {
      const other = await liveQuoteFor(ctx, doc.requestId);
      if (other) {
        blockers.push({
          row: { kind: "quote", doc: other },
          why: `answers the same request as quote ${doc.number}. Archive it first.`,
        });
      }
    }
    if (kind === "invoice" && doc.status !== "void") {
      invoices ??= await ctx.db
        .query("invoices")
        .withIndex("by_customer", (q) => q.eq("customerId", doc.customerId))
        .collect();
      const clash = alreadyBilledBy(doc, invoices);
      if (clash) {
        blockers.push({
          row: { kind: "invoice", doc: clash.invoice },
          why: `bills the same ${clash.what} as invoice ${doc.number}. Void or archive it first.`,
        });
      }
      if (!doc.milestone || !doc.shopQuoteId) continue;
      const proposal = await ctx.db.get(doc.shopQuoteId);
      if (!proposal) throw new Error("That invoice's proposal is gone");
      const row = { kind: "quote", doc: proposal } as const;
      if (isArchived(proposal) && !back.has(proposal._id)) {
        blockers.push({
          row,
          why: `is archived, and invoice ${doc.number} bills one of its milestones. Restore the proposal first.`,
        });
      } else if (!milestoneFits(proposal, doc)) {
        blockers.push({
          row,
          why: `has changed since invoice ${doc.number} billed one of its milestones. Change its status, price and milestones back first.`,
        });
      }
    }
  }
  return blockers;
}

/** Whether the caller may open every one of these jobs. */
export async function seesJobs(
  ctx: Ctx,
  access: Access,
  ids: Iterable<Id<"jobs">>,
): Promise<boolean> {
  const widest = JOB_READ.find((p) => access.permissions.has(p));
  const scoped = widest && { ...access, scope: scopeOf(widest) };
  for (const id of ids) {
    if (!scoped || !(await inScope(ctx, scoped, { kind: "job", id }))) {
      return false;
    }
  }
  return true;
}

/** Whoever archives a set has to be able to open and archive each of them. */
async function seesAll(ctx: Ctx, access: Access, rows: Row[]) {
  const may = access.permissions;
  const jobs = new Set<Id<"jobs">>();
  for (const { kind, doc } of rows) {
    if (!may.has(ARCHIVE_NEEDS[kind])) return false;
    if (kind === "job") jobs.add(doc._id);
    else if (!may.has(READ_NEEDS[kind])) return false;
    // Every website request is open to the inbox, whatever job it became.
    else if (kind !== "request" && doc.jobId) jobs.add(doc.jobId);
  }
  return await seesJobs(ctx, access, jobs);
}

const NAMES = { quote: "Quote", proposal: "Proposal", invoice: "Invoice" };

async function shownRow(
  ctx: Ctx,
  { kind, doc }: Row,
  rows: Row[],
): Promise<Shown["records"][number]> {
  if (kind === "request") {
    const { _id: id, name, job, files = [] } = doc;
    // Its quote may be coming back with it.
    const hasQuote =
      rows.some((r) => r.kind === "quote" && r.doc.requestId === id) ||
      (await liveQuoteFor(ctx, id)) !== null;
    return {
      kind,
      id,
      label: name,
      about: job.type,
      status: requestStanding(doc, hasQuote),
      until: null,
      files: files.length,
    };
  }
  const until =
    kind === "quote" ? doc.validUntil : kind === "invoice" ? doc.dueAt : null;
  return {
    // Stored and archived as a quote, but listed as what it is.
    kind: kind === "quote" ? quoteNoun(doc) : kind,
    id: doc._id,
    label: doc.number,
    about: kind === "job" ? doc.title : null,
    status: kind === "slip" ? null : doc.status,
    until: until ?? null,
    files: 0,
  };
}

/** What archiving or restoring this customer or job would do now. Refused when
 * the caller may not do all of it, or when it is too much for one go. */
export async function planAll(ctx: Ctx, found: Found): Promise<Plan | Refusal> {
  const { root, access, row, archived } = found;
  if (archived) {
    const parent = await archivedParent(ctx, access, row);
    if (parent) return { refused: parent };
  }
  const { rows, paid } = await recordsOn(ctx, found);
  if (!(await seesAll(ctx, access, rows))) return { refused: NOT_ALL_YOURS };
  // Before the blockers, which take reads of their own for each record.
  if (rows.length > MAX_AT_ONCE) {
    return {
      refused: `There are more than ${MAX_AT_ONCE} records on this ${root.kind}, which is too many for one go. Archive some of ${root.kind === "customer" ? "its jobs and paperwork" : "its paperwork"} first. What you archive that way does not come back with the ${root.kind}: restore it by itself too.`,
    };
  }
  const blockers = archived
    ? await restoreBlockers(ctx, rows)
    : await archiveBlockers(ctx, rows, paid);
  if (
    !(await seesAll(
      ctx,
      access,
      blockers.map((b) => b.row),
    ))
  ) {
    return { refused: NOT_ALL_YOURS };
  }

  const jobIds = rows.flatMap((r) => (r.kind === "job" ? [r.doc._id] : []));
  const running = archived
    ? []
    : await runningOnJobs(
        ctx,
        new Set(root.kind === "job" ? [root.id] : jobIds),
      );
  const clockedIn = [];
  for (const { user } of running) {
    const visible = await canReadTimeOf(ctx, access, user._id);
    clockedIn.push(visible ? shownName(user) : null);
  }

  let unpaidCents = 0;
  for (const { kind, doc } of rows) {
    if (kind === "invoice" && doc.status === "sent") {
      unpaidCents += totalsFor(doc).balanceCents;
    }
  }
  const shown = {
    records: await Promise.all(rows.map((r) => shownRow(ctx, r, rows))),
    unpaidCents,
    clockedIn,
    blockers: blockers.map(({ row, why }) => {
      const kind = row.kind === "quote" ? quoteNoun(row.doc) : row.kind;
      return {
        kind,
        id: row.doc._id,
        label: `${NAMES[kind]} ${row.doc.number}`,
        why,
      };
    }),
  };
  const seen = await sha256Hex(
    JSON.stringify([
      row.status,
      shown,
      // Two people the caller may not name are still two, and this gives away
      // no more than that: the id of an entry is not one they are ever sent.
      running.map(({ entryId }) => entryId),
    ]),
  );
  return { rows, running, shown: { ...shown, seen } };
}

/** What a customer or job is called, or null for a caller who may not open it. */
export async function rootLabel(
  ctx: Ctx,
  access: Access,
  root: Root,
): Promise<string | null> {
  if (root.kind === "customer") {
    if (!access.permissions.has(READ_NEEDS.customer)) return null;
    return (await ctx.db.get(root.id))?.name ?? null;
  }
  if (!(await seesJobs(ctx, access, [root.id]))) return null;
  return (await ctx.db.get(root.id))?.number ?? null;
}

export const parentValidator = v.object({
  root: rootValidator,
  /** Null when the caller may not open it. */
  label: v.union(v.string(), v.null()),
  /** Archived in the same go, so restoring it brings this back too. */
  together: v.boolean(),
});
type Parent = typeof parentValidator.type;

/** Why none of it can be done: in words, or the archived customer that has to
 * come back first, for the screen to link to. */
export const refusalValidator = v.object({
  refused: v.union(v.string(), parentValidator),
});
type Refusal = typeof refusalValidator.type;

/** The archived customer or job this archived record is on, or null. It has to
 * come back first: nothing live hangs off something archived. */
export async function archivedParent(
  ctx: Ctx,
  access: Access,
  record: {
    customerId?: Id<"customers">;
    jobId?: Id<"jobs">;
    archiveBatch?: string;
  },
): Promise<Parent | null> {
  const together = (parent: { archiveBatch?: string }) =>
    parent.archiveBatch !== undefined &&
    parent.archiveBatch === record.archiveBatch;
  const customer = record.customerId && (await ctx.db.get(record.customerId));
  if (customer && customer.status === "archived") {
    const root = { kind: "customer", id: customer._id } as const;
    const label = await rootLabel(ctx, access, root);
    return { root, label, together: together(customer) };
  }
  const job = record.jobId && (await ctx.db.get(record.jobId));
  // Another customer's job never holds this back, nor takes it along.
  if (job && job.customerId === record.customerId && isArchived(job)) {
    const root = { kind: "job", id: job._id } as const;
    const label = await rootLabel(ctx, access, root);
    return { root, label, together: together(job) };
  }
  return null;
}

/** Why a record can't come back on its own. */
export function parentFirst({ root, label, together }: Parent): string {
  const parent = `the ${root.kind}${label ? ` ${label}` : ""}`;
  return together
    ? `It was archived with ${parent}. Restore the ${root.kind} instead, and it comes back too.`
    : `It is on ${parent}, which is archived. Restore the ${root.kind} first.`;
}
