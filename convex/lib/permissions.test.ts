import { describe, expect, test } from "vitest";
import {
  assignableRoles,
  effectivePermissions,
  neverGranted,
  outranks,
  overrideRefusal,
  type Permission,
  ROLE_PERMISSIONS,
  ROLES,
  type Role,
  roleChangeRefusal,
} from "./permissions";

const NOW = 1_000_000;
const MONEY: Permission[] = ["financials.read", "financials.write"];

function actor(role: Role, extra: Permission[] = []) {
  return {
    role,
    permissions: new Set<Permission>([...ROLE_PERMISSIONS[role], ...extra]),
  };
}

describe("role map", () => {
  test("only owner and developer hold money by default", () => {
    for (const role of ["employee", "manager", "hr"] as const) {
      for (const p of MONEY) expect(ROLE_PERMISSIONS[role]).not.toContain(p);
    }
    for (const role of ["owner", "developer"] as const) {
      for (const p of MONEY) expect(ROLE_PERMISSIONS[role]).toContain(p);
    }
  });

  test("HR runs people and time, not the quote inbox or shop settings", () => {
    const hr = ROLE_PERMISSIONS.hr;
    for (const p of [
      "users.invite",
      "users.manage",
      "roles.assign",
      "supervision.manage",
      "wages.read",
      "time.edit.all",
    ] as const) {
      expect(hr).toContain(p);
    }
    expect(hr).not.toContain("quotes.inbox");
    expect(hr).not.toContain("settings.shop");
  });

  test("HR, owner and developer manage onboarding; workers and managers don't", () => {
    const holds = (role: Role) =>
      ROLE_PERMISSIONS[role].includes("onboarding.manage");
    expect(ROLES.filter(holds)).toEqual(["hr", "owner", "developer"]);
  });

  test("HR, owner and developer open everyone's signed documents; anybody can get that or lose it", () => {
    const holds = (role: Role) =>
      ROLE_PERMISSIONS[role].includes("signedpapers.read");
    expect(ROLES.filter(holds)).toEqual(["hr", "owner", "developer"]);
    for (const role of [...ROLES, null]) {
      for (const effect of ["grant", "deny"] as const) {
        const refusal = overrideRefusal(
          actor("developer"),
          role,
          "signedpapers.read",
          effect,
        );
        expect(refusal, `${effect} ${role}`).toBeNull();
      }
    }
  });

  test("a manager sees their team's time and jobs, no wages or people admin", () => {
    const m = ROLE_PERMISSIONS.manager;
    expect(m).toEqual(
      expect.arrayContaining([
        "time.read.team",
        "time.approve.team",
        "jobs.read.team",
        "jobs.assign",
      ]),
    );
    for (const p of ["wages.read", "users.read", "jobs.read.all"] as const) {
      expect(m).not.toContain(p);
    }
  });

  test("an employee has only their own clock and assigned jobs", () => {
    expect([...ROLE_PERMISSIONS.employee].sort()).toEqual([
      "jobs.read.assigned",
      "time.own",
    ]);
  });

  test("only the owner sees tax forms, and every other default is as listed", () => {
    const employee = ["time.own", "jobs.read.assigned"];
    const manager = [
      ...employee,
      "time.read.team",
      "time.approve.team",
      "jobs.read.team",
      "jobs.assign",
      "businesses.read",
    ];
    const hr = [
      ...manager.filter((p) => p !== "jobs.assign"),
      "users.read",
      "users.invite",
      "users.manage",
      "roles.assign",
      "overrides.manage",
      "supervision.manage",
      "wages.read",
      "wages.write",
      "time.read.all",
      "time.edit.all",
      "jobs.read.all",
      "resources.manage",
      "onboarding.manage",
      "signedpapers.read",
    ];
    const ownerAndDeveloper = [
      ...hr,
      "onboarding.give.anyone",
      "jobs.assign",
      "jobs.write",
      "businesses.write",
      "quotes.inbox",
      "financials.read",
      "financials.write",
      "settings.shop",
    ];
    const expected: Record<Role, string[]> = {
      employee,
      manager,
      hr,
      owner: [...ownerAndDeveloper, "taxforms.read"],
      developer: [...ownerAndDeveloper, "system.developer"],
    };
    for (const role of ROLES) {
      expect([...ROLE_PERMISSIONS[role]].sort(), role).toEqual(
        expected[role].sort(),
      );
    }
  });
});

