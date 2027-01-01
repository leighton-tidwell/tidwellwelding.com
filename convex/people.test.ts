import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EMAIL } from "../src/lib/business";
import { api, internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import { requireAccess } from "./lib/access";
import {
  NO_ROLE_MESSAGE,
  PERMISSIONS,
  type Permission,
  ROLES,
  type Role,
} from "./lib/permissions";
import { rateLimiter } from "./rateLimits";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
]);

// Both email layers are mocked; the SDK mock records what would have gone out
// so a test can follow the link exactly as the invitee would.
const sdkSendMock = vi.hoisted(() => vi.fn());
vi.mock("@convex-dev/resend", () => ({
  Resend: class {
    sendEmailManually = async (
      _ctx: unknown,
      _opts: unknown,
      send: (id: string) => Promise<string>,
    ) => send("email-id");
  },
}));
vi.mock("resend", () => ({
  Resend: class {
    emails = {
      // The notices have their own tests, in accountNotices.test.ts.
      send: async (email: { subject: string }) =>
        /turned o|^New password on/.test(email.subject)
          ? { data: { id: "notice" }, error: null }
          : sdkSendMock(email),
    };
  },
}));

const PASSWORD = "correct horse battery staple";

function setup() {
  const t = convexTest(schema, modules);
  rateLimiterComponent.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

beforeEach(() => {
  sdkSendMock.mockReset();
  sdkSendMock.mockResolvedValue({ data: { id: "sent" }, error: null });
  vi.stubEnv("RESEND_API_KEY", "test-key-not-real");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A signed-in account of the given role, set up through the real link. */
async function person(
  t: T,
  role: Role,
  email = `${role}@example.com`,
): Promise<{ id: Id<"adminUsers">; token: string }> {
  const id = await t.mutation(internal.auth.createAdminUser, { email, role });
  const link = await t.mutation(internal.auth.issueSetupToken, { userId: id });
  await t.mutation(api.auth.setPassword, { token: link, password: PASSWORD });
  return { id, token: await login(t, email) };
}

async function login(t: T, email: string): Promise<string> {
  const res = await t.mutation(api.auth.login, { email, password: PASSWORD });
  if (!res.ok || !res.token) throw new Error(`login failed: ${res.error}`);
  return res.token;
}

async function refused(p: Promise<unknown>, snippet = "access") {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "expected the call to be refused").toBeInstanceOf(ConvexError);
  expect(String((err as ConvexError<string>).data)).toContain(snippet);
}

/** The setup link in the most recent email, as the recipient would click it. */
function lastLinkToken(): string {
  const call = sdkSendMock.mock.calls.at(-1);
  const text = (call?.[0] as { text?: string } | undefined)?.text ?? "";
  const match = text.match(/set-password\?token=([0-9a-f]{64})/);
  if (!match?.[1]) throw new Error("no link in the email");
  return match[1];
}

const audits = (t: T, targetId: Id<"adminUsers">) =>
  t.run(async (ctx) =>
    ctx.db
      .query("auditLog")
      .withIndex("by_target", (q) => q.eq("targetId", targetId))
      .collect(),
  );

describe("who may see admin data", () => {
  test("an employee is refused invoices, customers, quotes, people and settings", async () => {
    const t = setup();
    const { token } = await person(t, "employee");
    await refused(t.query(api.invoices.list, { token }));
    await refused(t.query(api.customers.list, { token }));
    await refused(t.query(api.adminQuotes.list, { token }));
    await refused(t.query(api.people.list, { token }));
    await refused(t.query(api.settings.getLaborRateAdmin, { token }));
    await refused(t.query(api.packingSlips.list, { token }));
  });

  test("HR sees people but no money", async () => {
    const t = setup();
    const { token } = await person(t, "hr");
    expect(await t.query(api.people.list, { token })).toHaveLength(1);
    await refused(t.query(api.invoices.list, { token }));
    await refused(t.query(api.adminQuotes.list, { token }));
    await refused(t.query(api.settings.getLaborRateAdmin, { token }));
  });

  test("the owner still reads invoices", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    expect(await t.query(api.invoices.list, { token })).toEqual([]);
  });

  test("a granted override opens money to one manager, and a deny closes it", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const manager = await person(t, "manager");
    await refused(t.query(api.invoices.list, { token: manager.token }));

    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: manager.id,
      permission: "financials.read",
      effect: "grant",
      reason: "Runs the Ferris contract",
    });
    expect(await t.query(api.invoices.list, { token: manager.token })).toEqual(
      [],
    );
    expect(await t.query(api.customers.list, { token: manager.token })).toEqual(
      [],
    );

    // Money without the customers: the invoices stay, the customers don't.
    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: manager.id,
      permission: "businesses.read",
      effect: "deny",
      reason: "Only checks the bills",
    });
    expect(await t.query(api.invoices.list, { token: manager.token })).toEqual(
      [],
    );
    await refused(t.query(api.customers.list, { token: manager.token }));

    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: manager.id,
      permission: "financials.read",
      effect: "deny",
      reason: "Contract ended",
    });
    await refused(t.query(api.invoices.list, { token: manager.token }));
    const log = await audits(t, manager.id);
    expect(log.filter((a) => a.action === "override.set")).toHaveLength(3);
  });
});

describe("who gets the shop's labor rate", () => {
  /** A shop with a rate set, and one account whose permissions change. */
  async function shop(role: Role) {
    const t = setup();
    await t.mutation(internal.settings.setLaborRate, { rate: 95 });
    const developer = await person(t, "developer");
    const { id, token } = await person(t, role);
    return {
      rate: () => t.query(api.settings.getLaborRateAdmin, { token }),
      change: () =>
        t.mutation(api.settings.setLaborRateAdmin, { token, rate: 1 }),
      override: (effect: "grant" | "deny", permission: Permission) =>
        t.mutation(api.people.setOverride, {
          token: developer.token,
          userId: id,
          permission,
          effect,
          reason: "Test",
        }),
    };
  }

  test("someone given both money permissions reads it but can't change it", async () => {
    const { rate, change, override } = await shop("manager");
    await override("grant", "financials.read");
    await override("grant", "financials.write");
    expect(await rate()).toBe(95);
    await refused(change());
    expect(await rate()).toBe(95);
  });

  test("someone who may only see money is let in without it", async () => {
    const { rate, change, override } = await shop("manager");
    await refused(rate());
    await override("grant", "financials.read");
    expect(await rate()).toBeNull();
    await refused(change());
  });

  test("a denied permission does not count", async () => {
    const { rate, change, override } = await shop("owner");
    await override("deny", "settings.shop");
    expect(await rate()).toBe(95);
    await refused(change());
    await override("deny", "financials.write");
    expect(await rate()).toBeNull();
    await override("deny", "financials.read");
    await refused(rate());
    // Shop settings are enough with no money permission at all.
    await override("grant", "settings.shop");
    expect(await rate()).toBe(95);
  });
});

describe("overrides", () => {
  test("HR cannot grant money it does not hold", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const manager = await person(t, "manager");
    await refused(
      t.mutation(api.people.setOverride, {
        token: hr.token,
        userId: manager.id,
        permission: "financials.read",
        effect: "grant",
        reason: "x",
      }),
      "do not have",
    );
  });

  test("an override needs a reason", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const employee = await person(t, "employee");
    await refused(
      t.mutation(api.people.setOverride, {
        token: owner.token,
        userId: employee.id,
        permission: "businesses.read",
        effect: "grant",
        reason: "  ",
      }),
      "why",
    );
  });

  test("removing an override is audited with what it was", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const employee = await person(t, "employee");
    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: employee.id,
      permission: "businesses.read",
      effect: "grant",
      reason: "Site contact lookups",
    });
    const [row] = (await t.query(api.people.list, { token: owner.token })).find(
      (p) => p.id === employee.id,
    )!.overrides;
    await t.mutation(api.people.removeOverride, {
      token: owner.token,
      overrideId: row!.id,
    });
    const removed = (await audits(t, employee.id)).find(
      (a) => a.action === "override.remove",
    );
    expect(removed?.before).toMatchObject({
      permission: "businesses.read",
      reason: "Site contact lookups",
    });
  });
});

describe("undoing overrides", () => {
  test("HR cannot lift or overwrite a deny the owner set", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const hr = await person(t, "hr");
    const manager = await person(t, "manager");
    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: manager.id,
      permission: "time.approve.team",
      effect: "deny",
      reason: "Under review",
    });
    const [row] = (await t.query(api.people.list, { token: hr.token })).find(
      (p) => p.id === manager.id,
    )!.overrides;
    await refused(
      t.mutation(api.people.removeOverride, {
        token: hr.token,
        overrideId: row!.id,
      }),
      "above you",
    );
    await refused(
      t.mutation(api.people.setOverride, {
        token: hr.token,
        userId: manager.id,
        permission: "time.approve.team",
        effect: "grant",
        reason: "Review done",
      }),
      "above you",
    );
  });

  test("HR cannot remove an override on a permission it does not hold", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const hr = await person(t, "hr");
    const manager = await person(t, "manager");
    await t.mutation(api.people.setOverride, {
      token: hr.token,
      userId: manager.id,
      permission: "users.read",
      effect: "grant",
      reason: "Needs the staff list",
    });
    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: hr.id,
      permission: "users.read",
      effect: "deny",
      reason: "Testing",
    });
    // Permissions are read on every call, so the deny bites at once.
    await refused(t.query(api.people.list, { token: hr.token }));
    const [row] = (await t.query(api.people.list, { token: owner.token })).find(
      (p) => p.id === manager.id,
    )!.overrides;
    await refused(
      t.mutation(api.people.removeOverride, {
        token: hr.token,
        overrideId: row!.id,
      }),
      "do not have",
    );
  });
});

