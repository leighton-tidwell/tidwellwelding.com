import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import {
  type Access,
  inScope,
  isInTeam,
  openAssignments,
  requireAccess,
  requireWidest,
  roleOf,
  statusOf,
} from "./lib/access";
import {
  ensureBusinessForCustomer,
  optionalText,
  requireText,
} from "./lib/businesses";
import { dayOf, requireDate, sameDay } from "./lib/dates";
import { invoiceAmountsFor } from "./lib/financials";
import { jobStatusValidator } from "./lib/jobStatus";
import {
  type ChainStart,
  collectChain,
  customerOfChain,
  insertJob,
  statusFromChain,
  titleFromChain,
} from "./lib/jobs";
import { JOB_READ, type Permission } from "./lib/permissions";
import { moveOffJob } from "./timeClock";

/**
 * Jobs: the unit of work everything else hangs off. Spec: the "Jobs" section
 * of docs/admin-rbac-jobs.md.
 *
 * Reading: an employee sees the jobs they are on now, a manager also the jobs
 * they manage and the ones their reports are on, and HR, the owner and the
 * developer see every job (convex/lib/access.ts decides). Money on a job page
 * needs financials.read on top. Writing needs jobs.write; putting people on a
 * job needs jobs.assign, and a manager may only move their own team.
 */

type Ctx = Pick<QueryCtx, "db">;

const nameOf = (user: Doc<"adminUsers"> | null) =>
  user ? (user.name ?? user.email) : null;

/** A person may be put on a job until they are deactivated. Invited staff who
 * have not set a password yet can already be scheduled. */
function onStaff(user: Doc<"adminUsers"> | null): user is Doc<"adminUsers"> {
  return (
    user !== null && roleOf(user) !== null && statusOf(user) !== "deactivated"
  );
}

/** May `access` move `userId` on or off a job? The whole shop for a caller who
 * sees every job; with team scope, themselves and the people who report to
 * them; with less, nobody. */
async function mayMove(ctx: Ctx, access: Access, userId: Id<"adminUsers">) {
  if (access.scope === "all") return true;
  if (access.scope !== "team") return false;
  if (userId === access.user._id) return true;
  return await isInTeam(ctx, access.user._id, userId);
}

/** jobs.assign, plus a read of the job itself in the caller's widest scope. */
async function requireAssign(ctx: Ctx, token: string, jobId: Id<"jobs">) {
  await requireAccess(ctx, token, "jobs.assign");
  return await requireWidest(ctx, token, JOB_READ, { kind: "job", id: jobId });
}

/* -------------------------------------------------------------- reading --- */

export const list = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const access = await requireWidest(ctx, token, JOB_READ);
    const jobs = await ctx.db
      .query("jobs")
      .withIndex("by_createdAt")
      .order("desc")
      .collect();
    const rows = [];
    for (const job of jobs) {
      if (!(await inScope(ctx, access, { kind: "job", id: job._id }))) continue;
      const business = await ctx.db.get(job.businessId);
      const manager = job.managerId ? await ctx.db.get(job.managerId) : null;
      const crew = [];
      for (const row of await openAssignments(ctx, job._id)) {
        crew.push(nameOf(await ctx.db.get(row.userId)) ?? "Unknown");
      }
      rows.push({
        _id: job._id,
        number: job.number,
        title: job.title,
        status: job.status,
        businessName: business?.name ?? "(deleted business)",
        managerName: nameOf(manager),
        crew,
        siteAddress: job.siteAddress ?? null,
        startsAt: job.startsAt ?? null,
        dueAt: job.dueAt ?? null,
        updatedAt: job.updatedAt,
      });
    }
    return rows;
  },
});

/** The jobs a person is on today, cut to what the caller may read: the time
 * clock's job picker, and a manager checking a report. userId defaults to
 * the caller. */
export const assignedTo = query({
  args: { token: v.string(), userId: v.optional(v.id("adminUsers")) },
  handler: async (ctx, { token, userId }) => {
    const access = await requireWidest(ctx, token, JOB_READ);
    const assignments = await ctx.db
      .query("jobAssignments")
      .withIndex("by_user", (q) => q.eq("userId", userId ?? access.user._id))
      .collect();
    const rows = [];
    for (const row of assignments) {
      if (row.to !== undefined) continue;
      if (!(await inScope(ctx, access, { kind: "job", id: row.jobId }))) {
        continue;
      }
      const job = await ctx.db.get(row.jobId);
      if (!job) continue;
      const business = await ctx.db.get(job.businessId);
      rows.push({
        _id: job._id,
        number: job.number,
        title: job.title,
        status: job.status,
        businessName: business?.name ?? "(deleted business)",
        siteAddress: job.siteAddress ?? null,
        from: row.from,
      });
    }
    return rows;
  },
});

