import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { findSession } from "../auth";
import { LOCKED_MESSAGE } from "./onboardingLock";
import { isLockedNow } from "./onboardingLockNow";
import {
  type Actor,
  effectivePermissions,
  NO_ROLE_MESSAGE,
  type Permission,
  type Role,
} from "./permissions";

/**
 * The one gate for admin data. Every admin query and mutation calls
 * requireAccess, or another of the checks below where no one permission fits,
 * before it reads ctx.db. docs/onboarding-lock.md lists the few that call an
 * "even locked" one instead. `takeReadTicket` (../fileReads.ts) has no session:
 * it takes a ticket that works once.
 */

export type Scope = "own" | "team" | "all";

/** A row a call is about. Time entries join this in a later PR. */
export type Resource =
  { kind: "user"; id: Id<"adminUsers"> } | { kind: "job"; id: Id<"jobs"> };

export type Access = Actor & {
  sessionId: Id<"adminSessions">;
  user: Doc<"adminUsers">;
  scope: Scope;
};

type Ctx = Pick<QueryCtx, "db">;

/** Deny by default: an account with no stored role holds no role at all. */
export function roleOf(user: Doc<"adminUsers">): Role | null {
  return user.role ?? null;
}

/** Whether this is the account whose id is in `ADMIN_OWNER_ID`, an env var on
 * the Convex deployment. Only the id counts, not the role or status the account
 * has now. Without the setting it is no account. */
export const isAdminOwnerId = (userId: Id<"adminUsers">): boolean =>
  userId === process.env.ADMIN_OWNER_ID;

/** Whether this is the second account that may run signing (`mayRunSigning`):
 * its id is in `ADMIN_SIGNING_DEVELOPER_ID` and its role is Developer. */
export const isSigningDeveloper = (user: Doc<"adminUsers">): boolean =>
  user._id === process.env.ADMIN_SIGNING_DEVELOPER_ID &&
  roleOf(user) === "developer";

/** Whether People has to leave this account's role and permissions as they are:
 * nobody can change its role or save a deny for it. */
export const isKeptAccount = (user: Doc<"adminUsers">): boolean =>
  isAdminOwnerId(user._id) || isSigningDeveloper(user);

/** Rows written before status existed carry none; their password says which. */
export function statusOf(
  user: Doc<"adminUsers">,
): "invited" | "active" | "deactivated" {
  return user.status ?? (user.passwordSetAt ? "active" : "invited");
}

/** The account in `ADMIN_OWNER_ID`, only while it is active and an owner. */
const isSigningOwner = (user: Doc<"adminUsers">): boolean =>
  isAdminOwnerId(user._id) &&
  roleOf(user) === "owner" &&
  statusOf(user) === "active";

/** Whether this account may run signing. Two at most may: the owner account in
 * `ADMIN_OWNER_ID` and the developer account in `ADMIN_SIGNING_DEVELOPER_ID`,
 * each only while it is active and has that role, and the second only while the
 * first may. No permission decides it. */
export async function mayRunSigning(
  ctx: Ctx,
  user: Doc<"adminUsers">,
): Promise<boolean> {
  if (isSigningOwner(user)) return true;
  if (!isSigningDeveloper(user) || statusOf(user) !== "active") return false;
  const id = ctx.db.normalizeId("adminUsers", process.env.ADMIN_OWNER_ID ?? "");
  const owner = id && (await ctx.db.get(id));
  return !!owner && isSigningOwner(owner);
}

export async function permissionsFor(
  ctx: Ctx,
  user: Doc<"adminUsers">,
  role: Role,
): Promise<Set<Permission>> {
  const overrides = await ctx.db
    .query("permissionOverrides")
    .withIndex("by_user", (q) => q.eq("userId", user._id))
    .collect();
  return effectivePermissions(role, overrides, Date.now());
}

/** What part of the data a permission reaches, read off its name. */
export function scopeOf(permission: Permission): Scope {
  if (permission.endsWith(".team")) return "team";
  if (permission === "time.own" || permission.endsWith(".assigned")) {
    return "own";
  }
  return "all";
}

/** True when `id` reports to `managerId`, directly or through others. */
export async function isInTeam(
  ctx: Ctx,
  managerId: Id<"adminUsers">,
  id: Id<"adminUsers">,
): Promise<boolean> {
  const seen = new Set<string>();
  let current = await ctx.db.get(id);
  while (current?.supervisorId && !seen.has(current._id)) {
    if (current.supervisorId === managerId) return true;
    seen.add(current._id);
    current = await ctx.db.get(current.supervisorId);
  }
  return false;
}

/** Who is on a job right now: assignments not yet ended. */
export async function openAssignments(ctx: Ctx, jobId: Id<"jobs">) {
  const rows = await ctx.db
    .query("jobAssignments")
    .withIndex("by_job", (q) => q.eq("jobId", jobId))
    .collect();
  return rows.filter((row) => row.to === undefined);
}