describe("invites", () => {
  test("HR invites an employee: invited account, a 72h invite link that works once, and an audit row", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const before = Date.now();
    const res = await t.action(api.people.invite, {
      token: hr.token,
      email: "New.Hire@Example.com",
      name: "New Hire",
      role: "employee",
      workType: "contractor",
    });
    expect(res.emailed).toBe(true);

    const hire = (await t.query(api.people.list, { token: hr.token })).find(
      (p) => p.email === "new.hire@example.com",
    )!;
    expect(hire).toMatchObject({ status: "invited", role: "employee" });
    expect(hire.linkExpiresAt).toBeGreaterThanOrEqual(
      before + 72 * 60 * 60 * 1000,
    );
    const tokens = await t.run(async (ctx) =>
      ctx.db.query("setupTokens").collect(),
    );
    expect(tokens.find((r) => r.userId === hire.id)?.purpose).toBe("invite");

    const link = lastLinkToken();
    await t.mutation(api.auth.setPassword, { token: link, password: PASSWORD });
    await login(t, "new.hire@example.com");
    const after = (await t.query(api.people.list, { token: hr.token })).find(
      (p) => p.id === hire.id,
    );
    expect(after?.status).toBe("active");
    await refused(
      t.mutation(api.auth.setPassword, { token: link, password: PASSWORD }),
      "invalid",
    );

    const log = await audits(t, hire.id);
    expect(log[0]).toMatchObject({ action: "user.invite", actorId: hr.id });
  });

  test("a local backend without the fake's address says the invite wasn't emailed", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    vi.stubEnv("RESEND_BASE_URL", undefined);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await t.action(api.people.invite, {
      token: hr.token,
      email: "new.hire@example.com",
      name: "New Hire",
      role: "employee",
      workType: "contractor",
    });
    expect(res.emailed).toBe(false);
    expect(sdkSendMock).not.toHaveBeenCalled();
  });

  test("HR cannot invite an owner", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    await refused(
      t.action(api.people.invite, {
        token: hr.token,
        email: "boss@example.com",
        name: "Boss",
        role: "owner",
      }),
      "Owner",
    );
  });

  test("an employee cannot invite anyone", async () => {
    const t = setup();
    const employee = await person(t, "employee");
    await refused(
      t.action(api.people.invite, {
        token: employee.token,
        email: "friend@example.com",
        name: "Friend",
        role: "employee",
      }),
    );
  });

  test("re-sending an invite burns the older link", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    await t.action(api.people.invite, {
      token: hr.token,
      email: "slow@example.com",
      name: "Slow Reader",
      role: "employee",
      workType: "contractor",
    });
    const first = lastLinkToken();
    const hire = (await t.query(api.people.list, { token: hr.token })).find(
      (p) => p.email === "slow@example.com",
    )!;
    vi.useFakeTimers({ now: Date.now() + 15 * 60_000, toFake: ["Date"] });
    await t.action(api.people.sendLink, { token: hr.token, userId: hire.id });
    const second = lastLinkToken();
    expect(second).not.toBe(first);

    expect(await t.query(api.auth.checkSetupToken, { token: first })).toEqual({
      state: "spent",
    });
    await t.mutation(api.auth.setPassword, {
      token: second,
      password: PASSWORD,
    });
    await login(t, "slow@example.com");
  });
});

describe("a grant saved before the rules forbade it", () => {
  /** A worker holding a grant nobody could make now, put there directly. */
  async function leftover(t: T) {
    const hr = await person(t, "hr");
    const worker = await person(t, "employee");
    const overrideId = await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        userId: worker.id,
        permission: "time.edit.all",
        effect: "grant",
        reason: "Set long ago",
        grantedBy: hr.id,
        createdAt: Date.now(),
      }),
    );
    return { hr, worker, overrideId };
  }

  test("can be removed by hand, but not made again", async () => {
    const t = setup();
    const { hr, worker, overrideId } = await leftover(t);
    await t.mutation(api.people.removeOverride, {
      token: hr.token,
      overrideId,
    });
    expect(await t.run((ctx) => ctx.db.get(overrideId))).toBeNull();
    await expect(
      t.mutation(api.people.setOverride, {
        token: hr.token,
        userId: worker.id,
        permission: "time.edit.all",
        effect: "grant",
        reason: "Put it back",
      }),
    ).rejects.toThrow("Workers cannot be allowed to change recorded time");
  });

  test("goes when the role changes, with a line in the audit log", async () => {
    const t = setup();
    const { hr, worker, overrideId } = await leftover(t);
    await t.mutation(api.people.setOverride, {
      token: hr.token,
      userId: worker.id,
      permission: "users.read",
      effect: "grant",
      reason: "Needs the staff list",
    });
    await t.mutation(api.people.setRole, {
      token: hr.token,
      userId: worker.id,
      role: "manager",
    });
    expect(await t.run((ctx) => ctx.db.get(overrideId))).toBeNull();
    // A grant that either role may hold stays.
    const [row] = (await t.query(api.people.list, { token: hr.token })).filter(
      (p) => p.id === worker.id,
    );
    expect(row?.overrides.map((o) => o.permission)).toEqual(["users.read"]);
    expect((await audits(t, worker.id)).slice(-2)).toMatchObject([
      { action: "override.remove", before: { permission: "time.edit.all" } },
      { action: "user.role", before: "employee", after: "manager" },
    ]);
  });
});

describe("tax forms", () => {
  test("only the owner's account has the permission, and no one can be given it", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const developer = await person(t, "developer");
    const hr = await person(t, "hr");
    const holds = async ({ token }: { token: string }) =>
      (await t.query(api.people.me, { token }))?.permissions.includes(
        "taxforms.read",
      );
    expect(await holds(owner)).toBe(true);
    expect(await holds(developer)).toBe(false);
    expect(await holds(hr)).toBe(false);

    for (const { token } of [owner, developer]) {
      await refused(
        t.mutation(api.people.setOverride, {
          token,
          userId: hr.id,
          permission: "taxforms.read",
          effect: "grant",
          reason: "Asked for it",
        }),
        "never granted",
      );
    }
    // Nor does a grant that is there anyway do anything.
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        userId: hr.id,
        permission: "taxforms.read",
        effect: "grant",
        reason: "Put there directly",
        grantedBy: owner.id,
        createdAt: Date.now(),
      }),
    );
    expect(await holds(hr)).toBe(false);
  });
});

describe("names", () => {
  test("the owner names their own account and people below them, and the audit log keeps it", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const worker = await person(t, "employee");
    for (const who of [owner, worker]) {
      await t.mutation(api.people.setName, {
        token: owner.token,
        userId: who.id,
        name: "  Sam Doe ",
      });
      expect((await audits(t, who.id)).at(-1)).toMatchObject({
        action: "user.name",
        actorId: owner.id,
        after: "Sam Doe",
      });
    }
    const me = await t.query(api.people.me, { token: owner.token });
    expect(me?.name).toBe("Sam Doe");
  });

  test("a worker cannot rename themselves, and HR cannot rename the owner", async () => {
    const t = setup();
    const [owner, hr, worker] = [
      await person(t, "owner"),
      await person(t, "hr"),
      await person(t, "employee"),
    ];
    const rename = (token: string, userId: Id<"adminUsers">, name = "X") =>
      t.mutation(api.people.setName, { token, userId, name });
    await refused(rename(worker.token, worker.id));
    await refused(rename(hr.token, owner.id), "below you");
    await refused(rename(hr.token, worker.id, "  "), "Enter a name");
    await refused(rename(hr.token, worker.id, "x".repeat(101)), "under 101");
  });

  test("a name with a hidden or text-turning character is refused, on an invite too", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    for (const name of [
      "Sam\u202eeoD",
      "Sam\u200bDoe",
      "Sam\nDoe",
      "\u3164",
      "\u2800",
    ]) {
      await refused(
        t.mutation(api.people.setName, {
          token: owner.token,
          userId: owner.id,
          name,
        }),
        "hidden character",
      );
      await refused(
        t.action(api.people.invite, {
          token: owner.token,
          name,
          email: "new@example.com",
          role: "employee",
        }),
        "hidden character",
      );
    }
    await refused(
      t.action(api.people.invite, {
        token: owner.token,
        name: "Sam Doe",
        title: "Welder\u202e",
        email: "new@example.com",
        role: "employee",
      }),
      "The title has a hidden character",
    );
  });
});

test("a name has to be readable and can't pass for another one", async () => {
  const t = setup();
  const owner = await person(t, "owner");
  const rename = (name: string) =>
    t.mutation(api.people.setName, {
      token: owner.token,
      userId: owner.id,
      name,
    });
  await refused(rename("123"), "Use letters");
  await refused(rename("Sam \u{1d159}"), "Use letters");
  await refused(rename("S\u0430m Doe"), "two alphabets");
  await rename("\uff33am \u{1d403}oe");
  expect((await t.run((ctx) => ctx.db.get(owner.id)))?.name).toBe("Sam Doe");
  await rename("Sam\u00a0\u2003O’Doe-Núñez, Jr. (2)");
  const stored = await t.run((ctx) => ctx.db.get(owner.id));
  expect(stored?.name).toBe("Sam O’Doe-Núñez, Jr. (2)");
});

test("a very long name is refused before the slow work, and one that gets shorter is kept", async () => {
  const t = setup();
  const { id, token } = await person(t, "owner");
  const rename = (name: string) =>
    t.mutation(api.people.setName, { token, userId: id, name });
  const normalize = vi.spyOn(String.prototype, "normalize");
  try {
    const long = `Sam${"\u0301\u0323".repeat(40_000)}`;
    await refused(rename(long), "under 101");
    await refused(rename(`Sam${"\u0301".repeat(498)}`), "under 101");
    await refused(
      t.action(api.people.invite, {
        token,
        name: long,
        email: "new@example.com",
        role: "employee",
      }),
      "under 101",
    );
    await refused(
      t
        .mutation(api.people.updateMyProfile, { token, name: long })
        .catch((err: ConvexError<{ message: string }>) => {
          throw new ConvexError(err.data.message);
        }),
      "under 101",
    );
    // The most a letter can shrink: five typed units become one.
    await rename("\u{1d6c2}\u0313\u0300\u0345".repeat(100));
    const shrunk = await t.run((ctx) => ctx.db.get(id));
    expect(shrunk?.name).toBe("\u1f82".repeat(100));
    await rename(`\n${" ".repeat(5000)}Sam${"\u2003 ".repeat(5000)}Doe\n `);
    expect((await t.run((ctx) => ctx.db.get(id)))?.name).toBe("Sam Doe");
    const lengths = normalize.mock.contexts.map((text) => String(text).length);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(500);
  } finally {
    normalize.mockRestore();
  }
});

