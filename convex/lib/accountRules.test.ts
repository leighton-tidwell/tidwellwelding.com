import { describe, expect, test } from "vitest";
import {
  type AccountAction,
  accountRefusal,
  needsOwnPassword,
  overrideNeedsPassword,
  roleNeedsPassword,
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

test("giving a role asks for the same or a higher one, and for every role that manages accounts", () => {
  const asked = ROLES.map((actor) =>
    [...ROLES, null].filter((given) => roleNeedsPassword(actor, given)),
  );
  expect(asked).toEqual([
    ["employee", "manager", "hr", "owner", "developer"],
    ["manager", "hr", "owner", "developer"],
    ["hr", "owner", "developer"],
    ["hr", "owner", "developer"],
    ["hr", "owner", "developer"],
  ]);
});

describe("overrideNeedsPassword", () => {
  const grant = { effect: "grant" } as const;
  const deny = { effect: "deny" } as const;
  const until = (expiresAt: number | null) => ({ ...deny, expiresAt });

  test("a grant asks only for the two permissions about accounts", () => {
    expect(
      PERMISSIONS.filter((p) => overrideNeedsPassword(p, null, grant)),
    ).toEqual(["users.invite", "users.manage"]);
    expect(
      PERMISSIONS.filter((p) => overrideNeedsPassword(p, deny, null)),
    ).toEqual(["users.invite", "users.manage"]);
  });

  test.each([
    ["a deny replaced by a grant", deny, grant, true],
    ["a lasting deny that gets an end", until(null), until(5), true],
    ["a deny that ends sooner", until(5), until(4), true],
    ["a deny that ends later", until(4), until(5), false],
    ["a deny that loses its end", until(5), deny, false],
    ["the same deny again", until(5), until(5), false],
    ["a new deny", null, deny, false],
    ["a grant replaced by a deny", grant, until(5), false],
    ["a grant removed", grant, null, false],
  ])("%s", (_name, saved, next, asks) => {
    expect(overrideNeedsPassword("users.manage", saved, next)).toBe(asks);
  });
});
