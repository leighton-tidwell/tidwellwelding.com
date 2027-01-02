import { v } from "convex/values";

/**
 * Fixed roles and what they may do. The map lives in code so a change to who
 * can see what is reviewed and tested like any other logic. Pure: no database,
 * so the client imports it too to decide what to show. Hiding is never the
 * control; the server re-checks every call through requireAccess.
 *
 * Spec: docs/admin-rbac-jobs.md.
 */

/** Lowest to highest. A role's index is its rank. */
export const ROLES = [
  "employee",
  "manager",
  "hr",
  "owner",
  "developer",
] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "users.read",
  "users.invite",
  "users.manage",
  "roles.assign",
  "overrides.manage",
  "supervision.manage",
  "wages.read",
  "wages.write",
  "time.own",
  "time.read.team",
  "time.read.all",
  "time.approve.team",
  "time.edit.all",
  "jobs.read.assigned",
  "jobs.read.team",
  "jobs.read.all",
  "jobs.write",
  "jobs.assign",
  "businesses.read",
  "businesses.write",
  "quotes.inbox",
  "financials.read",
  "financials.write",
  "resources.manage",
  "onboarding.manage",
  "onboarding.give.anyone",
  "signedpapers.read",
  "settings.shop",
  "taxforms.read",
  "system.developer",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Opens the signed copy of somebody else, and lists the ones the daily check found
 * wrong. */
export const OTHERS_COPIES: Permission = "signedpapers.read";

export const roleValidator = v.union(...ROLES.map((r) => v.literal(r)));
export const permissionValidator = v.union(
  ...PERMISSIONS.map((p) => v.literal(p)),
);

const EMPLOYEE: Permission[] = ["time.own", "jobs.read.assigned"];

const MANAGER: Permission[] = [
  ...EMPLOYEE,
  "time.read.team",
  "time.approve.team",
  "jobs.read.team",
  "jobs.assign",
  "businesses.read",
];

const HR: Permission[] = [
  "users.read",
  "users.invite",
  "users.manage",
  "roles.assign",
  "overrides.manage",
  "supervision.manage",
  "wages.read",
  "wages.write",
  "time.own",
  "time.read.team",
  "time.read.all",
  "time.approve.team",
  "time.edit.all",
  "jobs.read.assigned",
  "jobs.read.team",
  "jobs.read.all",
  "businesses.read",
  "resources.manage",
  "onboarding.manage",
  "signedpapers.read",
];

const OWNER: Permission[] = PERMISSIONS.filter((p) => p !== "system.developer");

/** Tax forms are for the owner only. */
const DEVELOPER: Permission[] = PERMISSIONS.filter(
  (p) => p !== "taxforms.read",
);

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  employee: EMPLOYEE,
  manager: MANAGER,
  hr: HR,
  owner: OWNER,
  developer: DEVELOPER,
};

/** Reading jobs, widest first: the same rule at three scopes. */
export const JOB_READ: readonly Permission[] = [
  "jobs.read.all",
  "jobs.read.team",
  "jobs.read.assigned",
];

/** What it takes to open each record's page. A job is read by JOB_READ. Quotes
 * and invoices show money, so their amounts and statuses need the same
 * permission as the rest of the page. */
export const READ_NEEDS = {
  request: "quotes.inbox",
  quote: "financials.read",
  invoice: "financials.read",
  slip: "jobs.read.all",
  customer: "businesses.read",
} as const satisfies Record<string, Permission>;

/** What archiving takes. Only who has it sees archived ones in the list. */
export const ARCHIVE_NEEDS = {
  request: "quotes.inbox",
  job: "jobs.write",
  quote: "financials.write",
  invoice: "financials.write",
  slip: "jobs.write",
  customer: "businesses.write",
} as const satisfies Record<string, Permission>;
export type ArchiveKind = keyof typeof ARCHIVE_NEEDS;

/** What each permission lets someone do, wherever one is shown. */
export const PERMISSION_LABELS: Record<Permission, string> = {
  "users.read": "See everyone's accounts",
  "users.invite":
    "Invite people, and re-send anybody's invite, whatever their role",
  "users.manage":
    "Deactivate, reactivate and reset any other account, whatever its role, and rename and set work type for people below them (a reset also needs “Invite people”)",
  "roles.assign": "Change people's roles",
  "overrides.manage": "Give or remove single permissions",
  "supervision.manage": "Set who reports to whom",
  "wages.read": "See pay rates and payroll",
  "wages.write": "Set pay rates",
  "time.own": "Clock in and out",
  "time.read.team": "See their team's time",
  "time.read.all": "See everyone's time",
  "time.approve.team": "Approve their team's weeks",
  "time.edit.all": "Edit everyone's time",
  "jobs.read.assigned": "See jobs they are on",
  "jobs.read.team": "See their team's jobs",
  "jobs.read.all": "See every job",
  "jobs.write": "Create and edit jobs",
  "jobs.assign": "Put people on jobs",
  "businesses.read": "See customers",
  "businesses.write": "Create and edit customers",
  "quotes.inbox": "See website requests",
  "financials.read": "See quotes and invoices",
  "financials.write":
    "Create and edit quotes and invoices (editing also needs “See quotes and invoices”)",
  "resources.manage": "Add, edit and delete resources",
  "onboarding.give.anyone":
    "Give any task or document to anybody, including yourself",
  "onboarding.manage":
    "Set and assign onboarding tasks, and publish documents to sign",
  "signedpapers.read": "Open everyone's signed documents",
  "settings.shop": "Change shop settings",
  "taxforms.read": "See tax forms",
  "system.developer": "Developer tools",
};

