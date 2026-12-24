import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { sha256Hex } from "../auth";
import { canReadTimeOf, runningOnJobs } from "../timeClock";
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
} from "./archive";
import { totalsFor } from "./financials";
import { shownName } from "./names";
import { ARCHIVE_NEEDS, JOB_READ, READ_NEEDS } from "./permissions";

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
      kind: v.union(v.literal("quote"), v.literal("invoice")),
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
  running: { user: Doc<"adminUsers">; jobId: Id<"jobs"> }[];
  shown: Shown;
};

/** Says nothing about what it is that the caller can't see. */
const NOT_ALL_YOURS =
  "There is something here that you can't open or archive, so you can't archive or restore all of it. Ask the owner.";

/** The customer or job, for a caller who may archive it. Whether they may
 * archive everything on it is for planAll. */
export async function requireRoot(ctx: Ctx, token: string, root: Root) {
  const access = await requireAccess(ctx, token, ARCHIVE_NEEDS[root.kind]);
  if (root.kind === "job") {
    await requireWidest(ctx, token, JOB_READ, root);
    const job = await ctx.db.get(root.id);
    if (!job) throw new ConvexError("That job no longer exists.");
    return { access, row: job, label: job.number, archived: isArchived(job) };
  }
  await requireAccess(ctx, token, READ_NEEDS.customer);
  const customer = await ctx.db.get(root.id);
  if (!customer) throw new ConvexError("That customer no longer exists.");
  return {
    access,
    row: customer,
    label: customer.name,
    archived: customer.status === "archived",
  };
}
type Found = Awaited<ReturnType<typeof requireRoot>>;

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
async function recordsOn(ctx: Ctx, root: Root, { row, archived }: Found) {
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
  for (const { kind, doc } of rows) {
    if (kind !== "quote") continue;
    for (const invoice of await ctx.db
      .query("invoices")
      .withIndex("by_shop_quote", (q) => q.eq("shopQuoteId", doc._id))
      .collect()) {
      if (going.has(invoice._id) || !isLive(invoice) || hasPayment(invoice)) {
        continue;
      }
      blockers.push({
        row: { kind: "invoice", doc: invoice },
        why: `bills quote ${doc.number} but is not on this job. Void or archive it first.`,
      });
    }
  }
  return blockers;
}

/** What was started since would double one of the records coming back. */
async function restoreBlockers(ctx: Ctx, rows: Row[]): Promise<Blocker[]> {
  const blockers: Blocker[] = [];
  let invoices: Doc<"invoices">[] | null = null;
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
    }
  }
  return blockers;
}

/** Whether the caller may open every one of these jobs. */
async function seesJobs(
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

const NAMES = { quote: "Quote", invoice: "Invoice", slip: "Packing slip" };

function shownRow({ kind, doc }: Row): Shown["records"][number] {
  const id = doc._id;
  if (kind === "request") {
    const { name, job, status, files = [] } = doc;
    return {
      kind,
      id,
      label: name,
      about: job.type,
      status,
      files: files.length,
    };
  }
  return {
    kind,
    id,
    label: doc.number,
    about: kind === "job" ? doc.title : null,
    status: kind === "slip" ? null : doc.status,
    files: 0,
  };
}

/** What archiving or restoring this customer or job would do now. Refused when
 * the caller may not do all of it, or when it is too much for one go. */
export async function planAll(
  ctx: Ctx,
  root: Root,
  found: Found,
): Promise<Plan | { refused: string }> {
  const { access, row, archived } = found;
  const { rows, paid } = await recordsOn(ctx, root, found);
  if (!(await seesAll(ctx, access, rows))) return { refused: NOT_ALL_YOURS };
  // Before the blockers, which take reads of their own for each record.
  if (rows.length > MAX_AT_ONCE) {
    return {
      refused: `There are more than ${MAX_AT_ONCE} records on this ${root.kind}, which is too many for one go. Archive ${root.kind === "customer" ? "its jobs" : "its paperwork"} first, then the rest with the ${root.kind}.`,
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
    records: rows.map(shownRow),
    unpaidCents,
    clockedIn,
    blockers: blockers.map(({ row: { kind, doc }, why }) => ({
      kind,
      id: doc._id,
      label: `${NAMES[kind]} ${doc.number}`,
      why,
    })),
  };
  const seen = await sha256Hex(
    JSON.stringify([
      row.status,
      shown,
      // Two people nobody may name are still two different people.
      running.map(({ user, jobId }) => [user._id, jobId]),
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
  if (job && isArchived(job)) {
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