describe("effectivePermissions", () => {
  test("a grant adds one permission to the role", () => {
    const set = effectivePermissions(
      "manager",
      [{ permission: "financials.read", effect: "grant" }],
      NOW,
    );
    expect(set.has("financials.read")).toBe(true);
    expect(set.has("financials.write")).toBe(false);
  });

  test("a deny removes a role permission", () => {
    const set = effectivePermissions(
      "owner",
      [{ permission: "financials.write", effect: "deny" }],
      NOW,
    );
    expect(set.has("financials.write")).toBe(false);
    expect(set.has("financials.read")).toBe(true);
  });

  test("deny beats grant for the same permission", () => {
    const set = effectivePermissions(
      "employee",
      [
        { permission: "businesses.read", effect: "grant" },
        { permission: "businesses.read", effect: "deny" },
      ],
      NOW,
    );
    expect(set.has("businesses.read")).toBe(false);
  });

  test("an expired override no longer applies", () => {
    const set = effectivePermissions(
      "manager",
      [
        { permission: "financials.read", effect: "grant", expiresAt: NOW },
        { permission: "time.own", effect: "deny", expiresAt: NOW - 1 },
      ],
      NOW,
    );
    expect(set.has("financials.read")).toBe(false);
    expect(set.has("time.own")).toBe(true);
  });

  test("system.developer never comes from a grant", () => {
    const set = effectivePermissions(
      "owner",
      [{ permission: "system.developer", effect: "grant" }],
      NOW,
    );
    expect(set.has("system.developer")).toBe(false);
  });

  test("a grant never lets anyone but the owner see tax forms", () => {
    const granted = (role: Role) =>
      effectivePermissions(
        role,
        [{ permission: "taxforms.read", effect: "grant" }],
        NOW,
      ).has("taxforms.read");
    expect(ROLES.filter(granted)).toEqual(["owner"]);
  });

  test("a deny takes tax forms from the owner, also beside a grant", () => {
    const owner = (...effects: ("grant" | "deny")[]) =>
      effectivePermissions(
        "owner",
        effects.map((effect) => ({ permission: "taxforms.read", effect })),
        NOW,
      ).has("taxforms.read");
    expect(owner()).toBe(true);
    expect(owner("deny")).toBe(false);
    expect(owner("deny", "grant")).toBe(false);
  });

  test("a grant never lets a worker change recorded time", () => {
    const granted = (role: "employee" | "manager") =>
      effectivePermissions(
        role,
        [{ permission: "time.edit.all", effect: "grant" }],
        NOW,
      ).has("time.edit.all");
    expect(granted("employee")).toBe(false);
    expect(granted("manager")).toBe(true);
  });
});