describe("work type", () => {
  type WorkType = "employee" | "contractor";
  const setType = (
    t: T,
    token: string,
    userId: Id<"adminUsers">,
    workType: WorkType = "contractor",
  ) => t.mutation(api.people.setWorkType, { token, userId, workType });
  /** An account nobody has signed in to, made without a work type, as every
   * account from before the field was. */
  const account = (t: T, role: Role, email = `other-${role}@example.com`) =>
    t.mutation(internal.auth.createAdminUser, { email, role });
  const stored = async (t: T, id: Id<"adminUsers">) =>
    (await t.run((ctx) => ctx.db.get(id)))?.workType;
  const shown = async (t: T, token: string, id: Id<"adminUsers">) =>
    (await t.query(api.people.list, { token })).find((p) => p.id === id)
      ?.workType;
  const changes = async (t: T, id: Id<"adminUsers">) =>
    (await audits(t, id)).filter((row) => row.action === "user.workType");

  // Written out, so a change to who ranks above whom has to be made here too.
  test.each<[Role, Role[], string]>([
    ["employee", [], "access"],
    ["manager", [], "access"],
    ["hr", ["employee", "manager"], "below you"],
    ["owner", ["employee", "manager", "hr"], "below you"],
    ["developer", [...ROLES], "never refused"],
  ])("%s may set it for: %j", async (role, allowed, refusal) => {
    const t = setup();
    const actor = await person(t, role);
    for (const other of ROLES) {
      const id = await account(t, other);
      if (allowed.includes(other)) {
        await setType(t, actor.token, id);
        expect(await stored(t, id)).toBe("contractor");
      } else {
        await refused(setType(t, actor.token, id), refusal);
        expect(await stored(t, id)).toBeUndefined();
        expect(await changes(t, id)).toEqual([]);
      }
    }
  });

  test.each<[Role, string]>([
    ["employee", "access"],
    ["manager", "access"],
    ["hr", "your own"],
    ["owner", "your own"],
    ["developer", "your own"],
  ])("%s cannot set their own", async (role, refusal) => {
    const t = setup();
    const { id, token } = await person(t, role);
    await refused(setType(t, token, id), refusal);
    expect(await stored(t, id)).toBeUndefined();
    expect(await changes(t, id)).toEqual([]);
  });

  test("it goes with the permission: a deny stops HR, and a grant still reaches only people below", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const hr = await person(t, "hr");
    const manager = await person(t, "manager");
    const worker = await account(t, "employee");
    const peer = await account(t, "manager");
    const override = (userId: Id<"adminUsers">, effect: "grant" | "deny") =>
      t.mutation(api.people.setOverride, {
        token: owner.token,
        userId,
        permission: "users.manage",
        effect,
        reason: "Example",
      });
    await override(hr.id, "deny");
    await refused(setType(t, hr.token, worker));
    await override(manager.id, "grant");
    await setType(t, manager.token, worker);
    expect(await stored(t, worker)).toBe("contractor");
    await refused(setType(t, manager.token, peer), "below you");
  });

  test("an account from before the field reads as not set, and each real change writes one row", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const worker = await account(t, "employee");
    expect(await shown(t, hr.token, worker)).toBeNull();

    await setType(t, hr.token, worker, "employee");
    expect(await shown(t, hr.token, worker)).toBe("employee");
    await setType(t, hr.token, worker, "employee");
    await setType(t, hr.token, worker, "contractor");
    expect(await shown(t, hr.token, worker)).toBe("contractor");

    const by = { actorId: hr.id, targetId: worker };
    expect(await changes(t, worker)).toMatchObject([
      { ...by, before: null, after: "employee" },
      { ...by, before: "employee", after: "contractor" },
    ]);
  });

  test("a deactivated person's can still be corrected, like their name", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const userId = await account(t, "employee");
    await t.mutation(api.people.setActive, {
      token: hr.token,
      userId,
      active: false,
    });
    await setType(t, hr.token, userId);
    expect(await t.run((ctx) => ctx.db.get(userId))).toMatchObject({
      status: "deactivated",
      workType: "contractor",
    });
  });

  test("a value that is neither is refused, later and in the invite", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const worker = await account(t, "employee");
    const unknown = "volunteer" as WorkType;
    await expect(setType(t, hr.token, worker, unknown)).rejects.toThrow(
      /Validator error/,
    );
    await expect(
      t.action(api.people.invite, {
        token: hr.token,
        email: "new@example.com",
        name: "Sam Doe",
        role: "employee",
        workType: unknown,
      }),
    ).rejects.toThrow(/Validator error/);
    expect(await stored(t, worker)).toBeUndefined();
    expect(await t.query(api.people.list, { token: hr.token })).toHaveLength(2);
  });

  test("an invite records it and audits it, and one without it leaves it not set", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const invite = async (email: string, role: Role, workType?: WorkType) => {
      await t.action(api.people.invite, {
        token,
        email,
        name: "Sam Doe",
        role,
        ...(workType && { workType }),
      });
      const people = await t.query(api.people.list, { token });
      const hire = people.find((p) => p.email === email)!;
      return { hire, log: await audits(t, hire.id) };
    };

    const contractor = await invite(
      "contractor@example.com",
      "employee",
      "contractor",
    );
    expect(contractor.hire.workType).toBe("contractor");
    expect(contractor.log).toMatchObject([
      { action: "user.invite", after: { workType: "contractor" } },
      { action: "user.invite.email", after: { outcome: "sent" } },
    ]);

    const unsaid = await invite("unsaid@example.com", "owner");
    expect(unsaid.hire.workType).toBeNull();
    expect(unsaid.log).toHaveLength(2);
    expect(unsaid.log[0]?.action).toBe("user.invite");
    expect(unsaid.log[0]?.after).not.toHaveProperty("workType");
  });

  const ORDINARY = ["employee", "manager", "hr"] as const;
  const rowCounts = (t: T) =>
    t.run(async (ctx) => ({
      accounts: (await ctx.db.query("adminUsers").collect()).length,
      links: (await ctx.db.query("setupTokens").collect()).length,
      audits: (await ctx.db.query("auditLog").collect()).length,
    }));

  test.each(ORDINARY)(
    "an invite as %s without one is refused, and leaves no account, link, audit row or email",
    async (role) => {
      const t = setup();
      const { token } = await person(t, "owner");
      const before = await rowCounts(t);
      const invite = { token, email: "new@example.com", name: "Sam Doe", role };
      const answer = await t.action(api.people.invite, invite).catch((e) => e);
      expect(answer).toBeInstanceOf(ConvexError);
      expect(answer.data).toBe(
        "Choose a work type: Contractor or On payroll. If you don't see that choice, reload the page.",
      );
      expect(await rowCounts(t)).toEqual(before);
      expect(sdkSendMock).not.toHaveBeenCalled();

      await t.action(api.people.invite, { ...invite, workType: "employee" });
      expect(await rowCounts(t)).toEqual({
        accounts: before.accounts + 1,
        links: before.links + 1,
        // The invite, and what came of its email.
        audits: before.audits + 2,
      });
      expect(sdkSendMock).toHaveBeenCalledTimes(1);
    },
  );

  test("only an owner or developer can be invited without one, and a type that is sent is kept for every role", async () => {
    const t = setup();
    const { token } = await person(t, "developer");
    const invite = async (role: Role, workType?: WorkType) => {
      const email = `${role}-${workType}@example.com`;
      const args = { token, email, name: "Sam Doe", role, workType };
      await t.action(api.people.invite, args).catch(() => {});
      const people = await t.query(api.people.list, { token });
      const hire = people.find((p) => p.email === email);
      return hire ? hire.workType : "nobody";
    };
    const results: Record<string, unknown[]> = {};
    for (const role of ROLES) {
      results[role] = [
        await invite(role),
        await invite(role, "contractor"),
        await invite(role, "employee"),
      ];
    }
    expect(results).toEqual({
      employee: ["nobody", "contractor", "employee"],
      manager: ["nobody", "contractor", "employee"],
      hr: ["nobody", "contractor", "employee"],
      owner: [null, "contractor", "employee"],
      developer: [null, "contractor", "employee"],
    });
  });

  describe("at a role change", () => {
    /** Made as `from`, or left without a role. */
    async function moving(from: Role | null, workType?: WorkType) {
      const t = setup();
      const actor = await person(t, "developer");
      const id = await account(t, from ?? "employee");
      const role = from ?? undefined;
      await t.run((ctx) => ctx.db.patch(id, { role, workType }));
      const made = (await audits(t, id)).length;
      const to = (next: Role) =>
        t.mutation(api.people.setRole, {
          token: actor.token,
          userId: id,
          role: next,
        });
      const written = async () => (await audits(t, id)).slice(made);
      return { t, id, actor, to, written };
    }

    test.each<[Role | null, Role]>([
      [null, "employee"],
      [null, "manager"],
      [null, "hr"],
      ["owner", "employee"],
      ["developer", "hr"],
      ["employee", "manager"],
      ["hr", "employee"],
    ])(
      "from %s to %s, a missing one becomes contractor, with one audit row for each",
      async (from, next) => {
        const { t, id, actor, to, written } = await moving(from);
        await to(next);
        expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({
          role: next,
          workType: "contractor",
        });
        const by = { actorId: actor.id, targetId: id };
        const rows = [
          { ...by, action: "user.workType", before: null, after: "contractor" },
          { ...by, action: "user.role", before: from, after: next },
        ];
        expect(await written()).toMatchObject(rows);
        // The same role again writes nothing.
        await to(next);
        expect(await written()).toHaveLength(rows.length);
      },
    );

    test("one that is stored stays, the same role again fills in nothing, and neither does becoming owner or developer", async () => {
      const outcome = async (
        from: Role | null,
        next: Role,
        workType?: WorkType,
      ) => {
        const { t, id, to, written } = await moving(from, workType);
        await to(next);
        const actions = (await written()).map((row) => row.action);
        return [await stored(t, id), ...actions];
      };
      for (const type of ["employee", "contractor"] as const) {
        expect(await outcome("employee", "manager", type)).toEqual([
          type,
          "user.role",
        ]);
        expect(await outcome("manager", "owner", type)).toEqual([
          type,
          "user.role",
        ]);
        expect(await outcome("owner", "hr", type)).toEqual([type, "user.role"]);
      }
      expect(await outcome("employee", "employee")).toEqual([undefined]);
      for (const top of ["owner", "developer"] as const) {
        expect(await outcome("manager", top)).toEqual([undefined, "user.role"]);
        expect(await outcome(null, top)).toEqual([undefined, "user.role"]);
      }
      // What it is measured against: here one is filled in.
      expect(await outcome("employee", "manager")).toEqual([
        "contractor",
        "user.workType",
        "user.role",
      ]);
    });

    test("one set before there is a role is stored and outlives the role, and without one it becomes contractor", async () => {
      const set = await moving(null);
      await setType(set.t, set.actor.token, set.id, "employee");
      expect(await stored(set.t, set.id)).toBe("employee");
      await set.to("manager");
      expect(await stored(set.t, set.id)).toBe("employee");
      expect(await changes(set.t, set.id)).toMatchObject([
        { before: null, after: "employee" },
      ]);

      const unset = await moving(null);
      await unset.to("manager");
      expect(await stored(unset.t, unset.id)).toBe("contractor");
    });
  });

  test("inviting goes with users.invite: seeing people is not enough", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const hr = await person(t, "hr");
    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: hr.id,
      permission: "users.invite",
      effect: "deny",
      reason: "Example",
    });
    const invite = {
      token: hr.token,
      email: "new@example.com",
      name: "Sam Doe",
      role: "employee" as const,
    };
    await refused(
      t.action(api.people.invite, { ...invite, workType: "contractor" }),
    );
    // Without a work type too, it is the permission that is named.
    await refused(t.action(api.people.invite, invite));
    // They still see everyone, and nobody was added or emailed.
    expect(await t.query(api.people.list, { token: hr.token })).toHaveLength(2);
    expect(sdkSendMock).not.toHaveBeenCalled();
  });

  test.each<WorkType>(["contractor", "employee"])(
    "the invite email never says they are: %s",
    async (workType) => {
      const t = setup();
      const hr = await person(t, "hr");
      await t.action(api.people.invite, {
        token: hr.token,
        email: "new@example.com",
        name: "Sam Doe",
        role: "manager",
        workType,
      });
      expect(sdkSendMock).toHaveBeenCalledTimes(1);
      const email = JSON.stringify(sdkSendMock.mock.calls[0]);
      expect(email).toContain("Sam Doe");
      expect(email).not.toMatch(/contractor|employee|work ?type/i);
    },
  );

  test("setting it changes that one field and adds one audit row, nothing else in the database", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const owner = await person(t, "owner");
    const worker = await person(t, "employee");
    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: worker.id,
      permission: "jobs.read.all",
      effect: "grant",
      reason: "Example",
    });
    await t.run(async (ctx) => {
      const by = { createdBy: hr.id };
      await ctx.db.insert("payRates", {
        userId: worker.id,
        centsPerHour: 100,
        effectiveFrom: 0,
        setBy: hr.id,
        setAt: 0,
      });
      const task = async (title: string) => {
        const taskId = await ctx.db.insert("onboardingTasks", {
          ...by,
          kind: "video",
          title,
          active: true,
          updatedAt: 0,
        });
        const versionId = await ctx.db.insert("onboardingVersions", {
          ...by,
          taskId,
          number: 1,
          title,
          bucket: "resources",
          file: { key: "example-key", sha256: "0".repeat(64), bytes: 1 },
          createdAt: 0,
        });
        await ctx.db.patch(taskId, { currentVersion: versionId });
        return { taskId, versionId };
      };
      const mine = await task("Example task they have");
      await ctx.db.insert("onboardingAssignments", {
        ...mine,
        userId: worker.id,
        kind: "video",
        order: 0,
        assignedBy: hr.id,
        assignedAt: 0,
        state: "open",
      });
      // On their new list, but it can't be given: it isn't in Resources.
      const { taskId } = await task("Example video for contractors");
      await ctx.db.insert("onboardingDefaults", {
        role: "employee",
        workType: "contractor",
        taskIds: [taskId],
        updatedAt: 0,
      });
    });
    const everything = () =>
      t.run(async (ctx) => {
        const names = Object.keys(schema.tables) as TableNames[];
        const rows = names.map((name) => ctx.db.query(name).collect());
        return (await Promise.all(rows)).flat();
      });

    const before = await everything();
    await setType(t, hr.token, worker.id);
    const after = await everything();

    const added = after.filter((r) => !before.some((b) => b._id === r._id));
    expect(added).toMatchObject([{ action: "user.workType" }]);
    expect(after.filter((r) => !added.includes(r))).toEqual(
      before.map((r) =>
        r._id === worker.id ? { ...r, workType: "contractor" } : r,
      ),
    );
    // Still signed in, and not told: only the list of people carries it.
    const me = await t.query(api.people.me, { token: worker.token });
    expect(me?.id).toBe(worker.id);
    expect(me).not.toHaveProperty("workType");
    await refused(t.query(api.people.list, { token: worker.token }));
  });
});

