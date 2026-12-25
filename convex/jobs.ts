import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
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
  assertActiveCustomer,
  assertNotArchived,
  isArchived,
  isLive,
  seesArchived,
} from "./lib/archive";
import { assertSeen, keysOf } from "./lib/boxes";
import {
  changeOf,
  customerName,
  loadCustomer,
  optionalText,
  requireText,
} from "./lib/customers";
import { dayOf, requireDate, sameDay } from "./lib/dates";
import { amountsFor } from "./lib/financials";
import { jobStatusValidator } from "./lib/jobStatus";
import { insertJob } from "./lib/jobs";
import { shownName } from "./lib/names";
import { JOB_READ, type Permission } from "./lib/permissions";
import { quoteNoun } from "./lib/proposals";
import { putAway } from "./lib/putAway";
import { moveOffJob, runningOnJob } from "./timeClock";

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
  user ? shownName(user) : null;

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
    const withArchived = seesArchived(access, "job");
    const rows = [];
    for (const job of jobs) {
      if (isArchived(job) && !withArchived) continue;
      if (!(await inScope(ctx, access, { kind: "job", id: job._id }))) continue;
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
        customerId: job.customerId,
        customerName: customerName(await ctx.db.get(job.customerId)),
        managerName: nameOf(manager),
        crew,
        siteAddress: job.siteAddress ?? null,
        startsAt: job.startsAt ?? null,
        dueAt: job.dueAt ?? null,
        updatedAt: job.updatedAt,
        archived: isArchived(job),
        putAway: await putAway(ctx, access, "job", job),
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
      if (!job || isArchived(job)) continue;
      rows.push({
        _id: job._id,
        number: job.number,
        title: job.title,
        status: job.status,
        customerName: customerName(await ctx.db.get(job.customerId)),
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
  // Whether the caller may take this person off, so the page offers it only
  // where the server would allow it.
  const movable =
    mover !== null &&
    row.to === undefined &&
    (await mayMove(ctx, mover, row.userId));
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
    movable,
    // Taking them off now would change their running time, so the page has to
    // ask why. It says they are clocked in to this job, which taking them off
    // would say too.
    needsReason:
      movable &&
      row.userId !== mover?.user._id &&
      (await runningOnJob(ctx, row.userId, row.jobId)) !== null,
  };
}

/** Everything the job page shows, in one read. Sections the caller may not
 * see come back null, not empty, so the page can leave them out. */
export const get = query({
  // A string: the id comes from the page's address, which can hold anything.
  args: { token: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    const access = await requireWidest(ctx, args.token, JOB_READ);
    const id = ctx.db.normalizeId("jobs", args.id);
    const job = id && (await ctx.db.get(id));
    // Someone else's job reads the same as no job, so the page can offer the
    // way back without telling which it was.
    if (!job || !(await inScope(ctx, access, { kind: "job", id: job._id }))) {
      return null;
    }
    const has = (p: Permission) => access.permissions.has(p);
    const can = {
      edit: has("jobs.write"),
      assign: has("jobs.assign"),
      money: has("financials.read"),
      // Where the page may link or start records, by the rules of the
      // screens it would open.
      bill: has("financials.write"),
      openRequest: has("quotes.inbox"),
      openSlips: has("jobs.read.all"),
      // The customer page leaves its money out for callers without it.
      openCustomer: has("businesses.read"),
    };

    const customer = await ctx.db.get(job.customerId);
    const manager = job.managerId ? await ctx.db.get(job.managerId) : null;
    const contactDoc = job.primaryContactId
      ? await ctx.db.get(job.primaryContactId)
      : null;

    const assignments = await ctx.db
      .query("jobAssignments")
      .withIndex("by_job", (q) => q.eq("jobId", job._id))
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

    // The crew gets the scope and the site contact. What the customer wrote
    // in, and who dealt with them before, stays in the office.
    const requestDoc =
      can.openCustomer || can.openRequest
        ? await ctx.db
            .query("quoteRequests")
            .withIndex("by_job", (q) => q.eq("jobId", job._id))
            .filter((q) => q.eq(q.field("archivedAt"), undefined))
            .first()
        : null;

    const quoteDocs = can.money
      ? (
          await ctx.db
            .query("shopQuotes")
            .withIndex("by_job", (q) => q.eq("jobId", job._id))
            .collect()
        )
          .filter(isLive)
          .sort((a, b) => b.issuedAt - a.issuedAt)
      : null;
    const quoteRows = (noun: "quote" | "proposal") =>
      quoteDocs
        ?.filter((quote) => quoteNoun(quote) === noun)
        .map((quote) => ({
          _id: quote._id,
          number: quote.number,
          status: quote.status,
          issuedAt: quote.issuedAt,
          validUntil: quote.validUntil,
          amounts: amountsFor(access, quote),
        })) ?? null;

    const invoiceDocs = await ctx.db
      .query("invoices")
      .withIndex("by_job", (q) => q.eq("jobId", job._id))
      .collect();
    const invoices = can.money
      ? invoiceDocs
          .filter(isLive)
          .sort((a, b) => b.issuedAt - a.issuedAt)
          .map((invoice) => ({
            _id: invoice._id,
            number: invoice.number,
            status: invoice.status,
            issuedAt: invoice.issuedAt,
            dueAt: invoice.dueAt,
            amounts: amountsFor(access, invoice),
          }))
      : null;

    const slips = await ctx.db
      .query("packingSlips")
      .withIndex("by_job", (q) => q.eq("jobId", job._id))
      .collect();

    const historyRows = can.openCustomer
      ? await ctx.db
          .query("contactHistory")
          .withIndex("by_job", (q) => q.eq("jobId", job._id))
          .order("desc")
          .collect()
      : [];
    const contactName = async (cid: Id<"contacts"> | undefined) =>
      cid ? ((await ctx.db.get(cid))?.name ?? null) : null;
    const contactHistory = [];
    for (const row of historyRows) {
      contactHistory.push({
        _id: row._id,
        changedAt: row.changedAt,
        from: row.fromName ?? (await contactName(row.fromContactId)),
        to: row.toName ?? (await contactName(row.toContactId)),
        changedBy: row.changedBy
          ? nameOf(await ctx.db.get(row.changedBy))
          : null,
      });
    }

    // What the edit form offers. Only for callers who may edit.
    const people = await ctx.db
      .query("contacts")
      .withIndex("by_customer", (q) => q.eq("customerId", job.customerId))
      .collect();
    const contacts = can.edit
      ? people
          .filter((c) => c.active || c._id === job.primaryContactId)
          .map((c) => ({ _id: c._id, name: c.name }))
      : null;

    return {
      job,
      customer: customer
        ? { _id: customer._id, name: customerName(customer) }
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
        : customer?.kind === "individual"
          ? // Working for one person: they are the contact.
            {
              _id: null,
              name: customer.name,
              title: null,
              phone: customer.phone ?? null,
              email: customer.email ?? null,
            }
          : null,
      contacts,
      crew,
      pastCrew,
      request: requestDoc
        ? {
            _id: requestDoc._id,
            requestId: requestDoc.requestId,
            jobType: requestDoc.job.type,
            jobDesc: requestDoc.job.desc,
            createdAt: requestDoc.createdAt,
          }
        : null,
      quotes: quoteRows("quote"),
      proposals: quoteRows("proposal"),
      invoices,
      packingSlips: slips
        .filter(isLive)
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
        name: shownName(user),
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
      people.push({ _id: user._id, name: shownName(user) });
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
  customerId: Id<"customers">,
  contactId: Id<"contacts">,
) {
  const contact = await ctx.db.get(contactId);
  if (!contact) throw new Error("That contact no longer exists");
  if (contact.customerId !== customerId) {
    throw new Error("That contact belongs to another customer");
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
    customerId: v.id("customers"),
    managerId: v.optional(v.id("adminUsers")),
    primaryContactId: v.optional(v.id("contacts")),
    ...detailArgs,
    title: v.string(),
  },
  handler: async (ctx, { token, customerId, ...args }) => {
    const { user } = await requireAccess(ctx, token, "jobs.write");
    const customer = await loadCustomer(ctx, customerId);
    assertActiveCustomer(customer);
    if (args.managerId) await assertManager(ctx, args.managerId);
    if (args.primaryContactId) {
      await assertContact(ctx, customerId, args.primaryContactId);
    }
    return await insertJob(ctx, {
      customerId,
      title: requireText(args.title, "job title"),
      scope: optionalText(args.scope),
      status: args.status ?? "lead",
      managerId: args.managerId,
      primaryContactId: args.primaryContactId ?? customer.primaryContactId,
      siteAddress: optionalText(args.siteAddress),
      ...jobDates(args, {}),
      createdBy: user._id,
    });
  },
});

const jobBoxes = {
  managerId: v.optional(v.union(v.id("adminUsers"), v.null())),
  primaryContactId: v.optional(v.id("contacts")),
  ...detailArgs,
};

/** Edit a job. An absent field is left alone; for the manager and the dates,
 * null clears them. Changing the pinned contact is logged. */
export const update = mutation({
  args: {
    token: v.string(),
    id: v.id("jobs"),
    ...jobBoxes,
    /** What the boxes sent said before they were changed. */
    were: v.optional(v.object(jobBoxes)),
  },
  handler: async (ctx, { token, id, were, ...args }) => {
    const { user } = await requireAccess(ctx, token, "jobs.write");
    // jobs.write says what; the job must also be one the caller can see.
    await requireWidest(ctx, token, JOB_READ, { kind: "job", id });
    const job = await ctx.db.get(id);
    if (!job) throw new Error("That job no longer exists");
    assertNotArchived(job, "job");
    assertSeen(keysOf(jobBoxes), job, args, were);

    const patch: Partial<Doc<"jobs">> = {};
    if (args.title !== undefined)
      patch.title = requireText(args.title, "job title");
    if (args.scope !== undefined) patch.scope = optionalText(args.scope);
    if (args.status !== undefined) patch.status = args.status;
    if (args.siteAddress !== undefined)
      patch.siteAddress = optionalText(args.siteAddress);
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
      await assertContact(ctx, job.customerId, args.primaryContactId);
      patch.primaryContactId = args.primaryContactId;
      await ctx.db.insert("contactHistory", {
        subjectType: "job",
        customerId: job.customerId,
        jobId: id,
        ...(await changeOf(ctx, job.primaryContactId, args.primaryContactId)),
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
    const job = await ctx.db.get(jobId);
    if (job) assertNotArchived(job, "job");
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

/** Take someone off a job. The row stays, closed, as past crew. A reason is
 * required to take someone else off while their clock is running on it: see
 * moveOffJob. */
export const unassign = mutation({
  args: {
    token: v.string(),
    assignmentId: v.id("jobAssignments"),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, { token, assignmentId, reason }) => {
    // The gate comes before the read, so a caller who may not assign learns
    // nothing about which assignment ids exist.
    await requireAccess(ctx, token, "jobs.assign");
    const row = await ctx.db.get(assignmentId);
    if (!row) throw new Error("That assignment no longer exists");
    const access = await requireAssign(ctx, token, row.jobId);
    if (!(await mayMove(ctx, access, row.userId))) {
      throw new ConvexError("You do not have access to that.");
    }
    if (row.to !== undefined) return;
    const job = await ctx.db.get(row.jobId);
    if (job) assertNotArchived(job, "job");
    await ctx.db.patch(assignmentId, {
      to: Date.now(),
      unassignedBy: access.user._id,
    });
    // Off the crew means no more time on the job, including time running now.
    await moveOffJob(ctx, row.userId, row.jobId, {
      userId: access.user._id,
      reason,
    });
  },
});