describe("overrideRefusal", () => {
  test("the owner can grant money to a manager", () => {
    expect(
      overrideRefusal(actor("owner"), "manager", "financials.read", "grant"),
    ).toBeNull();
  });

  test("you cannot grant what you do not hold", () => {
    expect(
      overrideRefusal(actor("hr"), "manager", "financials.read", "grant"),
    ).toContain("do not have");
  });

  test("you cannot set overrides on a peer or someone above you", () => {
    expect(
      overrideRefusal(actor("hr"), "hr", "time.read.all", "grant"),
    ).toContain("below you");
    expect(
      overrideRefusal(actor("owner"), "owner", "jobs.write", "deny"),
    ).toContain("below you");
  });

  test("system.developer is refused even from a developer", () => {
    expect(
      overrideRefusal(actor("developer"), "owner", "system.developer", "grant"),
    ).toContain("never granted");
  });

  test("nobody can grant tax forms, whatever role the account has", () => {
    for (const role of [...ROLES, null]) {
      expect(neverGranted(role, "taxforms.read"), `${role}`).toBe(true);
      // A developer may act on every role, so rank isn't what refuses it.
      expect(
        overrideRefusal(
          actor("developer", ["taxforms.read"]),
          role,
          "taxforms.read",
          "grant",
        ),
      ).toContain("never granted");
    }
    expect(
      overrideRefusal(actor("owner"), "hr", "taxforms.read", "grant"),
    ).toContain("never granted");
  });

  test("a worker, or an account with no role, is refused the right to change time", () => {
    for (const role of ["employee", null] as const) {
      expect(
        overrideRefusal(actor("owner"), role, "time.edit.all", "grant"),
      ).toContain("Workers cannot");
    }
    expect(
      overrideRefusal(actor("owner"), "manager", "time.edit.all", "grant"),
    ).toBeNull();
  });

  test("you need overrides.manage at all", () => {
    expect(
      overrideRefusal(actor("manager"), "employee", "time.own", "deny"),
    ).toContain("cannot manage overrides");
  });
});

describe("role assignment", () => {
  test("HR assigns up to HR and no higher", () => {
    expect(assignableRoles(actor("hr"))).toEqual(["employee", "manager", "hr"]);
    expect(roleChangeRefusal(actor("hr"), "employee", "owner")).toContain(
      "Owner",
    );
  });

  test("only a developer can make a developer", () => {
    expect(assignableRoles(actor("owner"))).not.toContain("developer");
    expect(assignableRoles(actor("developer"))).toContain("developer");
  });

  test("roles.assign by override never reaches above HR or the holder's rank", () => {
    const manager = actor("manager", ["roles.assign"]);
    expect(assignableRoles(manager)).toEqual(["employee", "manager"]);
  });

  /** Someone of `role` with this one permission denied. */
  const denied = (role: Role, permission: Permission, expiresAt?: number) => ({
    role,
    permissions: effectivePermissions(
      role,
      [
        { permission, effect: "grant" },
        { permission, effect: "deny", expiresAt },
      ],
      NOW,
    ),
  });

  test("a role holding a permission the actor was denied can't be assigned", () => {
    const papers = denied("hr", "signedpapers.read");
    expect(assignableRoles(papers)).toEqual(["employee", "manager"]);
    expect(roleChangeRefusal(papers, "employee", "hr")).toBe(
      "You cannot assign the HR role.",
    );
    expect(assignableRoles(denied("hr", "time.read.team"))).toEqual([
      "employee",
    ]);
    // Employee holds this one, and can still be assigned.
    expect(assignableRoles(denied("hr", "time.own"))).toEqual(["employee"]);
    // Once it has ended it no longer counts.
    expect(assignableRoles(denied("hr", "signedpapers.read", NOW))).toEqual([
      "employee",
      "manager",
      "hr",
    ]);
  });

  test("a permission the actor's role never gave is not one they were denied", () => {
    // No developer holds taxforms.read, which owner does.
    expect(assignableRoles(actor("developer"))).toEqual([...ROLES]);
    expect(assignableRoles(actor("owner"))).toEqual([
      "employee",
      "manager",
      "hr",
      "owner",
    ]);
    for (const role of ["owner", "developer"] as const) {
      expect(assignableRoles(denied(role, "financials.read"))).toEqual([
        "employee",
        "manager",
        "hr",
      ]);
    }
  });

  test("you cannot change the role of a peer", () => {
    expect(roleChangeRefusal(actor("hr"), "hr", "employee")).toContain(
      "below you",
    );
  });

  test("an account with no role ranks below everyone", () => {
    expect(outranks("employee", null)).toBe(true);
    expect(roleChangeRefusal(actor("hr"), null, "manager")).toBeNull();
    expect(
      overrideRefusal(actor("owner"), null, "time.own", "grant"),
    ).toBeNull();
  });

  test("a developer can change anyone's role, owners included", () => {
    expect(roleChangeRefusal(actor("developer"), "owner", "hr")).toBeNull();
  });
});
