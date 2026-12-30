import {
  type Actor,
  type Permission,
  ROLE_PERMISSIONS,
  type Role,
  roleRank,
} from "./permissions";

/** Who may email a link to somebody else's account, or turn it off or on. The
 * server and the People page both ask here. */

const NEEDS = {
  /** Send the first set-password link again. */
  invite: ["users.invite"],
  /** A reset can replace a password that works, so it takes both. */
  reset: ["users.invite", "users.manage"],
  off: ["users.manage"],
  on: ["users.manage"],
} as const satisfies Record<string, readonly Permission[]>;
export type AccountAction = keyof typeof NEEDS;

/** Why this person may not do this to that account, or null when they may. The
 * permission is all it takes, whatever the other account's role: nobody's
 * account is out of reach, except your own. */
export function accountRefusal(
  action: AccountAction,
  actor: { id: string; permissions: Actor["permissions"] },
  targetId: string,
): string | null {
  if (actor.id === targetId) return "You cannot change your own account here.";
  return NEEDS[action].every((needed) => actor.permissions.has(needed))
    ? null
    : "You do not have access to that.";
}

/** Whether a reset, off or on also takes the actor's own password: it does for
 * an account of the same or a higher role. */
export function needsOwnPassword(actor: Role, target: Role | null): boolean {
  return roleRank(target) >= roleRank(actor);
}

/** The permissions that reach other people's accounts. */
const ACCOUNT_PERMISSIONS: readonly Permission[] = [
  "users.invite",
  "users.manage",
];

/** Whether giving somebody this role, or inviting them to it, also takes the
 * actor's own password: for the same or a higher role, and for any role that
 * can invite or manage accounts. */
export function roleNeedsPassword(actor: Role, given: Role | null): boolean {
  return (
    needsOwnPassword(actor, given) ||
    (given !== null &&
      ACCOUNT_PERMISSIONS.some((p) => ROLE_PERMISSIONS[given].includes(p)))
  );
}

/** One person's rule for one permission. Without `expiresAt` it stays. */
type Rule = { effect: "grant" | "deny"; expiresAt?: number | null };

/** Whether this change of somebody's rule for a permission also takes the
 * actor's own password: for one that reaches accounts, granting it, and
 * lifting a deny or letting it end sooner. `next` null removes the rule. */
export function overrideNeedsPassword(
  permission: Permission,
  saved: Rule | null,
  next: Rule | null,
): boolean {
  if (!ACCOUNT_PERMISSIONS.includes(permission)) return false;
  if (next?.effect === "grant") return true;
  if (saved?.effect !== "deny") return false;
  return next === null || endOf(next) < endOf(saved);
}

const endOf = (rule: Rule) => rule.expiresAt ?? Number.POSITIVE_INFINITY;
