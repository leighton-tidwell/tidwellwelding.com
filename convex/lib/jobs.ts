import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { type Access, requireWidest } from "./access";
import { assertNotArchived, isArchived } from "./archive";
import { seesJobs } from "./archiveAll";
import { nextNumber } from "./documentNumbers";
import type { JobStatus } from "./jobStatus";
import { JOB_READ } from "./permissions";

/**
 * Writing jobs from the places that start one: the jobs screen and the quote
 * request inbox. Reads and access live in convex/jobs.ts and
 * convex/lib/access.ts.
 */

type NewJob = {
  customerId: Id<"customers">;
  title: string;
  scope?: string;
  status: JobStatus;
  managerId?: Id<"adminUsers">;
  primaryContactId?: Id<"contacts">;
  siteAddress?: string;
  startsAt?: number;
  dueAt?: number;
  createdBy?: Id<"adminUsers">;
  createdAt?: number;
};

export async function insertJob(ctx: MutationCtx, fields: NewJob) {
  const now = Date.now();
  const createdAt = fields.createdAt ?? now;
  return await ctx.db.insert("jobs", {
    ...fields,
    number: await nextNumber(ctx, "jobs", createdAt),
    createdAt,
    updatedAt: now,
  });
}

/** Refuse to write a quote, invoice or slip that is on a job outside the
 * caller's scope. One on no job has nothing to check. */
export async function requireJobScope(
  ctx: Pick<QueryCtx, "db">,
  token: string,
  jobId: Id<"jobs"> | undefined,
): Promise<void> {
  if (!jobId) return;
  await requireWidest(ctx, token, JOB_READ, { kind: "job", id: jobId });
}

/** Whether the caller may change this quote or invoice: what its writes check
 * with `financials.write` and requireJobScope. For its page, which offers only
 * what the server takes. */
export async function canEditMoney(
  ctx: Pick<QueryCtx, "db">,
  access: Access,
  { jobId }: { jobId?: Id<"jobs"> },
): Promise<boolean> {
  return (
    access.permissions.has("financials.write") &&
    (await seesJobs(ctx, access, jobId ? [jobId] : []))
  );
}

/** A job the caller can see, for a record being started on it. */
export async function loadVisibleJob(
  ctx: MutationCtx,
  token: string,
  jobId: Id<"jobs">,
): Promise<Doc<"jobs"> & { customerId: Id<"customers"> }> {
  await requireWidest(ctx, token, JOB_READ, { kind: "job", id: jobId });
  const job = await ctx.db.get(jobId);
  if (!job) throw new Error("That job no longer exists");
  assertNotArchived(job, "job");
  const { customerId } = job;
  if (!customerId || !(await ctx.db.get(customerId))) {
    throw new Error("That job's customer no longer exists");
  }
  return { ...job, customerId };
}

/** Move a job forward only from the statuses listed, so a later stage set by
 * hand is never pulled back by an automatic step. */
export async function advanceJob(
  ctx: MutationCtx,
  jobId: Id<"jobs"> | undefined,
  from: readonly JobStatus[],
  to: JobStatus,
) {
  if (!jobId) return;
  const job = await ctx.db.get(jobId);
  if (job && !isArchived(job) && from.includes(job.status)) {
    await ctx.db.patch(jobId, { status: to, updatedAt: Date.now() });
  }
}

const TITLE_MAX = 80;

/** A job title from the customer's own words: the first line of the request,
 * cut at a word near 80 characters. */
export function titleFromRequest(request: Doc<"quoteRequests">): string {
  const line = request.job.desc.trim().split("\n")[0]?.trim() ?? "";
  const base = line || request.job.type;
  if (base.length <= TITLE_MAX) return base;
  const cut = base.slice(0, TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