async function crewRow(
  ctx: Ctx,
  row: Doc<"jobAssignments">,
  mover: Access | null,
) {
  const user = await ctx.db.get(row.userId);
  return {
    _id: row._id,
    userId: row.userId,
    name: nameOf(user) ?? "Unknown",
    title: user?.title ?? null,
    from: row.from,
    to: row.to ?? null,
    assignedByName: nameOf(await ctx.db.get(row.assignedBy)),
    unassignedByName: row.unassignedBy
      ? nameOf(await ctx.db.get(row.unassignedBy))
      : null,
    // Whether the caller may take this person off, so the page offers it
    // only where the server would allow it.
    movable:
      mover !== null &&
      row.to === undefined &&
      (await mayMove(ctx, mover, row.userId)),
  };
}

/** Everything the job page shows, in one read. Sections the caller may not
 * see come back null, not empty, so the page can leave them out. */
export const get = query({
  args: { token: v.string(), id: v.id("jobs") },
  handler: async (ctx, { token, id }) => {
    const access = await requireWidest(ctx, token, JOB_READ, {
      kind: "job",
      id,
    });
    const job = await ctx.db.get(id);
    if (!job) return null;
    const has = (p: Permission) => access.permissions.has(p);
    const can = {
      edit: has("jobs.write"),
      assign: has("jobs.assign"),
      money: has("financials.read"),
      // Where the page may link or start records, by the rules of the
      // screens it would open.
      bill: has("financials.write"),
      openQuote: has("quotes.inbox"),
      openSlips: has("jobs.read.all") && has("jobs.write"),
      // The business page leaves its money out for callers without it.
      openBusiness: has("businesses.read"),
    };

    const business = await ctx.db.get(job.businessId);
    const manager = job.managerId ? await ctx.db.get(job.managerId) : null;
    const contactDoc = job.primaryContactId
      ? await ctx.db.get(job.primaryContactId)
      : null;

    const assignments = await ctx.db
      .query("jobAssignments")
      .withIndex("by_job", (q) => q.eq("jobId", id))
      .collect();
    type CrewRow = Awaited<ReturnType<typeof crewRow>>;
    const crew: CrewRow[] = [];
    const pastCrew: CrewRow[] = [];
    for (const row of assignments) {
      (row.to === undefined ? crew : pastCrew).push(
        await crewRow(ctx, row, can.assign ? access : null),
      );
    }
    pastCrew.sort((a, b) => (b.to ?? 0) - (a.to ?? 0));

    const quoteDoc = await ctx.db
      .query("quotes")
      .withIndex("by_job", (q) => q.eq("jobId", id))
      .first();

    const invoiceDocs = await ctx.db
      .query("invoices")
      .withIndex("by_job", (q) => q.eq("jobId", id))
      .collect();
    const invoices = can.money
      ? invoiceDocs
          .sort((a, b) => b.issuedAt - a.issuedAt)
          .map((invoice) => ({
            _id: invoice._id,
            number: invoice.number,
            status: invoice.status,
            issuedAt: invoice.issuedAt,
            amounts: invoiceAmountsFor(access, invoice),
          }))
      : null;

    const slips = await ctx.db
      .query("packingSlips")
      .withIndex("by_job", (q) => q.eq("jobId", id))
      .collect();

    const historyRows = await ctx.db
      .query("contactHistory")
      .withIndex("by_job", (q) => q.eq("jobId", id))
      .order("desc")
      .collect();
    const contactName = async (cid: Id<"contacts"> | undefined) =>
      cid ? ((await ctx.db.get(cid))?.name ?? null) : null;
    const contactHistory = [];
    for (const row of historyRows) {
      contactHistory.push({
        _id: row._id,
        changedAt: row.changedAt,
        from: await contactName(row.fromContactId),
        to: await contactName(row.toContactId),
        changedBy: row.changedBy
          ? nameOf(await ctx.db.get(row.changedBy))
          : null,
      });
    }

    // What the edit form offers. Only for callers who may edit.
    const contacts = can.edit
      ? (
          await ctx.db
            .query("contacts")
            .withIndex("by_business", (q) => q.eq("businessId", job.businessId))
            .collect()
        )
          .filter((c) => c.active || c._id === job.primaryContactId)
          .map((c) => ({ _id: c._id, name: c.name }))
      : null;

    return {
      job,
      business: business
        ? {
            _id: business._id,
            name: business.name,
            customerId: business.customerId,
          }
        : null,
      manager: manager ? { _id: manager._id, name: nameOf(manager) } : null,
      contact: contactDoc
        ? {
            _id: contactDoc._id,
            name: contactDoc.name,
            title: contactDoc.title ?? null,
            phone: contactDoc.phone ?? null,
            email: contactDoc.email ?? null,
          }
        : null,
      contacts,
      crew,
      pastCrew,
      quote: quoteDoc
        ? {
            _id: quoteDoc._id,
            requestId: quoteDoc.requestId,
            jobType: quoteDoc.job.type,
            jobDesc: quoteDoc.job.desc,
            createdAt: quoteDoc.createdAt,
          }
        : null,
      invoices,
      packingSlips: slips
        .sort((a, b) => b.shippedAt - a.shippedAt)
        .map((slip) => ({
          _id: slip._id,
          number: slip.number,
          shippedAt: slip.shippedAt,
          shippedVia: slip.shippedVia ?? null,
        })),
      contactHistory,
      can,
    };
  },
});