/**
 * Own: the caller is on the job's crew now. Team: also a job they manage, or
 * one whose current crew includes anyone who reports to them. Past crew do
 * not keep a job: taking someone off is how access to it ends.
 */
async function jobInScope(
  ctx: Ctx,
  access: Access,
  jobId: Id<"jobs">,
): Promise<boolean> {
  const job = await ctx.db.get(jobId);
  if (!job) return false;
  const me = access.user._id;
  const crew = await openAssignments(ctx, jobId);
  if (crew.some((row) => row.userId === me)) return true;
  if (access.scope !== "team") return false;
  if (job.managerId === me) return true;
  for (const row of crew) {
    if (await isInTeam(ctx, me, row.userId)) return true;
  }
  return false;
}

/** Whether a resource sits inside the scope `access` was granted with. */
export async function inScope(
  ctx: Ctx,
  access: Access,
  resource: Resource,
): Promise<boolean> {
  if (access.scope === "all") return true;
  if (resource.kind === "job")
    return await jobInScope(ctx, access, resource.id);
  if (resource.id === access.user._id) return true;
  if (access.scope === "team") {
    return await isInTeam(ctx, access.user._id, resource.id);
  }
  return false;
}

/** The session a token belongs to and its account, or null when it has run out or
 * the account isn't active. Not a gate: the account may have no role, or be
 * locked. */
export async function liveSession(
  ctx: Ctx,
  token: string,
): Promise<{
  session: Doc<"adminSessions">;
  user: Doc<"adminUsers">;
} | null> {
  const session = await findSession(ctx, token);
  if (!session || session.expiresAt <= Date.now()) return null;
  const user = await ctx.db.get(session.userId);
  return user && statusOf(user) === "active" ? { session, user } : null;
}

/**
 * The signed-in user and their effective permissions, whatever they are, also
 * while open onboarding tasks lock the console for them. So call it only for
 * what a locked person may still do, such as finishing those tasks or clocking
 * out, and only for their own rows.
 */
export async function requireSessionEvenLocked(
  ctx: Ctx,
  token: string,
): Promise<Access> {
  const signedIn = await liveSession(ctx, token);
  if (!signedIn) throw new ConvexError("Not signed in.");
  const { session, user } = signedIn;
  const role = roleOf(user);
  if (role === null) throw new ConvexError(NO_ROLE_MESSAGE);
  return {
    sessionId: session._id,
    user,
    role,
    permissions: await permissionsFor(ctx, user, role),
    scope: "all",
  };
}

/** The signed-in user and their effective permissions, whatever they are.
 * Refuses somebody who is locked (docs/onboarding-lock.md). */
export async function requireSession(ctx: Ctx, token: string): Promise<Access> {
  const access = await requireSessionEvenLocked(ctx, token);
  if (await isLockedNow(ctx, access.user)) {
    throw new ConvexError(LOCKED_MESSAGE);
  }
  return access;
}

/**
 * Resolve the session, require one permission, and when a resource is named,
 * require it to sit inside that permission's scope (own, team or all).
 */
export async function requireAccess(
  ctx: Ctx,
  token: string,
  permission: Permission,
  resource?: Resource,
): Promise<Access> {
  return await requireWidest(ctx, token, [permission], resource);
}

/**
 * requireAccess for what a locked person may still do, on their own rows only.
 * See requireSessionEvenLocked.
 */
export async function requireAccessEvenLocked(
  ctx: Ctx,
  token: string,
  permission: Permission,
): Promise<Access> {
  const session = await requireSessionEvenLocked(ctx, token);
  return await requireOneOf(ctx, session, [permission]);
}

/**
 * Like requireAccess, for a family of permissions that differ only in scope,
 * such as jobs.read.all / .team / .assigned. Uses the widest one the caller
 * holds, so a deny on the wide one narrows them rather than locking them out.
 */
export async function requireWidest(
  ctx: Ctx,
  token: string,
  widestFirst: readonly Permission[],
  resource?: Resource,
): Promise<Access> {
  const session = await requireSession(ctx, token);
  return await requireOneOf(ctx, session, widestFirst, resource);
}

/** The permission and scope check that these gates share. */
async function requireOneOf(
  ctx: Ctx,
  session: Access,
  widestFirst: readonly Permission[],
  resource?: Resource,
): Promise<Access> {
  const permission = widestFirst.find((p) => session.permissions.has(p));
  if (!permission) throw new ConvexError("You do not have access to that.");
  const access = { ...session, scope: scopeOf(permission) };
  if (resource && !(await inScope(ctx, access, resource))) {
    throw new ConvexError("You do not have access to that.");
  }
  return access;
}