describe("whether the console is locked", () => {
  test("nobody is locked, and without a session that counts there is no answer", async () => {
    const t = setup();
    const me = (token: string) => t.query(api.people.me, { token });
    for (const role of ROLES) {
      const { id, token } = await person(t, role);
      expect(await me(token)).toMatchObject({ id, role, locked: false });
    }
    expect(await me("0".repeat(64))).toBeNull();

    const token = await login(t, "employee@example.com");
    const set = (fields: Partial<Doc<"adminUsers">>) =>
      t.run(async (ctx) => {
        const user = await ctx.db
          .query("adminUsers")
          .withIndex("by_email", (q) => q.eq("email", "employee@example.com"))
          .unique();
        if (user) await ctx.db.patch(user._id, fields);
      });
    await set({ status: "deactivated" });
    expect(await me(token)).toBeNull();
    await set({ status: "active", role: undefined });
    expect(await me(token)).toBeNull();
    await set({ role: "employee" });
    expect((await me(token))?.locked).toBe(false);
  });

  test("the number a page sends along changes nothing, also with an old open task", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    for (const role of ROLES) {
      const { id, token } = role === "hr" ? hr : await person(t, role);
      await t.run(async (ctx) => {
        const by = { createdBy: hr.id, createdAt: 0 };
        const taskId = await ctx.db.insert("onboardingTasks", {
          createdBy: hr.id,
          kind: "video",
          title: "Example task",
          active: true,
          updatedAt: 0,
        });
        const versionId = await ctx.db.insert("onboardingVersions", {
          ...by,
          taskId,
          number: 1,
          title: "Example task",
          bucket: "resources",
          file: { key: "example-key", sha256: "0".repeat(64), bytes: 1 },
        });
        await ctx.db.insert("onboardingAssignments", {
          userId: id,
          taskId,
          versionId,
          kind: "video",
          order: 0,
          assignedBy: hr.id,
          assignedAt: 0,
          state: "open",
        });
      });
      const without = await t.query(api.people.me, { token });
      expect(without).toMatchObject({ id, role, locked: false });
      const now = Date.now();
      for (const asked of [now, 0, -1, 1.5, now * 2, NaN]) {
        expect(await t.query(api.people.me, { token, asked })).toEqual(without);
      }
    }
  });
});

test("only the two accounts that run signing are told that they do, and only while they do", async () => {
  const t = setup();
  const owner = await person(t, "owner");
  const developer = await person(t, "developer");
  const hr = await person(t, "hr");
  const runs = async ({ token }: { token: string }) =>
    (await t.query(api.people.me, { token }))?.runsSigning;
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  expect(await runs(owner)).toBe(true);
  expect(await runs(developer)).toBe(false);

  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer.id);
  expect(await runs(developer)).toBe(true);
  expect(await runs(hr)).toBe(false);

  vi.stubEnv("ADMIN_OWNER_ID", hr.id);
  expect(await runs(owner)).toBe(false);
  expect(await runs(developer)).toBe(false);
  expect(await runs(hr)).toBe(false);
});

test("asking whether a session counts gives nothing and changes nothing", async () => {
  const t = setup();
  const { id, token } = await person(t, "employee");
  const everything = () =>
    t.run(async (ctx) => {
      const names = Object.keys(schema.tables) as TableNames[];
      const rows = names.map((name) => ctx.db.query(name).collect());
      return (await Promise.all(rows)).flat();
    });
  const signedIn = async (session = token) => {
    const before = await everything();
    const answer = await t
      .query(api.people.signedIn, { token: session })
      .catch((error: ConvexError<string>) => error.data);
    expect(await everything()).toEqual(before);
    return answer;
  };
  const set = (fields: Partial<Doc<"adminUsers">>) =>
    t.run((ctx) => ctx.db.patch(id, fields));

  expect(await signedIn()).toBeNull();
  expect(await signedIn("0".repeat(64))).toBe("Not signed in.");
  await set({ status: "deactivated" });
  expect(await signedIn()).toBe("Not signed in.");
  await set({ status: "active", role: undefined });
  expect(await signedIn()).toBe(NO_ROLE_MESSAGE);
  await set({ role: "employee" });
  expect(await signedIn()).toBeNull();
  await t.run(async (ctx) => {
    for (const session of await ctx.db.query("adminSessions").collect()) {
      await ctx.db.patch(session._id, { expiresAt: Date.now() });
    }
  });
  expect(await signedIn()).toBe("Not signed in.");
});