/** How an account with no role is labelled wherever roles are shown. */
export const NO_ROLE_LABEL = "No role";

export const ROLE_LABELS: Record<Role, string> = {
  employee: "Employee",
  manager: "Manager",
  hr: "HR",
  owner: "Owner",
  developer: "Developer",
};

/** Shown when an account exists but nobody has given it a role. */
export const NO_ROLE_MESSAGE =
  "This account has no role yet, so it has no admin access. Ask the owner to assign one.";

/** null is an account with no role: it ranks below everyone and holds nothing. */
export function roleRank(role: Role | null): number {
  return role === null ? -1 : ROLES.indexOf(role);
}

/**
 * Never handed out by override, whoever asks. Workers also never get to change
 * recorded time: they punch, and the office corrects. An account with no role
 * is held to the same limit.
 */
export function neverGranted(
  role: Role | null,
  permission: Permission,
): boolean {
  if (permission === "system.developer" || permission === "taxforms.read") {
    return true;
  }
  return (
    permission === "time.edit.all" && (role === null || role === "employee")
  );
}

export type OverrideRule = {
  permission: Permission;
  effect: "grant" | "deny";
  expiresAt?: number;
};

/** role ∪ grants − denies, ignoring expired overrides. Deny wins. */
export function effectivePermissions(
  role: Role,
  overrides: readonly OverrideRule[],
  now: number,
): Set<Permission> {
  const live = overrides.filter(
    (o) => o.expiresAt === undefined || o.expiresAt > now,
  );
  const set = new Set<Permission>(ROLE_PERMISSIONS[role]);
  for (const o of live) {
    if (o.effect === "grant" && !neverGranted(role, o.permission)) {
      set.add(o.permission);
    }
  }
  for (const o of live) if (o.effect === "deny") set.delete(o.permission);
  return set;
}

export type Actor = { role: Role; permissions: ReadonlySet<Permission> };

/** Developers can act on anyone; everyone else only on people ranked below.
 * Links to an account and turning it off and on don't use this: see
 * accountRules.ts. */
export function outranks(actor: Role, target: Role | null): boolean {
  return actor === "developer" || roleRank(actor) > roleRank(target);
}

/**
 * The roles this actor may hand out. Owner and developer can assign up
 * to their own rank; anyone else holding roles.assign, by role or by override,
 * stops at HR and never above their own rank. Developer is developer-only.
 *
 * Never a role holding a permission this actor's own role gives but they were
 * denied. One their role never gave doesn't count: a developer still assigns
 * owner. Employee is always possible.
 */
export function assignableRoles(actor: Actor): Role[] {
  if (!actor.permissions.has("roles.assign")) return [];
  const top =
    actor.role === "owner" || actor.role === "developer"
      ? roleRank(actor.role)
      : Math.min(roleRank(actor.role), roleRank("hr"));
  const denied = ROLE_PERMISSIONS[actor.role].filter(
    (p) => !actor.permissions.has(p),
  );
  return ROLES.filter(
    (r) =>
      roleRank(r) <= top &&
      (r === "employee" ||
        !denied.some((p) => ROLE_PERMISSIONS[r].includes(p))),
  );
}

/** Why an actor may not move `target` from `from` to `to`, or null if allowed. */
export function roleChangeRefusal(
  actor: Actor,
  from: Role | null,
  to: Role,
): string | null {
  if (!actor.permissions.has("roles.assign")) {
    return "You cannot assign roles.";
  }
  if (!outranks(actor.role, from)) {
    return "You can only change the role of someone below you.";
  }
  if (!assignableRoles(actor).includes(to)) {
    return `You cannot assign the ${ROLE_LABELS[to]} role.`;
  }
  return null;
}

/**
 * Why an actor may not set this override on someone of `targetRole`, or null.
 * You can only grant or deny a permission you hold, only to someone below you,
 * and some permissions are never grantable at all. Undoing an override follows
 * the same rules, except that a grant nobody could make now can still go.
 */
export function overrideRefusal(
  actor: Actor,
  targetRole: Role | null,
  permission: Permission,
  effect: "grant" | "deny" | "undo",
): string | null {
  if (!actor.permissions.has("overrides.manage")) {
    return "You cannot manage overrides.";
  }
  if (!outranks(actor.role, targetRole)) {
    return "You can only set overrides for someone below you.";
  }
  if (effect === "grant" && neverGranted(targetRole, permission)) {
    return permission === "time.edit.all"
      ? "Workers cannot be allowed to change recorded time. Change their role instead."
      : `“${PERMISSION_LABELS[permission]}” is never granted by override.`;
  }
  if (!actor.permissions.has(permission)) {
    return `You do not have “${PERMISSION_LABELS[permission]}” yourself, so you cannot ${effect} it.`;
  }
  return null;
}
