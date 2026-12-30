import { describe, expect, test } from "vitest";
import {
  type AccountAction,
  accountRefusal,
  needsOwnPassword,
} from "./accountRules";
import { PERMISSIONS, type Permission, ROLES } from "./permissions";

const SELF = "You cannot change your own account here.";
const NO_ACCESS = "You do not have access to that.";

const needs: [AccountAction, Permission[]][] = [
  ["invite", ["users.invite"]],
  ["reset", ["users.invite", "users.manage"]],
  ["off", ["users.manage"]],
  ["on", ["users.manage"]],
];

describe.each(needs)("accountRefusal: %s", (action, permissions) => {
  const ask = (held: readonly Permission[], targetId = "other") =>
    accountRefusal(action, { id: "me", permissions: new Set(held) }, targetId);

  test("takes exactly its permissions, for any account but your own", () => {
    expect(ask(permissions)).toBeNull();
    expect(ask(PERMISSIONS, "me")).toBe(SELF);
  });

  test("is refused when any one of them is missing", () => {
    for (const missing of permissions) {
      const rest = PERMISSIONS.filter((p) => p !== missing);
      expect(ask(rest)).toBe(NO_ACCESS);
    }
  });
});

test("your own password is asked for the same or a higher role, not a lower one", () => {
  const asked = ROLES.map((actor) =>
    [...ROLES, null].filter((target) => needsOwnPassword(actor, target)),
  );
  expect(asked).toEqual([
    ["employee", "manager", "hr", "owner", "developer"],
    ["manager", "hr", "owner", "developer"],
    ["hr", "owner", "developer"],
    ["owner", "developer"],
    ["developer"],
  ]);
});