describe("your own profile", () => {
  const PHONE = "817-555-0142";
  const row = (t: T, id: Id<"adminUsers">) => t.run((ctx) => ctx.db.get(id));
  const store = (
    t: T,
    id: Id<"adminUsers">,
    fields: Partial<Doc<"adminUsers">>,
  ) => t.run((ctx) => ctx.db.patch(id, fields));
  /** The save is refused, and says which box it is about. */
  const refusedBox = async (
    save: Promise<unknown>,
    field: "name" | "phone",
    message: string,
  ) => {
    const err = await save.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConvexError);
    expect((err as ConvexError<Record<string, string>>).data).toStrictEqual({
      field,
      message: expect.stringContaining(message),
    });
  };

  test.each(ROLES)(
    "%s reads and changes their own name and phone",
    async (role) => {
      const t = setup();
      const { id, token } = await person(t, role);
      await t.mutation(api.people.updateMyProfile, {
        token,
        name: "  Sam Doe ",
        phone: ` ${PHONE} `,
      });
      expect(await t.query(api.people.myProfile, { token })).toMatchObject({
        name: "Sam Doe",
        phone: PHONE,
        role,
      });
      const mine = { actorId: id, targetId: id };
      const rows = (await audits(t, id)).slice(-2);
      expect(rows).toMatchObject([
        { ...mine, action: "user.name", after: "Sam Doe" },
        { ...mine, action: "user.phone", after: PHONE },
      ]);
    },
  );

  test("a colleague's name can't be taken, and a save that tries keeps nothing", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const pat = await person(t, "manager");
    const gone = await person(t, "hr");
    const { id, token } = await person(t, "employee");
    await store(t, pat.id, { name: "Pat O'Roe" });
    await store(t, gone.id, { name: "Lee Poe", status: "deactivated" });
    await store(t, id, { name: "Sam Doe" });
    // Invited, and hasn't signed in yet.
    await t.action(api.people.invite, {
      token: owner.token,
      name: "Kim O\u2019Coe",
      email: "new@example.com",
      role: "employee",
      workType: "contractor",
    });
    const before = [await row(t, id), await audits(t, id)];
    for (const name of [
      "Pat O'Roe",
      "PAT  o\u2019roe.",
      "Lee Poe",
      "kim o'coe",
      "Unnamed owner",
      "un-named Owner",
      "Unknown person",
      "removed",
    ]) {
      // A bad phone beside it doesn't change which box is named.
      for (const phone of [PHONE, "555-0142"]) {
        await refusedBox(
          t.mutation(api.people.updateMyProfile, { token, name, phone }),
          "name",
          "That name is taken or too close to another one.",
        );
      }
    }
    expect([await row(t, id), await audits(t, id)]).toStrictEqual(before);
  });

  test.each([
    ["capital i for small L", "Bill Hall", "BiIl HaII"],
    ["small L for capital i", "Ian Poe", "lan Poe"],
    ["1 for small L", "Al Roe", "A1 Roe"],
    ["0 for o", "Pat Obrien", "Pat 0brien"],
    ["an accent", "Pat Roe", "Pat Ro\u1eb9"],
    ["a D that draws the same", "\u0110an Roe", "\u00d0an Roe"],
    ["that D the other way round", "\u00d0an Roe", "\u0110an Roe"],
    ["a plain D for one with a bar", "\u0110an Roe", "Dan Roe"],
    // Names that only someone who manages accounts can have given.
    ["a third D that draws the same", "\u0189an Roe", "\u0110an Roe"],
    ["a letter that draws as an apostrophe", "Pat O\u02bcRoe", "Pat O'Roe"],
    ["another letter like that", "Pat O\ua78cRoe", "Pat O'Roe"],
    ["blank hieroglyphs", "Pat\u{13442} Roe \u{13441}", "Pat Roe"],
    ["a Latin look-alike", "P\u0251t Roe", "Pat Roe"],
    ["an Armenian look-alike", "J\u0585e P\u0585e", "Joe Poe"],
    ["all Cyrillic", "\u0408\u043e\u0435 \u0420\u0430\u0441\u0435", "Joe Pace"],
    ["all Greek", "\u03a4\u039f\u039c \u0397\u039f\u03a1\u0395", "Tom Hope"],
    ["an older name in full-width letters", "\uff30at Roe", "Pat Roe"],
  ])("a colleague's name can't be taken with %s", async (_, theirs, typed) => {
    const t = setup();
    const other = await person(t, "owner");
    const { id, token } = await person(t, "employee");
    await store(t, other.id, { name: theirs });
    await store(t, id, { name: "Sam Doe" });
    await refusedBox(
      t.mutation(api.people.updateMyProfile, { token, name: typed }),
      "name",
      "That name is taken or too close to another one.",
    );
    expect((await row(t, id))?.name).toBe("Sam Doe");
  });

  test.each([
    [
      "what screens show for nobody, or a role",
      "That name is taken or too close to another one.",
      [
        ...["Someone", "s0me-one.", "S\u00f3meone", "Someone else", "Nobody"],
        ...["None", "No one", "Imported", "lmported", "No crew", "NOT SET"],
        ...["No supervisor", "Unassigned", "No role", "Admin", "Owner"],
        ...["Owners", "0wner", "H.R.", "Employee", "Manager", "Developer"],
      ],
    ],
    [
      "only suffixes, which a list shows as part of the name before them",
      "That name is taken or too close to another one.",
      ["Jr", "Jr.", "sr", "II", "III", "IV", "- Jr", "Jr III", "Sr.-ii 2"],
    ],
    [
      "in other letters or marks than the allowed ones",
      "If your name needs anything else, ask someone who manages accounts",
      [
        ...["Sam Doe, Jr.", "Sam Doe, Pat Roe", "Sam Doe & Pat Roe"],
        ...["Sam Doe/Pat Roe", "Sam Doe (Bo)", "Pat Roe (deactivated)"],
        ...[
          "\u039d\u03af\u03ba\u03bf\u03c2",
          "\u5c71\u7530",
          "\u0418\u0432\u0430\u043d",
        ],
        // Latin letters that draw like an I, a D, a j, a k or a mark, and a
        // loose accent.
        ...["\u0196an Poe", "\u0189an Poe", "\u0237oe", "\u0138im"],
        ...["Sam\u01c3", "O\u02bcDoe", "J\u0301im"],
      ],
    ],
  ])("your own name can't be %s", async (_, message, names) => {
    const t = setup();
    const owner = await person(t, "owner");
    const { id, token } = await person(t, "employee");
    await store(t, id, { name: "Sam Doe" });
    const before = [await row(t, id), await audits(t, id)];
    for (const name of names) {
      await refusedBox(
        t.mutation(api.people.updateMyProfile, { token, name }),
        "name",
        message,
      );
    }
    expect([await row(t, id), await audits(t, id)]).toStrictEqual(before);
    // Someone who manages accounts can still set any of them.
    for (const name of names) {
      await t.mutation(api.people.setName, {
        token: owner.token,
        userId: id,
        name,
      });
      expect((await row(t, id))?.name).toBe(name);
    }
  });

  test("a refused name says what is fine, and that is kept as typed", async () => {
    const t = setup();
    const other = await person(t, "owner");
    const { id, token } = await person(t, "employee");
    await store(t, other.id, { name: "Pat Roe" });
    const save = (name: string) =>
      t.mutation(api.people.updateMyProfile, { token, name });
    for (const name of ["123", "- .", "Sam_Doe", "Sam \u00d7 Doe"]) {
      await refusedBox(
        save(name),
        "name",
        "Use letters from A to Z, with or without accents. Numbers, spaces and . ' - are fine too. If your name needs anything else, ask someone who manages accounts to set it.",
      );
    }
    for (const name of [
      ...["Sam 2 O'Doe-Roe Jr.", "O\u2019Brien", "Sam Doe III", "J.R."],
      ...[
        "Fran\u00e7ois N\u00fa\u00f1ez",
        "\u0218tefan Roe",
        "S\u00f8ren \u0141uk",
      ],
      "Nguy\u1ec5n V\u0103n \u0110\u1ee9c",
      // One or more from each other range of allowed letters.
      ...["\u00c9lodie \u00dcnal", "\u01a0n \u01afng", "\u0174yn \u1e80yn"],
      ...["\u01cen \u01e7an \u01f9a \u0201n", "Gro\u1e9e", "O\u2018Doe"],
      // Close to a stand-in or a suffix, but not one.
      ...["Someone Smith", "Pat Owner", "Li", "Lil", "Ivy", "Jr Doe"],
    ]) {
      // Also with each accent typed as a mark of its own.
      for (const typed of [name, name.normalize("NFD")]) {
        await store(t, id, { name: "Sam Doe" });
        // More saves than an hour allows, so each starts at none.
        await t.run((ctx) =>
          rateLimiter.reset(ctx, "profileSavePerPerson", { key: id }),
        );
        await save(typed);
        expect((await row(t, id))?.name).toBe(name);
      }
    }
  });

  test("your own name can be respelled, and one you already share kept", async () => {
    const t = setup();
    const other = await person(t, "manager");
    const { id, token } = await person(t, "employee");
    const save = (name: string, phone?: string) =>
      t.mutation(api.people.updateMyProfile, { token, name, phone });
    await store(t, id, { name: "sam doe" });
    await save("Sam Doe");
    expect((await audits(t, id)).at(-1)).toMatchObject({
      action: "user.name",
      before: "sam doe",
      after: "Sam Doe",
    });
    await store(t, other.id, { name: "Sam Doe" });
    await save("Sam Doe", PHONE);
    // Extra spaces don't make it a new name.
    await save("Sam Doe ", PHONE);
    await save("Sam  Doe ", PHONE);
    expect(await row(t, id)).toMatchObject({ name: "Sam Doe", phone: PHONE });
  });

  test("an older name that fails today's rule doesn't block a new phone", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    for (const name of ["Sam_Doe #2", "Sam Doe, Jr. (Bo)"]) {
      // Sent back as it is, or left out.
      for (const sent of [{ name }, {}]) {
        await store(t, id, { name, phone: undefined });
        await t.mutation(api.people.updateMyProfile, {
          token,
          ...sent,
          phone: PHONE,
        });
        expect(await row(t, id)).toMatchObject({ name, phone: PHONE });
      }
    }
    const actions = (await audits(t, id)).map((a) => a.action);
    expect(actions).not.toContain("user.name");
    expect(actions.filter((a) => a === "user.phone")).toHaveLength(4);
  });

  test("an older name with space around it, sent back trimmed, is unchanged", async () => {
    const t = setup();
    const other = await person(t, "manager");
    const { id, token } = await person(t, "employee");
    await store(t, other.id, { name: "Pat Roe" });
    // The second would be refused if it were new.
    for (const [name, phone] of [
      [" Sam Doe ", PHONE],
      ["  Pat Roe, Sam_Doe ", "817-555-0199"],
    ] as const) {
      await store(t, id, { name });
      const names = async () =>
        (await audits(t, id)).filter((a) => a.action === "user.name");
      const before = await names();
      await t.mutation(api.people.updateMyProfile, {
        token,
        name: name.trim(),
        phone,
      });
      expect(await row(t, id)).toMatchObject({ name, phone });
      expect(await names()).toStrictEqual(before);
    }
    await t.run((ctx) => ctx.db.patch(id, { name: undefined }));
    await refusedBox(
      t.mutation(api.people.updateMyProfile, { token, name: " " }),
      "name",
      "Enter your name.",
    );
  });

  test("a worker who can't manage accounts still can't rename anyone with setName", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    await t.mutation(api.people.updateMyProfile, { token, name: "Sam Doe" });
    await refused(
      t.mutation(api.people.setName, { token, userId: id, name: "Pat Roe" }),
    );
    expect((await row(t, id))?.name).toBe("Sam Doe");
  });

  test("returns exactly the listed details, and only the name of the supervisor", async () => {
    const t = setup();
    const boss = await person(t, "manager");
    const worker = await person(t, "employee");
    const hiredAt = Date.UTC(2024, 2, 4);
    await store(t, worker.id, {
      name: "Sam Doe",
      phone: PHONE,
      title: "Welder",
      hiredAt,
      supervisorId: boss.id,
    });
    const read = () => t.query(api.people.myProfile, { token: worker.token });
    const details = {
      name: "Sam Doe",
      phone: PHONE,
      email: "employee@example.com",
      role: "employee",
      title: "Welder",
      supervisorName: "Unnamed manager",
      hiredAt,
    };
    expect(await read()).toStrictEqual(details);
    await store(t, boss.id, { name: "Pat Roe" });
    expect(await read()).toStrictEqual({
      ...details,
      supervisorName: "Pat Roe",
    });
    // The supervisor's account is gone.
    await t.run((ctx) => ctx.db.delete(boss.id));
    expect(await read()).toStrictEqual({ ...details, supervisorName: null });
  });

  test("gives null for each detail that is missing or empty", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    const empty = {
      name: null,
      phone: null,
      email: "employee@example.com",
      role: "employee",
      title: null,
      supervisorName: null,
      hiredAt: null,
    };
    expect(await t.query(api.people.myProfile, { token })).toStrictEqual(empty);
    await store(t, id, { phone: "", title: "" });
    expect(await t.query(api.people.myProfile, { token })).toStrictEqual(empty);
  });

  test("saving one field leaves the other, and everyone else, alone", async () => {
    const t = setup();
    const other = await person(t, "manager");
    const { id, token } = await person(t, "employee");
    const save = (fields: { name?: string; phone?: string }) =>
      t.mutation(api.people.updateMyProfile, { token, ...fields });
    await store(t, id, { workType: "contractor" });
    const [otherBefore, before] = [await row(t, other.id), await row(t, id)];

    await save({ name: "Sam Doe" });
    expect(await row(t, id)).toStrictEqual({ ...before, name: "Sam Doe" });
    await save({ phone: PHONE });
    const both = { ...before, name: "Sam Doe", phone: PHONE };
    expect(await row(t, id)).toStrictEqual(both);
    await save({ name: "Sam Roe" });
    expect(await row(t, id)).toStrictEqual({
      ...both,
      name: "Sam Roe",
      workType: "contractor",
    });
    expect(await row(t, other.id)).toStrictEqual(otherBefore);
  });

  test("the phone can be cleared", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    await store(t, id, { name: "Sam Doe", phone: PHONE });
    await t.mutation(api.people.updateMyProfile, { token, phone: "  " });
    const after = await row(t, id);
    expect(after).not.toHaveProperty("phone");
    expect(after?.name).toBe("Sam Doe");
    const last = (await audits(t, id)).at(-1);
    expect(last).toMatchObject({ action: "user.phone", before: PHONE });
    expect(last).not.toHaveProperty("after");
  });

  test("a leading 1 and an extension are kept as typed", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    for (const phone of ["+1 (817) 555-0142", "817.555.0142 ext. 12"]) {
      await t.mutation(api.people.updateMyProfile, { token, phone });
      expect((await row(t, id))?.phone).toBe(phone);
    }
  });

  test("a bad name or phone is refused by box, and nothing of the save is kept", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    await store(t, id, { name: "Sam Doe", phone: PHONE });
    const before = [await row(t, id), await audits(t, id)];
    const good = { name: "Pat Roe", phone: "817-555-0199" };
    for (const [bad, field, message] of [
      [{ name: "  " }, "name", "Enter your name"],
      [{ name: "x".repeat(101) }, "name", "under 101"],
      [{ name: "Pat\u202eRoe" }, "name", "The name has a hidden character"],
      [{ name: "P\u0430t Roe" }, "name", "Use letters from A to Z"],
      [{ name: "123" }, "name", "Use letters"],
      [{ phone: "555-0142" }, "phone", "10-digit"],
      [{ phone: "+44 20 7946 0958" }, "phone", "10-digit"],
      [
        { phone: "817-555-\u200b0142" },
        "phone",
        "The phone number has a hidden",
      ],
      [{ phone: `${PHONE} ext ${"1".repeat(90)}` }, "phone", "under 101"],
      [{ name: "123", phone: "555-0142" }, "name", "Use letters"],
    ] as const) {
      await refusedBox(
        t.mutation(api.people.updateMyProfile, { token, ...good, ...bad }),
        field,
        message,
      );
    }
    expect([await row(t, id), await audits(t, id)]).toStrictEqual(before);
  });

  test("an older phone that fails today's rule doesn't block a new name", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    await store(t, id, { phone: " 555-0142 " });
    await t.mutation(api.people.updateMyProfile, {
      token,
      name: "Sam Doe",
      phone: "555-0142",
    });
    expect(await row(t, id)).toMatchObject({
      name: "Sam Doe",
      phone: " 555-0142 ",
    });
    expect((await audits(t, id)).at(-1)?.action).toBe("user.name");
  });

  test("a save that changes nothing writes nothing", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    await store(t, id, { name: "Sam Doe", phone: "" });
    const save = (fields: { name?: string; phone?: string }) =>
      t.mutation(api.people.updateMyProfile, { token, ...fields });
    const cleared = [await row(t, id), await audits(t, id)];
    await save({});
    await save({ name: " Sam Doe", phone: " " });
    expect([await row(t, id), await audits(t, id)]).toStrictEqual(cleared);
    await store(t, id, { phone: PHONE });
    const filled = [await row(t, id), await audits(t, id)];
    await save({ name: "Sam Doe", phone: `${PHONE} ` });
    expect([await row(t, id), await audits(t, id)]).toStrictEqual(filled);
  });

  describe("at most 20 changes an hour", () => {
    // The clock stands still, so a slow run can't reach the next hour.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    type Fields = { name?: string; phone?: string };
    const save = (t: T, token: string, fields: Fields) =>
      t.mutation(api.people.updateMyProfile, { token, ...fields });
    const phoneNo = (i: number) => `817-555-01${String(i).padStart(2, "0")}`;
    /** Makes `count` saves that each change something. */
    const change = async (t: T, token: string, count: number) => {
      for (let i = 0; i < count; i++) {
        await save(t, token, { phone: phoneNo(i) });
      }
    };
    /** The refusal is plain text, so the page can't tie it to a box. */
    const refusedForNow = async (t: T, token: string, fields: Fields) => {
      const err = await save(t, token, fields).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConvexError);
      expect((err as ConvexError<string>).data).toBe(
        "You've changed your profile many times. Try again in an hour.",
      );
    };

    test("the 20th is saved; the 21st saves and records nothing, until an hour later", async () => {
      const t = setup();
      const { id, token } = await person(t, "employee");
      await change(t, token, 19);
      // Changing both at once is one save.
      await save(t, token, { name: "Sam Doe", phone: PHONE });
      expect(await row(t, id)).toMatchObject({ name: "Sam Doe", phone: PHONE });

      const full = [await row(t, id), await audits(t, id)];
      const name = "Sam Roe";
      const phone = "817-555-0199";
      // A new sign-in is still the same person.
      for (const used of [token, await login(t, "employee@example.com")]) {
        await refusedForNow(t, used, { name });
        await refusedForNow(t, used, { phone });
        await refusedForNow(t, used, { name, phone });
      }
      expect([await row(t, id), await audits(t, id)]).toStrictEqual(full);

      vi.setSystemTime(Date.now() + 60 * 60 * 1000);
      await save(t, token, { name, phone });
      expect(await row(t, id)).toMatchObject({ name, phone });
      await change(t, token, 19);
      await refusedForNow(t, token, { name: "Sam Doe" });
    });

    test("one person at the limit doesn't stop another", async () => {
      const t = setup();
      const busy = await person(t, "manager");
      const { id, token } = await person(t, "employee");
      await change(t, busy.token, 20);
      await refusedForNow(t, busy.token, { phone: PHONE });
      await change(t, token, 20);
      expect((await row(t, id))?.phone).toBe(phoneNo(19));
    });

    test("saves that change nothing, or are refused for a box, don't count", async () => {
      const t = setup();
      const { id, token } = await person(t, "employee");
      const same = { name: "Sam Doe", phone: PHONE };
      await store(t, id, same);
      for (let i = 0; i < 21; i++) {
        await save(t, token, same);
        await refusedBox(save(t, token, { name: "123" }), "name", "letters");
      }
      await change(t, token, 20);
      await refusedForNow(t, token, same);
      // At the limit, a save that changes nothing still goes through.
      await save(t, token, { phone: phoneNo(19) });
    });
  });

  test("any field but the name and phone is refused", async () => {
    const t = setup();
    const other = await person(t, "owner");
    const { id, token } = await person(t, "employee");
    const before = [await row(t, id), await row(t, other.id)];
    for (const extra of [
      { userId: other.id },
      { email: "new@example.com" },
      { role: "owner" },
      { title: "Foreman" },
      { status: "active" },
      { supervisorId: other.id },
      { hiredAt: 0 },
    ]) {
      const args = { token, name: "Sam Doe", ...extra };
      await expect(
        t.mutation(api.people.updateMyProfile, args),
      ).rejects.toThrow(/Unexpected field/);
    }
    expect([await row(t, id), await row(t, other.id)]).toStrictEqual(before);
  });

  test("signed-out, expired and deactivated callers read null and can't save", async () => {
    const t = setup();
    const { id, token } = await person(t, "employee");
    const before = await row(t, id);
    const shut = async (used: string) => {
      expect(await t.query(api.people.myProfile, { token: used })).toBeNull();
      await refused(
        t.mutation(api.people.updateMyProfile, { token: used, name: "Sam" }),
        "Not signed in",
      );
    };
    await shut("");
    await shut("not-a-session");

    // Deactivated with the session row still there: the status alone stops it.
    await store(t, id, { status: "deactivated" });
    await shut(token);
    await store(t, id, { status: "active" });
    expect(await t.query(api.people.myProfile, { token })).not.toBeNull();

    await t.run(async (ctx) => {
      for (const session of await ctx.db.query("adminSessions").collect()) {
        await ctx.db.patch(session._id, { expiresAt: Date.now() - 1000 });
      }
    });
    await shut(token);
    expect(await row(t, id)).toStrictEqual(before);

    const again = await login(t, "employee@example.com");
    await t.mutation(api.auth.logout, { token: again });
    await shut(again);
  });
});