/** Who the caller could put on this job: staff not on it now, narrowed to
 * their own team unless they see every job. */
export const assignable = query({
  args: { token: v.string(), jobId: v.id("jobs") },
  handler: async (ctx, { token, jobId }) => {
    const access = await requireAssign(ctx, token, jobId);
    const onJob = new Set<string>(
      (await openAssignments(ctx, jobId)).map((r) => r.userId),
    );
    const people = [];
    for (const user of await ctx.db.query("adminUsers").collect()) {
      if (!onStaff(user) || onJob.has(user._id)) continue;
      if (!(await mayMove(ctx, access, user._id))) continue;
      people.push({
        _id: user._id,
        name: nameOf(user) ?? user.email,
        title: user.title ?? null,
      });
    }
    return people.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** Everyone who could manage a job, for the edit form. */
export const managerOptions = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    await requireAccess(ctx, token, "jobs.write");
    const people = [];
    for (const user of await ctx.db.query("adminUsers").collect()) {
      const role = roleOf(user);
      if (!onStaff(user) || role === "employee") continue;
      people.push({ _id: user._id, name: nameOf(user) ?? user.email });
    }
    return people.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/* -------------------------------------------------------------- writing --- */

async function assertManager(ctx: MutationCtx, id: Id<"adminUsers">) {
  if (!onStaff(await ctx.db.get(id))) {
    throw new ConvexError("Pick a manager who is still on staff.");
  }
}

async function assertContact(
  ctx: MutationCtx,
  businessId: Id<"businesses">,
  contactId: Id<"contacts">,
) {
  const contact = await ctx.db.get(contactId);
  if (!contact) throw new Error("That contact no longer exists");
  if (contact.businessId !== businessId) {
    throw new Error("That contact belongs to another business");
  }
  if (!contact.active) {
    throw new Error("Reactivate that contact before pinning them to a job");
  }
}

const detailArgs = {
  title: v.optional(v.string()),
  scope: v.optional(v.string()),
  status: v.optional(jobStatusValidator),
  siteAddress: v.optional(v.string()),
  po: v.optional(v.string()),
  startsAt: v.optional(v.union(v.number(), v.null())),
  dueAt: v.optional(v.union(v.number(), v.null())),
};

type JobDates = { startsAt?: number; dueAt?: number };

/**
 * The start and due dates a job ends up with, refused if one is not a real
 * date or the job would be due before it starts. A date is checked when it
 * changes: the edit form sends back what it was given, and a job saved before
 * these rules must still save. Null clears a date; absent leaves it alone.
 */
function jobDates(
  args: { startsAt?: number | null; dueAt?: number | null },
  stored: JobDates,
): JobDates {
  const next = (key: "startsAt" | "dueAt", label: string) => {
    const sent = args[key];
    if (sent === undefined) return { value: stored[key], changed: false };
    if (sent === null) return { value: undefined, changed: true };
    if (sameDay(sent, stored[key])) return { value: sent, changed: false };
    return { value: requireDate(sent, label), changed: true };
  };
  const starts = next("startsAt", "Start date");
  const due = next("dueAt", "Due date");
  if (
    (starts.changed || due.changed) &&
    starts.value !== undefined &&
    due.value !== undefined &&
    dayOf(due.value) < dayOf(starts.value)
  ) {
    throw new ConvexError("The due date cannot be before the start date.");
  }
  return { startsAt: starts.value, dueAt: due.value };
}

export const create = mutation({
  args: {
    token: v.string(),
    businessId: v.id("businesses"),
    managerId: v.optional(v.id("adminUsers")),
    primaryContactId: v.optional(v.id("contacts")),
    ...detailArgs,
    title: v.string(),
  },
  handler: async (ctx, { token, businessId, ...args }) => {
    const { user } = await requireAccess(ctx, token, "jobs.write");
    const business = await ctx.db.get(businessId);
    if (!business) throw new Error("That business no longer exists");
    if (args.managerId) await assertManager(ctx, args.managerId);
    if (args.primaryContactId) {
      await assertContact(ctx, businessId, args.primaryContactId);
    }
    return await insertJob(ctx, {
      businessId,
      title: requireText(args.title, "job title"),
      scope: optionalText(args.scope),
      status: args.status ?? "lead",
      managerId: args.managerId,
      primaryContactId: args.primaryContactId ?? business.primaryContactId,
      siteAddress: optionalText(args.siteAddress),
      po: optionalText(args.po),
      ...jobDates(args, {}),
      createdBy: user._id,
    });
  },
});

/** Edit a job. An absent field is left alone; for the manager and the dates,
 * null clears them. Changing the pinned contact is logged. */
export const update = mutation({
  args: {
    token: v.string(),
    id: v.id("jobs"),
    managerId: v.optional(v.union(v.id("adminUsers"), v.null())),
    primaryContactId: v.optional(v.id("contacts")),
    ...detailArgs,
  },
  handler: async (ctx, { token, id, ...args }) => {
    const { user } = await requireAccess(ctx, token, "jobs.write");
    // jobs.write says what; the job must also be one the caller can see.
    await requireWidest(ctx, token, JOB_READ, { kind: "job", id });
    const job = await ctx.db.get(id);
    if (!job) throw new Error("That job no longer exists");

    const patch: Partial<Doc<"jobs">> = {};
    if (args.title !== undefined)
      patch.title = requireText(args.title, "job title");
    if (args.scope !== undefined) patch.scope = optionalText(args.scope);
    if (args.status !== undefined) patch.status = args.status;
    if (args.siteAddress !== undefined)
      patch.siteAddress = optionalText(args.siteAddress);
    if (args.po !== undefined) patch.po = optionalText(args.po);
    const dates = jobDates(args, job);
    if (args.startsAt !== undefined) patch.startsAt = dates.startsAt;
    if (args.dueAt !== undefined) patch.dueAt = dates.dueAt;
    if (args.managerId !== undefined) {
      if (args.managerId) await assertManager(ctx, args.managerId);
      patch.managerId = args.managerId ?? undefined;
    }
    if (
      args.primaryContactId !== undefined &&
      args.primaryContactId !== job.primaryContactId
    ) {
      await assertContact(ctx, job.businessId, args.primaryContactId);
      patch.primaryContactId = args.primaryContactId;
      await ctx.db.insert("contactHistory", {
        subjectType: "job",
        businessId: job.businessId,
        jobId: id,
        fromContactId: job.primaryContactId,
        toContactId: args.primaryContactId,
        changedBy: user._id,
        changedAt: Date.now(),
      });
    }
    await ctx.db.patch(id, { ...patch, updatedAt: Date.now() });
  },
});

export const assign = mutation({
  args: { token: v.string(), jobId: v.id("jobs"), userId: v.id("adminUsers") },
  handler: async (ctx, { token, jobId, userId }) => {
    const access = await requireAssign(ctx, token, jobId);
    if (!(await mayMove(ctx, access, userId))) {
      throw new ConvexError("You do not have access to that.");
    }
    if (!onStaff(await ctx.db.get(userId))) {
      throw new ConvexError("Pick someone who is still on staff.");
    }
    const already = (await openAssignments(ctx, jobId)).find(
      (r) => r.userId === userId,
    );
    if (already) return already._id;
    return await ctx.db.insert("jobAssignments", {
      jobId,
      userId,
      assignedBy: access.user._id,
      from: Date.now(),
    });
  },
});

/** Take someone off a job. The row stays, closed, as past crew. */
export const unassign = mutation({
  args: { token: v.string(), assignmentId: v.id("jobAssignments") },
  handler: async (ctx, { token, assignmentId }) => {
    const row = await ctx.db.get(assignmentId);
    if (!row) throw new Error("That assignment no longer exists");
    const access = await requireAssign(ctx, token, row.jobId);
    if (!(await mayMove(ctx, access, row.userId))) {
      throw new ConvexError("You do not have access to that.");
    }
    if (row.to !== undefined) return;
    await ctx.db.patch(assignmentId, {
      to: Date.now(),
      unassignedBy: access.user._id,
    });
    // Off the crew means no more time on the job, including time running now.
    await moveOffJob(ctx, row.userId, row.jobId);
  },
});

/* ------------------------------------------------------------ backfill --- */

const tableValidator = v.union(
  v.literal("quotes"),
  v.literal("invoices"),
  v.literal("packingSlips"),
);

/** Join one record, and everything chained to it, to a job: the chain's job
 * if any member already has one, else a new one. Returns whether it made a
 * job. Writes only jobId, plus the business behind the customer if the
 * businesses backfill has not reached it yet; bill-tos are never touched. */
async function joinChain(
  ctx: MutationCtx,
  start: ChainStart,
): Promise<boolean> {
  const chain = await collectChain(ctx, start);
  const members = [...chain.quotes, ...chain.invoices, ...chain.slips];
  let jobId = members.find((m) => m.jobId)?.jobId;
  let created = false;
  if (!jobId) {
    const customerId = customerOfChain(chain);
    const customer = customerId ? await ctx.db.get(customerId) : null;
    // A request never saved to a customer is still an inbox lead.
    if (!customer) return false;
    const { id: businessId } = await ensureBusinessForCustomer(ctx, customer);
    const business = await ctx.db.get(businessId);
    jobId = await insertJob(ctx, {
      businessId,
      title: titleFromChain(chain),
      status: statusFromChain(chain),
      primaryContactId: business?.primaryContactId,
      siteAddress: optionalText(chain.quotes[0]?.job.location),
      po:
        chain.invoices.map((i) => optionalText(i.jobPo)).find(Boolean) ??
        chain.slips.map((s) => optionalText(s.poNumber)).find(Boolean),
      createdAt: Math.min(...members.map((m) => m.createdAt)),
    });
    created = true;
  }
  for (const member of members) {
    if (!member.jobId) await ctx.db.patch(member._id, { jobId });
  }
  return created;
}

/**
 * One-off migration: give every existing quote → invoice → packing slip chain
 * one job, and every record outside a chain a job of its own. A quote request
 * nobody saved as a customer gets none. Idempotent and paged, and safe in any
 * table order: a record that already has a job is skipped, and a chain whose
 * member has one joins it. Run all three tables to isDone, or use backfillAll:
 *   npx convex run jobs:backfillAll
 */
export const backfillFromRecords = internalMutation({
  args: { table: tableValidator, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { table, paginationOpts }) => {
    let created = 0;
    let scanned = 0;
    let isDone: boolean;
    let continueCursor: string;
    if (table === "quotes") {
      const page = await ctx.db.query("quotes").paginate(paginationOpts);
      ({ isDone, continueCursor } = page);
      for (const doc of page.page) {
        scanned++;
        if (doc.jobId || !doc.customerId) continue;
        if (await joinChain(ctx, { kind: "quote", doc })) created++;
      }
    } else if (table === "invoices") {
      const page = await ctx.db.query("invoices").paginate(paginationOpts);
      ({ isDone, continueCursor } = page);
      for (const doc of page.page) {
        scanned++;
        if (doc.jobId) continue;
        if (await joinChain(ctx, { kind: "invoice", doc })) created++;
      }
    } else {
      const page = await ctx.db.query("packingSlips").paginate(paginationOpts);
      ({ isDone, continueCursor } = page);
      for (const doc of page.page) {
        scanned++;
        if (doc.jobId) continue;
        if (await joinChain(ctx, { kind: "slip", doc })) created++;
      }
    }
    return { created, scanned, isDone, continueCursor };
  },
});

/** Runs backfillFromRecords over every table to the end, 50 rows a call, and
 * says how many jobs it made. */
export const backfillAll = internalAction({
  args: {},
  handler: async (ctx): Promise<{ created: number; scanned: number }> => {
    let created = 0;
    let scanned = 0;
    for (const table of ["quotes", "invoices", "packingSlips"] as const) {
      let cursor: string | null = null;
      for (;;) {
        const page: {
          created: number;
          scanned: number;
          isDone: boolean;
          continueCursor: string;
        } = await ctx.runMutation(internal.jobs.backfillFromRecords, {
          table,
          paginationOpts: { numItems: 50, cursor },
        });
        created += page.created;
        scanned += page.scanned;
        if (page.isDone) break;
        cursor = page.continueCursor;
      }
    }
    return { created, scanned };
  },
});