describe("deactivate and role changes", () => {
  test("deactivating revokes sessions, blocks sign-in and burns open links", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const employee = await person(t, "employee");
    await login(t, "employee@example.com");
    await t.mutation(api.people.setActive, {
      token: hr.token,
      userId: employee.id,
      active: false,
    });
    expect(await t.query(api.people.me, { token: employee.token })).toBeNull();
    // The status alone makes `me` null, so look at the rows too: both of the
    // employee's are gone and HR's is still there.
    const sessions = await t.run(async (ctx) =>
      ctx.db.query("adminSessions").collect(),
    );
    expect(sessions.map((s) => s.userId)).toEqual([hr.id]);
    const res = await t.mutation(api.auth.login, {
      email: "employee@example.com",
      password: PASSWORD,
    });
    expect(res.ok).toBe(false);
    await refused(
      t.action(api.people.sendLink, { token: hr.token, userId: employee.id }),
      "Reactivate",
    );
    expect((await audits(t, employee.id)).at(-1)).toMatchObject({
      action: "user.status",
      before: "active",
      after: { status: "deactivated", role: "employee", actorRole: "hr" },
    });
  });

  test("a role change signs the person out and is audited", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const employee = await person(t, "employee");
    await t.mutation(api.people.setRole, {
      token: hr.token,
      userId: employee.id,
      role: "manager",
    });
    expect(await t.query(api.people.me, { token: employee.token })).toBeNull();
    const token = await login(t, "employee@example.com");
    expect((await t.query(api.people.me, { token }))?.role).toBe("manager");
    expect((await audits(t, employee.id)).at(-1)).toMatchObject({
      action: "user.role",
      before: "employee",
      after: "manager",
    });
  });

  test("HR cannot change the owner's role, only turn the account off", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const owner = await person(t, "owner");
    await refused(
      t.mutation(api.people.setRole, {
        token: hr.token,
        userId: owner.id,
        role: "employee",
      }),
      "below you",
    );
    await t.mutation(api.people.setActive, {
      token: hr.token,
      userId: owner.id,
      active: false,
      password: PASSWORD,
    });
    expect(await t.run((ctx) => ctx.db.get(owner.id))).toMatchObject({
      role: "owner",
      status: "deactivated",
    });
  });

  test("nobody changes their own role", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    await refused(
      t.mutation(api.people.setRole, {
        token: owner.token,
        userId: owner.id,
        role: "developer",
      }),
      "your own",
    );
  });
});

describe("roles someone denied a permission may assign", () => {
  const HR = "You cannot assign the HR role.";
  type Denied = { t: T; token: string; ownerToken: string; denial: Denial };
  type Denial = Id<"permissionOverrides">;

  /** HR, denied this one permission by the owner. */
  async function deniedHr(permission: Permission): Promise<Denied> {
    const t = setup();
    const owner = await person(t, "owner");
    const hr = await person(t, "hr");
    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: hr.id,
      permission,
      effect: "deny",
      reason: "Example",
      expiresAt: Date.now() + 60 * 60 * 1000,
    });
    const people = await t.query(api.people.list, { token: owner.token });
    const denial = people.find((p) => p.id === hr.id)!.overrides[0]!.id;
    return { t, token: hr.token, ownerToken: owner.token, denial };
  }
  const invite = ({ t, token }: Denied, role: Role, email: string) =>
    t.action(api.people.invite, {
      token,
      email,
      name: "New Hire",
      role,
      workType: "employee",
    });
  const setRole = (
    { t, token }: Denied,
    userId: Id<"adminUsers">,
    role: Role,
  ) => t.mutation(api.people.setRole, { token, userId, role });
  const roleOf = ({ t }: Denied, id: Id<"adminUsers">) =>
    t.run(async (ctx) => (await ctx.db.get(id))?.role);

  afterEach(() => vi.useRealTimers());

  test.each(["signedpapers.read", "wages.read"] as const)(
    "HR denied %s can't invite or promote to HR, only below it",
    async (permission) => {
      const hr = await deniedHr(permission);
      const employee = await person(hr.t, "employee");
      await refused(invite(hr, "hr", "new@example.com"), HR);
      await refused(setRole(hr, employee.id, "hr"), HR);
      expect(await roleOf(hr, employee.id)).toBe("employee");
      expect(sdkSendMock).not.toHaveBeenCalled();

      await invite(hr, "employee", "new@example.com");
      await setRole(hr, employee.id, "manager");
      await setRole(hr, employee.id, "employee");
      expect(await roleOf(hr, employee.id)).toBe("employee");
    },
  );

  test.each(["removed", "over"] as const)(
    "once the denial is %s, HR can be assigned again",
    async (how) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const hr = await deniedHr("signedpapers.read");
      const employee = await person(hr.t, "employee");
      await refused(setRole(hr, employee.id, "hr"), HR);
      if (how === "over") vi.setSystemTime(Date.now() + 60 * 60 * 1000);
      else {
        await hr.t.mutation(api.people.removeOverride, {
          token: hr.ownerToken,
          overrideId: hr.denial,
        });
      }
      await invite(hr, "hr", "new@example.com");
      await setRole(hr, employee.id, "hr");
      expect(await roleOf(hr, employee.id)).toBe("hr");
    },
  );
});

describe("the account whose id is in ADMIN_OWNER_ID", () => {
  const ROLE = "This account's role can't be changed here.";
  const DENY = "This account's permissions can't be taken away here.";

  const deny = (
    t: T,
    token: string,
    userId: Id<"adminUsers">,
    permission: Permission = "financials.read",
    expiresAt?: number,
  ) =>
    t.mutation(api.people.setOverride, {
      token,
      userId,
      permission,
      effect: "deny",
      reason: "Example",
      expiresAt,
    });
  const deactivate = (t: T, token: string, userId: Id<"adminUsers">) =>
    t.mutation(api.people.setActive, { token, userId, active: false });
  const setRole = (
    t: T,
    token: string,
    userId: Id<"adminUsers">,
    role: Role = "employee",
  ) => t.mutation(api.people.setRole, { token, userId, role });

  /** Two owners, a developer and HR, all signed in. The setting names `owner`. */
  async function staff() {
    const t = setup();
    const owner = await person(t, "owner");
    const other = await person(t, "owner", "other-owner@example.com");
    const developer = await person(t, "developer");
    const hr = await person(t, "hr");
    vi.stubEnv("ADMIN_OWNER_ID", owner.id);
    return { t, owner, other, developer, hr };
  }

  const everything = (t: T) =>
    t.run(async (ctx) => {
      const names = Object.keys(schema.tables) as TableNames[];
      const rows = names.map((name) => ctx.db.query(name).collect());
      return (await Promise.all(rows)).flat();
    });
  /** Refused with exactly these words, and nothing in the database changed. */
  const refusedWith = async (
    t: T,
    call: () => Promise<unknown>,
    message: string,
  ) => {
    const before = await everything(t);
    const err = await call().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConvexError);
    expect((err as ConvexError<string>).data).toBe(message);
    expect(await everything(t)).toEqual(before);
  };

  /** The three calls on an account they do work on, as a developer. */
  const takesAllAway = async (t: T, token: string, id: Id<"adminUsers">) => {
    await deny(t, token, id);
    expect(
      await t.run((ctx) => ctx.db.query("permissionOverrides").collect()),
    ).toMatchObject([{ userId: id, effect: "deny" }]);
    await setRole(t, token, id);
    await deactivate(t, token, id);
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({
      role: "employee",
      status: "deactivated",
    });
  };

  test("a developer can't change its role or deny it anything, and nothing is written, but can turn it off", async () => {
    const { t, owner, developer } = await staff();
    // An open link and an override, so there is something to lose.
    await t.run((ctx) =>
      ctx.db.insert("setupTokens", {
        userId: owner.id,
        tokenHash: "0".repeat(64),
        expiresAt: Date.now() + 60 * 60 * 1000,
        purpose: "reset",
        createdAt: Date.now(),
      }),
    );
    await t.mutation(api.people.setOverride, {
      token: developer.token,
      userId: owner.id,
      permission: "financials.read",
      effect: "grant",
      reason: "Example",
    });

    for (const role of ROLES) {
      await refusedWith(
        t,
        () => setRole(t, developer.token, owner.id, role),
        ROLE,
      );
    }
    for (const permission of PERMISSIONS) {
      await refusedWith(
        t,
        () => deny(t, developer.token, owner.id, permission),
        // Nobody can deny what they don't hold, whoever it is about.
        permission === "taxforms.read"
          ? "You do not have “See tax forms” yourself, so you cannot deny it."
          : DENY,
      );
    }
    const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
    await refusedWith(
      t,
      () => deny(t, developer.token, owner.id, "financials.read", tomorrow),
      DENY,
    );
    expect(await t.query(api.invoices.list, { token: owner.token })).toEqual(
      [],
    );
    await deactivate(t, developer.token, owner.id);
    expect(await t.run((ctx) => ctx.db.get(owner.id))).toMatchObject({
      role: "owner",
      status: "deactivated",
    });
  });

  test("another owner's account can still be changed", async () => {
    const { t, owner, other, developer } = await staff();
    await refusedWith(t, () => setRole(t, developer.token, owner.id), ROLE);
    await takesAllAway(t, developer.token, other.id);
  });

  test.each<[string, (id: string, other: string) => string | undefined]>([
    ["missing", () => undefined],
    ["empty", () => ""],
    ["its id with a space after it", (id) => `${id} `],
    ["its id with a space before it", (id) => ` ${id}`],
    ["another account's id", (_, other) => other],
  ])("it can be changed while the setting is %s", async (_, value) => {
    const { t, owner, other, developer } = await staff();
    await refusedWith(t, () => setRole(t, developer.token, owner.id), ROLE);
    vi.stubEnv("ADMIN_OWNER_ID", value(owner.id, other.id));
    await takesAllAway(t, developer.token, owner.id);
  });

  test("only the id counts, not the role or status it has now", async () => {
    const { t, developer, hr } = await staff();
    const worker = await person(t, "employee");
    vi.stubEnv("ADMIN_OWNER_ID", worker.id);
    const all = async (token: string) => {
      await refusedWith(t, () => setRole(t, token, worker.id, "manager"), ROLE);
      await refusedWith(t, () => deny(t, token, worker.id, "time.own"), DENY);
    };
    await all(developer.token);
    await all(hr.token);
    await t.run((ctx) => ctx.db.patch(worker.id, { status: "deactivated" }));
    await all(developer.token);
  });

  test("whoever was refused before still reads the same words", async () => {
    const { t, owner, other, developer, hr } = await staff();
    await refusedWith(t, () => setRole(t, developer.token, owner.id), ROLE);
    for (const { token } of [hr, other]) {
      const words = async (
        call: (id: Id<"adminUsers">) => Promise<unknown>,
      ) => {
        vi.stubEnv("ADMIN_OWNER_ID", undefined);
        const before = await call(owner.id).catch((e: unknown) => e);
        expect(before).toBeInstanceOf(ConvexError);
        const { data } = before as ConvexError<string>;
        expect([ROLE, DENY]).not.toContain(data);
        vi.stubEnv("ADMIN_OWNER_ID", owner.id);
        await refusedWith(t, () => call(owner.id), data);
      };
      await words((id) => setRole(t, token, id));
      await words((id) => deny(t, token, id));
    }
    // A deny a developer couldn't have saved is refused for that first.
    await refusedWith(
      t,
      () => deny(t, developer.token, owner.id, "financials.read", 1),
      "The expiry date needs a year from 2000 to 2100.",
    );
    // Also a role the caller may not give, to an account below them.
    const worker = await person(t, "employee");
    vi.stubEnv("ADMIN_OWNER_ID", worker.id);
    await refusedWith(
      t,
      () => setRole(t, hr.token, worker.id, "owner"),
      "You cannot assign the Owner role.",
    );
  });

  test("HR still can't replace an override set by someone above them", async () => {
    const { t, developer, hr } = await staff();
    const worker = await person(t, "employee");
    await deny(t, developer.token, worker.id, "time.own");
    vi.stubEnv("ADMIN_OWNER_ID", worker.id);
    await refusedWith(
      t,
      () => deny(t, developer.token, worker.id, "time.own"),
      DENY,
    );
    await refusedWith(
      t,
      () => deny(t, hr.token, worker.id, "time.own"),
      "Someone above you set that override, so only they can change it.",
    );
  });

  test("everything else about it still works", async () => {
    const { t, owner, other, developer } = await staff();
    const { token } = developer;
    const userId = owner.id;
    // Saved before the setting was.
    vi.stubEnv("ADMIN_OWNER_ID", undefined);
    await deny(t, token, userId, "financials.read");
    await deny(t, token, userId, "quotes.inbox");
    vi.stubEnv("ADMIN_OWNER_ID", owner.id);

    await deactivate(t, token, userId);
    await t.action(api.accounts.turnOn, { token, userId });
    await t.mutation(api.people.setName, { token, userId, name: "Sam Doe" });
    await t.mutation(api.people.setWorkType, {
      token,
      userId,
      workType: "employee",
    });
    await t.mutation(api.people.setSupervisor, {
      token,
      userId,
      supervisorId: other.id,
    });
    expect(await t.run((ctx) => ctx.db.get(userId))).toMatchObject({
      role: "owner",
      status: "active",
      name: "Sam Doe",
      workType: "employee",
      supervisorId: other.id,
    });

    const overrides = () =>
      t.run((ctx) => ctx.db.query("permissionOverrides").collect());
    await t.mutation(api.people.setOverride, {
      token,
      userId,
      permission: "financials.read",
      effect: "grant",
      reason: "Example",
    });
    expect((await overrides()).map((o) => [o.permission, o.effect])).toEqual([
      ["quotes.inbox", "deny"],
      ["financials.read", "grant"],
    ]);
    for (const { _id } of await overrides()) {
      await t.mutation(api.people.removeOverride, { token, overrideId: _id });
    }
    expect(await overrides()).toEqual([]);

    vi.setSystemTime(Date.now() + 16 * 60 * 1000);
    await t.action(api.people.sendLink, { token, userId });
    expect(lastLinkToken()).toMatch(/^[0-9a-f]{64}$/);
  });

  describe("and the second account, in ADMIN_SIGNING_DEVELOPER_ID", () => {
    /** The setting names `second`, a developer. */
    async function withSecond() {
      const those = await staff();
      const second = await person(those.t, "developer", "second@example.com");
      vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", second.id);
      return { ...those, second };
    }

    test("nobody can change its role or deny it anything", async () => {
      const { t, owner, other, developer, second } = await withSecond();
      const { token } = developer;
      for (const role of ROLES) {
        await refusedWith(t, () => setRole(t, token, second.id, role), ROLE);
      }
      for (const permission of PERMISSIONS) {
        await refusedWith(
          t,
          () => deny(t, token, second.id, permission),
          permission === "taxforms.read"
            ? "You do not have “See tax forms” yourself, so you cannot deny it."
            : DENY,
        );
      }
      // An owner is below it, also the one in the other setting.
      const above = "You can only change people below you.";
      for (const { token } of [owner, other]) {
        await refusedWith(t, () => setRole(t, token, second.id), above);
        await refusedWith(t, () => deny(t, token, second.id), above);
      }
      await t.run((ctx) => ctx.db.patch(owner.id, { role: "developer" }));
      await refusedWith(t, () => setRole(t, owner.token, second.id), ROLE);
      await refusedWith(t, () => deny(t, owner.token, second.id), DENY);
    });

    test("it can be turned off and on and sent a reset, and keeps its role", async () => {
      const { t, developer, second } = await withSecond();
      const { token } = developer;
      const userId = second.id;
      // Another developer, so the caller's own password is asked for.
      const own = { token, userId, password: PASSWORD };
      const now = () => t.run((ctx) => ctx.db.get(userId));
      await t.mutation(api.people.setActive, { ...own, active: false });
      expect(await now()).toMatchObject({ status: "deactivated" });
      await refusedWith(t, () => setRole(t, token, userId), ROLE);
      await refusedWith(t, () => deny(t, token, userId), DENY);
      await t.action(api.accounts.turnOn, own);
      expect(await now()).toMatchObject({ status: "active" });
      const first = lastLinkToken();
      vi.setSystemTime(Date.now() + 16 * 60 * 1000);
      await t.action(api.people.sendLink, own);
      expect(lastLinkToken()).not.toBe(first);
      expect(await now()).toMatchObject({ role: "developer" });
    });

    test.each<[string, (id: string, other: string) => string | undefined]>([
      ["missing", () => undefined],
      ["empty", () => ""],
      ["its id with a space after it", (id) => `${id} `],
      ["another account's id", (_, other) => other],
    ])("it can be changed while the setting is %s", async (_, value) => {
      const { t, other, developer, second } = await withSecond();
      const { token } = developer;
      await refusedWith(t, () => setRole(t, token, second.id), ROLE);
      vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", value(second.id, other.id));
      await takesAllAway(t, token, second.id);
    });

    test("an id of an account with another role keeps nothing as it is", async () => {
      const { t, developer, second } = await withSecond();
      const { token } = developer;
      await refusedWith(t, () => setRole(t, token, second.id), ROLE);
      for (const role of [...ROLES, undefined]) {
        if (role === "developer") continue;
        await t.run((ctx) => ctx.db.patch(second.id, { role }));
        await deny(t, token, second.id);
        await setRole(t, token, second.id, "manager");
        expect(await t.run((ctx) => ctx.db.get(second.id))).toMatchObject({
          role: "manager",
        });
      }
    });

    test("the owner account keeps its role and permissions with its id in both settings", async () => {
      const { t, owner, developer, second } = await withSecond();
      const { token } = developer;
      await refusedWith(t, () => setRole(t, token, second.id), ROLE);
      vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", owner.id);
      await refusedWith(t, () => setRole(t, token, owner.id), ROLE);
      await refusedWith(t, () => deny(t, token, owner.id), DENY);
      await deactivate(t, token, owner.id);
      expect(await t.run((ctx) => ctx.db.get(owner.id))).toMatchObject({
        role: "owner",
        status: "deactivated",
      });
      await takesAllAway(t, token, second.id);
    });

    test("a deny from before the setting still counts", async () => {
      const { t, developer, second } = await withSecond();
      const invoices = () =>
        t.query(api.invoices.list, { token: second.token });
      expect(await invoices()).toEqual([]);
      await refusedWith(t, () => deny(t, developer.token, second.id), DENY);
      vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", undefined);
      await deny(t, developer.token, second.id);
      vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", second.id);
      await expect(invoices()).rejects.toThrow("You do not have access");
    });
  });
});

describe("supervisors and team scope", () => {
  test("HR cannot put the owner, or themselves, under someone", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const owner = await person(t, "owner");
    const manager = await person(t, "manager");
    await refused(
      t.mutation(api.people.setSupervisor, {
        token: hr.token,
        userId: owner.id,
        supervisorId: manager.id,
      }),
      "below you",
    );
    await refused(
      t.mutation(api.people.setSupervisor, {
        token: hr.token,
        userId: hr.id,
        supervisorId: manager.id,
      }),
      "your own",
    );
  });

  test("a supervisor loop is refused", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const manager = await person(t, "manager");
    const employee = await person(t, "employee");
    await t.mutation(api.people.setSupervisor, {
      token: hr.token,
      userId: employee.id,
      supervisorId: manager.id,
    });
    await refused(
      t.mutation(api.people.setSupervisor, {
        token: hr.token,
        userId: manager.id,
        supervisorId: employee.id,
      }),
      "own supervisor",
    );
  });

  test("a team permission reaches indirect reports and nobody else", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const manager = await person(t, "manager");
    const lead = await person(t, "employee", "lead@example.com");
    const welder = await person(t, "employee", "welder@example.com");
    const outsider = await person(t, "employee", "other@example.com");
    for (const [userId, supervisorId] of [
      [lead.id, manager.id],
      [welder.id, lead.id],
    ] as const) {
      await t.mutation(api.people.setSupervisor, {
        token: hr.token,
        userId,
        supervisorId,
      });
    }
    const check = (id: Id<"adminUsers">) =>
      t.run(async (ctx) =>
        requireAccess(ctx, manager.token, "time.read.team", {
          kind: "user",
          id,
        }).then(() => "allowed"),
      );
    expect(await check(lead.id)).toBe("allowed");
    expect(await check(welder.id)).toBe("allowed");
    await refused(check(outsider.id));
  });
});

describe("accounts without a role", () => {
  async function stripRole(t: T, id: Id<"adminUsers">) {
    await t.run(async (ctx) => ctx.db.patch(id, { role: undefined }));
  }

  test("an account with no role gets no admin access", async () => {
    const t = setup();
    const legacy = await person(t, "owner", "legacy@example.com");
    await stripRole(t, legacy.id);
    await refused(t.query(api.people.list, { token: legacy.token }), "no role");
    await refused(
      t.query(api.invoices.list, { token: legacy.token }),
      "no role",
    );
    expect(await t.query(api.people.me, { token: legacy.token })).toBeNull();
  });

  test("an account with no role cannot sign in", async () => {
    const t = setup();
    const legacy = await person(t, "owner", "legacy@example.com");
    await stripRole(t, legacy.id);
    const res = await t.mutation(api.auth.login, {
      email: "legacy@example.com",
      password: PASSWORD,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("no role");
  });

  test("someone with roles.assign can give a role-less account a role", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const legacy = await person(t, "employee", "legacy@example.com");
    await stripRole(t, legacy.id);
    await t.mutation(api.people.setRole, {
      token: owner.token,
      userId: legacy.id,
      role: "manager",
    });
    const row = await t.run(async (ctx) => ctx.db.get(legacy.id));
    expect(row?.role).toBe("manager");
  });
});

describe("assignMissingRoles", () => {
  async function legacy(t: T, email: string) {
    return await t.run(async (ctx) =>
      ctx.db.insert("adminUsers", { email, passwordSetAt: 1, createdAt: 1 }),
    );
  }

  test("the business owner becomes owner and the configured developer becomes developer", async () => {
    const t = setup();
    vi.stubEnv("ADMIN_DEVELOPER_EMAIL", "Dev@Example.com");
    const owner = await legacy(t, EMAIL);
    const dev = await legacy(t, "dev@example.com");
    const stranger = await legacy(t, "stranger@example.com");

    expect(await t.mutation(internal.people.assignMissingRoles, {})).toEqual({
      owner: 1,
      developer: 1,
      statusFilled: 3,
      leftWithoutRole: 1,
    });
    const rows = await t.run(async (ctx) =>
      Promise.all([owner, dev, stranger].map((id) => ctx.db.get(id))),
    );
    expect(rows[0]).toMatchObject({ role: "owner", status: "active" });
    expect(rows[1]).toMatchObject({ role: "developer", status: "active" });
    expect(rows[2]?.role).toBeUndefined();

    const log = await t.run(async (ctx) =>
      ctx.db
        .query("auditLog")
        .withIndex("by_target", (q) => q.eq("targetId", owner))
        .collect(),
    );
    expect(log.map((r) => r.action)).toContain("user.migrate");
  });

  test("running it again changes nothing", async () => {
    const t = setup();
    vi.stubEnv("ADMIN_DEVELOPER_EMAIL", "dev@example.com");
    await legacy(t, EMAIL);
    await legacy(t, "dev@example.com");
    const stranger = await legacy(t, "stranger@example.com");
    await t.mutation(internal.people.assignMissingRoles, {});
    const logged = (await audits(t, stranger)).length;
    expect(await t.mutation(internal.people.assignMissingRoles, {})).toEqual({
      owner: 0,
      developer: 0,
      statusFilled: 0,
      leftWithoutRole: 1,
    });
    expect(await audits(t, stranger)).toHaveLength(logged);
  });

  test("it never changes a role that is already set", async () => {
    const t = setup();
    vi.stubEnv("ADMIN_DEVELOPER_EMAIL", "hr@example.com");
    await person(t, "owner");
    const hr = await person(t, "hr");
    await t.mutation(internal.people.assignMissingRoles, {});
    const row = await t.run(async (ctx) => ctx.db.get(hr.id));
    expect(row?.role).toBe("hr");
  });

  test("it fails, and writes nothing, when no account would be an owner", async () => {
    const t = setup();
    vi.stubEnv("ADMIN_DEVELOPER_EMAIL", "dev@example.com");
    const dev = await legacy(t, "dev@example.com");
    await refused(
      t.mutation(internal.people.assignMissingRoles, {}),
      "No admin account is an owner",
    );
    const row = await t.run(async (ctx) => ctx.db.get(dev));
    expect(row?.role).toBeUndefined();
  });

  test("without ADMIN_DEVELOPER_EMAIL nobody becomes a developer", async () => {
    const t = setup();
    vi.stubEnv("ADMIN_DEVELOPER_EMAIL", "");
    await legacy(t, EMAIL);
    const dev = await legacy(t, "dev@example.com");
    const result = await t.mutation(internal.people.assignMissingRoles, {});
    expect(result).toMatchObject({ developer: 0, leftWithoutRole: 1 });
    const row = await t.run(async (ctx) => ctx.db.get(dev));
    expect(row?.role).toBeUndefined();
  });
});

describe("override dates are held to the shared rules", () => {
  test("an expiry that is not a date, or is centuries away, is refused", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const manager = await person(t, "manager");
    const set = (expiresAt: number) =>
      t.mutation(api.people.setOverride, {
        token: owner.token,
        userId: manager.id,
        permission: "financials.read",
        effect: "grant",
        reason: "Runs the Ferris contract",
        expiresAt,
      });
    await refused(set(1e300), "The expiry date is not a date.");
    await refused(
      set(Date.UTC(2500, 0, 1, 18)),
      "The expiry date needs a year from 2000 to 2100.",
    );
    await refused(set(Date.now() - 1000), "Pick an expiry in the future.");
    await set(Date.now() + 24 * 60 * 60 * 1000);
  });
});
