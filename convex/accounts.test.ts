import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { Permission, Role } from "./lib/permissions";
import { setup, type T } from "./testing.setup";

/** Turning accounts off and on, and who may do that or send a reset. */

// Both email layers are mocked. The SDK mock records what would have gone out,
// so a test follows the link as its reader would.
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

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const PASSWORD = "a-long-enough-password";
const NEW = "another-long-password";
const SELF = "You cannot change your own account here.";
const NO_ACCESS = "You do not have access to that.";
const GONE = "That link is invalid or has expired.";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  sdkSendMock.mockReset();
  sdkSendMock.mockResolvedValue({ data: { id: "sent" }, error: null });
  vi.stubEnv("RESEND_API_KEY", "test-key-not-real");
  vi.stubEnv("RESEND_TEST_MODE", "false");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** convex-test moves the clock on a little for each write. */
const about = (time: number) => expect.closeTo(time, -2);
const later = (ms = MINUTE) => vi.setSystemTime(Date.now() + ms);
/** The secret in the newest email. */
const lastSecret = (): string => {
  const { text = "" } = sdkSendMock.mock.lastCall?.[0] ?? {};
  const secret = text.match(/token=([0-9a-f]{64})\b/)?.[1];
  if (!secret) throw new Error("no link in the last email");
  return secret;
};

type Who = { id: Id<"adminUsers">; token: string; email: string };

const signIn = (t: T, email: string, password = PASSWORD) =>
  t.mutation(api.auth.login, { email, password });

/** A signed-in account. The email tells two of one role apart. */
async function person(t: T, role: Role, name: string = role): Promise<Who> {
  const email = `${name}@example.com`;
  const id = await t.mutation(internal.auth.createAdminUser, {
    email,
    role,
    name,
  });
  const token = await t.mutation(internal.auth.issueSetupToken, { userId: id });
  await t.mutation(api.auth.setPassword, { token, password: PASSWORD });
  return { id, email, token: (await signIn(t, email)).token ?? "" };
}

/** An account whose invite is still open. */
async function invited(t: T, role: Role): Promise<Who> {
  const email = "invited@example.com";
  const id = await t.mutation(internal.auth.createAdminUser, {
    email,
    role,
    name: "Invited",
  });
  return { id, email, token: "" };
}

/** Gives, or takes away, single permissions. */
const override = (
  t: T,
  who: Who,
  effect: "grant" | "deny",
  permissions: Permission[],
) =>
  t.run(async (ctx) => {
    for (const permission of permissions) {
      await ctx.db.insert("permissionOverrides", {
        userId: who.id,
        permission,
        effect,
        reason: "Example",
        grantedBy: who.id,
        createdAt: Date.now(),
      });
    }
  });

const calls = {
  reset: (t: T, by: Who, to: Who, password?: string) =>
    t.action(api.people.sendLink, { token: by.token, userId: to.id, password }),
  off: (t: T, by: Who, to: Who, password?: string) =>
    t.mutation(api.people.setActive, {
      token: by.token,
      userId: to.id,
      active: false,
      password,
    }),
  on: (t: T, by: Who, to: Who, password?: string) =>
    t.action(api.accounts.turnOn, {
      token: by.token,
      userId: to.id,
      password,
    }),
};
const names = ["reset", "off", "on"] as const;

const switchOff = (t: T, who: Who) =>
  t.run((ctx) => ctx.db.patch(who.id, { status: "deactivated" }));
const account = (t: T, who: Who) => t.run((ctx) => ctx.db.get(who.id));
const statusOf = async (t: T, who: Who) => (await account(t, who))?.status;
const rowsAbout = async (t: T, who: Who, action: string) =>
  (await t.run((ctx) => ctx.db.query("auditLog").collect())).filter(
    (row) => row.targetId === who.id && row.action === action,
  );
const linksTo = (t: T, who: Who) =>
  t.run((ctx) =>
    ctx.db
      .query("setupTokens")
      .withIndex("by_user", (q) => q.eq("userId", who.id))
      .collect(),
  );
const openLinks = async (t: T, who: Who) =>
  (await linksTo(t, who)).filter((row) => row.usedAt === undefined).length;
const usePassword = (t: T, token: string, password = NEW) =>
  t.mutation(api.auth.setPassword, { token, password });

describe("who may", () => {
  const actors = {
    HR: (t: T) => person(t, "hr", "actor"),
    "an employee with both permissions": async (t: T) => {
      const actor = await person(t, "employee", "actor");
      await override(t, actor, "grant", ["users.invite", "users.manage"]);
      return actor;
    },
  };
  const targets = [
    { role: "employee", named: false },
    { role: "hr", named: false },
    { role: "owner", named: false },
    { role: "developer", named: false },
    { role: "owner", named: true },
    // An older account can have no role.
    { role: undefined, named: false },
  ] as const;

  describe.each(Object.entries(actors))("%s", (_name, actorIn) => {
    test.each(targets)(
      "reset, off and on for $role (in ADMIN_OWNER_ID: $named)",
      async ({ role, named }) => {
        const t = setup();
        const actor = await actorIn(t);
        const target = await person(t, role ?? "employee", "target");
        if (!role) await t.run((ctx) => ctx.db.patch(target.id, { role }));
        if (named) vi.stubEnv("ADMIN_OWNER_ID", target.id);
        expect(await calls.reset(t, actor, target, PASSWORD)).toEqual({
          emailed: true,
          email: "sent",
        });
        expect(await calls.off(t, actor, target, PASSWORD)).toBeNull();
        expect(await statusOf(t, target)).toBe("deactivated");
        expect(await calls.on(t, actor, target, PASSWORD)).toEqual({
          on: "now",
          email: "sent",
        });
        expect(await statusOf(t, target)).toBe("active");
      },
    );
  });

  test.each([
    { name: "reset", missing: "users.invite" },
    { name: "reset", missing: "users.manage" },
    { name: "off", missing: "users.manage" },
    { name: "on", missing: "users.manage" },
  ] as const)(
    "$name is refused without $missing",
    async ({ name, missing }) => {
      const t = setup();
      const hr = await person(t, "hr");
      const target = await person(t, "employee");
      if (name === "on") await switchOff(t, target);
      await override(t, hr, "deny", [missing]);
      const before = await account(t, target);
      await expect(calls[name](t, hr, target, PASSWORD)).rejects.toThrow(
        NO_ACCESS,
      );
      expect(await account(t, target)).toEqual(before);
      expect(sdkSendMock).not.toHaveBeenCalled();
    },
  );

  test("off and on take no permission to invite", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const target = await person(t, "employee");
    await override(t, hr, "deny", ["users.invite"]);
    await calls.off(t, hr, target);
    expect(await calls.on(t, hr, target)).toEqual({ on: "now", email: "sent" });
  });

  test("an invite can be sent again to any role, with your password", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    await override(t, hr, "deny", ["users.manage"]);
    const owner = await invited(t, "owner");
    await expect(calls.reset(t, hr, owner)).rejects.toThrow(
      "Enter your password",
    );
    expect(await calls.reset(t, hr, owner, PASSWORD)).toEqual({
      emailed: true,
      email: "sent",
    });
  });

  test.each(names)("nobody: %s for your own account", async (name) => {
    const t = setup();
    const developer = await person(t, "developer");
    await expect(
      calls[name](t, developer, developer, PASSWORD),
    ).rejects.toThrow(SELF);
    expect(await statusOf(t, developer)).toBe("active");
  });

  test.each(names)("%s for an account that is gone", async (name) => {
    const t = setup();
    const owner = await person(t, "owner");
    const target = await person(t, "employee");
    await t.run((ctx) => ctx.db.delete(target.id));
    await expect(calls[name](t, owner, target)).rejects.toThrow(
      "That person no longer exists.",
    );
  });
});

describe("your own password", () => {
  /** HR, and an owner who is on or off as the action needs. */
  async function hrAndOwner(name: (typeof names)[number]) {
    const t = setup();
    const hr = await person(t, "hr");
    const owner = await person(t, "owner");
    if (name === "on") await switchOff(t, owner);
    const act = (password?: string) => calls[name](t, hr, owner, password);
    return { t, owner, act };
  }

  test.each(names)(
    "%s: a wrong one is counted, and after 5 the right one is refused too",
    async (name) => {
      const { t, owner, act } = await hrAndOwner(name);
      const before = await account(t, owner);
      const links = await linksTo(t, owner);
      for (let i = 0; i < 5; i++) {
        expect(await act("wrong password")).toEqual({ password: "wrong" });
      }
      const limited = await act(PASSWORD);
      expect(limited).toEqual({
        password: "limited",
        retryAt: expect.any(Number),
      });
      expect(await account(t, owner)).toEqual(before);
      expect(await linksTo(t, owner)).toEqual(links);
      expect(sdkSendMock).not.toHaveBeenCalled();

      later(16 * MINUTE);
      expect(await act(PASSWORD)).toEqual(
        {
          reset: { emailed: true, email: "sent" },
          off: null,
          on: { on: "now", email: "sent" },
        }[name],
      );
    },
  );

  test.each(names)("%s: a missing one is refused in words", async (name) => {
    const { t, owner, act } = await hrAndOwner(name);
    const before = await account(t, owner);
    await expect(act()).rejects.toThrow("Enter your password to do this.");
    expect(await account(t, owner)).toEqual(before);
  });

  test("a developer is asked for another developer, not for an owner", async () => {
    const t = setup();
    const developer = await person(t, "developer");
    const other = await person(t, "developer", "other");
    const owner = await person(t, "owner");
    await expect(calls.off(t, developer, other)).rejects.toThrow(
      "Enter your password",
    );
    expect(await calls.off(t, developer, owner)).toBeNull();
    expect(await statusOf(t, owner)).toBe("deactivated");
  });
});

describe("your own password, to give somebody access", () => {
  const invite = (t: T, by: Who, role: Role, password?: string) =>
    t.action(api.people.invite, {
      token: by.token,
      email: "new@example.com",
      name: "New Person",
      role,
      workType: "contractor",
      password,
    });
  const setRole = (t: T, by: Who, to: Who, role: Role, password?: string) =>
    t.mutation(api.people.setRole, {
      token: by.token,
      userId: to.id,
      role,
      password,
    });
  const save = (
    t: T,
    by: Who,
    to: Who,
    rule: {
      permission: Permission;
      effect: "grant" | "deny";
      expiresAt?: number;
    },
    password?: string,
  ) =>
    t.mutation(api.people.setOverride, {
      token: by.token,
      userId: to.id,
      reason: "Example",
      ...rule,
      password,
    });
  const remove = async (t: T, by: Who, of: Who, password?: string) => {
    const row = await t.run((ctx) =>
      ctx.db
        .query("permissionOverrides")
        .filter((q) => q.eq(q.field("userId"), of.id))
        .first(),
    );
    if (!row) throw new Error("no override to remove");
    return await t.mutation(api.people.removeOverride, {
      token: by.token,
      overrideId: row._id,
      password,
    });
  };

  type Act = (password?: string) => Promise<unknown>;
  /** Each makes its people and gives back the change to try. */
  const ways: Record<string, (t: T) => Promise<Act>> = {
    "an invite for your own role": async (t) => {
      const hr = await person(t, "hr");
      return (password) => invite(t, hr, "hr", password);
    },
    "an invite for a lower role that manages accounts": async (t) => {
      const owner = await person(t, "owner");
      return (password) => invite(t, owner, "hr", password);
    },
    "an invite sent again to your own role": async (t) => {
      const hr = await person(t, "hr");
      const target = await invited(t, "hr");
      return (password) => calls.reset(t, hr, target, password);
    },
    "an invite sent again to a higher role": async (t) => {
      const hr = await person(t, "hr");
      const target = await invited(t, "owner");
      return (password) => calls.reset(t, hr, target, password);
    },
    "an invite sent again to a lower role that manages accounts": async (t) => {
      const owner = await person(t, "owner");
      const target = await invited(t, "hr");
      return (password) => calls.reset(t, owner, target, password);
    },
    "a change to your own role": async (t) => {
      const owner = await person(t, "owner");
      const target = await person(t, "employee");
      return (password) => setRole(t, owner, target, "owner", password);
    },
    "a change to a lower role that manages accounts": async (t) => {
      const owner = await person(t, "owner");
      const target = await person(t, "employee");
      return (password) => setRole(t, owner, target, "hr", password);
    },
    "a grant of users.manage": async (t) => {
      const hr = await person(t, "hr");
      const target = await person(t, "employee");
      const rule = { permission: "users.manage", effect: "grant" } as const;
      return (password) => save(t, hr, target, rule, password);
    },
    "a grant of users.invite in place of a deny": async (t) => {
      const hr = await person(t, "hr");
      const target = await person(t, "employee");
      await override(t, target, "deny", ["users.invite"]);
      const rule = { permission: "users.invite", effect: "grant" } as const;
      return (password) => save(t, hr, target, rule, password);
    },
    "removing a deny of users.manage": async (t) => {
      const owner = await person(t, "owner");
      const target = await person(t, "hr");
      await override(t, target, "deny", ["users.manage"]);
      return (password) => remove(t, owner, target, password);
    },
    "a deny of users.invite that ends sooner": async (t) => {
      const owner = await person(t, "owner");
      const target = await person(t, "hr");
      await override(t, target, "deny", ["users.invite"]);
      const rule = {
        permission: "users.invite",
        effect: "deny",
        expiresAt: Date.now() + 24 * HOUR,
      } as const;
      return (password) => save(t, owner, target, rule, password);
    },
  };

  /** All that such a change can write. */
  const saved = (t: T) =>
    t.run(async (ctx) => ({
      accounts: await ctx.db.query("adminUsers").collect(),
      links: await ctx.db.query("setupTokens").collect(),
      overrides: await ctx.db.query("permissionOverrides").collect(),
      log: await ctx.db.query("auditLog").collect(),
    }));

  describe.each(Object.entries(ways))("%s", (_name, start) => {
    test("a wrong one is counted, and after 5 the right one is refused too", async () => {
      const t = setup();
      const act = await start(t);
      const before = await saved(t);
      for (let i = 0; i < 5; i++) {
        expect(await act("wrong password")).toEqual({ password: "wrong" });
      }
      expect(await act(PASSWORD)).toEqual({
        password: "limited",
        retryAt: expect.any(Number),
      });
      expect(await saved(t)).toEqual(before);
      expect(sdkSendMock).not.toHaveBeenCalled();
    });

    test("a missing one is refused in words, and the right one works", async () => {
      const t = setup();
      const act = await start(t);
      const before = await saved(t);
      await expect(act()).rejects.toThrow("Enter your password to do this.");
      expect(await saved(t)).toEqual(before);

      expect((await act(PASSWORD)) ?? {}).not.toHaveProperty("password");
      const after = await saved(t);
      expect(after.log.length).toBeGreaterThan(before.log.length);
      expect(JSON.stringify(after)).not.toContain(PASSWORD);
    });
  });

  test("one limit counts the tries of every way", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const target = await person(t, "employee");
    const rule = { permission: "users.manage", effect: "grant" } as const;
    const wrong = "wrong password";
    await invite(t, owner, "owner", wrong);
    await setRole(t, owner, target, "owner", wrong);
    await save(t, owner, target, rule, wrong);
    await calls.off(t, owner, await person(t, "owner", "other"), wrong);
    await invite(t, owner, "hr", wrong);
    expect(await setRole(t, owner, target, "owner", PASSWORD)).toMatchObject({
      password: "limited",
    });
  });

  test("lower roles and other permissions ask nothing", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const target = await person(t, "employee");
    await invite(t, owner, "manager");
    await calls.reset(t, owner, await invited(t, "employee"));
    await setRole(t, owner, target, "manager");
    await save(t, owner, target, { permission: "wages.read", effect: "grant" });
    await remove(t, owner, target);
    await save(t, owner, target, {
      permission: "users.manage",
      effect: "deny",
      expiresAt: Date.now() + HOUR,
    });
    // Longer, not sooner.
    await save(t, owner, target, {
      permission: "users.manage",
      effect: "deny",
    });
    const roles = (await saved(t)).accounts.map((a) => a.role);
    expect(roles).toEqual(["owner", "manager", "manager", "employee"]);
    expect((await saved(t)).overrides).toMatchObject([
      { permission: "users.manage", effect: "deny" },
    ]);
  });

  test("taking a grant of users.manage away asks nothing", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const target = await person(t, "employee");
    await override(t, target, "grant", ["users.manage"]);
    expect(await remove(t, owner, target)).toBeNull();
    expect((await saved(t)).overrides).toEqual([]);
  });
});

describe("turning an account off", () => {
  test("ends its sign-ins and links, and says so once in the audit log", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const owner = await person(t, "owner");
    await calls.reset(t, hr, owner, PASSWORD);
    expect(await openLinks(t, owner)).toBe(1);
    await calls.off(t, hr, owner, PASSWORD);
    expect(await openLinks(t, owner)).toBe(0);
    expect(await t.query(api.people.me, { token: owner.token })).toBeNull();
    expect((await signIn(t, owner.email)).ok).toBe(false);
    // Off already: nothing more happens, and no password is asked.
    expect(await calls.off(t, hr, owner)).toBeNull();
    expect(await rowsAbout(t, owner, "user.status")).toMatchObject([
      {
        actorId: hr.id,
        before: "active",
        after: { status: "deactivated", role: "owner", actorRole: "hr" },
      },
    ]);
  });

  test("the list says since when, and nothing for an account that is on", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const hr = await person(t, "hr");
    const offSince = async () =>
      (await t.query(api.people.list, { token: owner.token })).find(
        (p) => p.id === hr.id,
      )?.offSince;
    expect(await offSince()).toBeNull();
    await calls.off(t, owner, hr);
    await calls.on(t, owner, hr);
    expect(await offSince()).toBeNull();
    later(HOUR);
    const at = Date.now();
    await calls.off(t, owner, hr);
    later(HOUR);
    expect(await offSince()).toEqual(about(at));
  });

  test("a page from before accounts:turnOn can't turn one on", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const hr = await person(t, "hr");
    await calls.off(t, owner, hr);
    const args = { token: owner.token, userId: hr.id, active: true };
    await expect(t.mutation(api.people.setActive, args)).rejects.toThrow(
      "Reload the page",
    );
    expect(await statusOf(t, hr)).toBe("deactivated");
  });
});

describe("turning an account on", () => {
  /** HR, and a former owner whose account is off. */
  async function former() {
    const t = setup();
    const hr = await person(t, "hr");
    const owner = await person(t, "owner");
    await calls.off(t, hr, owner, PASSWORD);
    later();
    return { t, hr, owner, turnOn: () => calls.on(t, hr, owner, PASSWORD) };
  }

  test("HR turns on a former owner, whose old password never works again", async () => {
    const { t, hr, owner, turnOn } = await former();
    expect(await turnOn()).toEqual({ on: "now", email: "sent" });
    expect(sdkSendMock.mock.lastCall?.[0]).toMatchObject({ to: owner.email });

    const user = await account(t, owner);
    expect(user).toMatchObject({ status: "active", role: "owner" });
    expect(user).not.toHaveProperty("passwordHash");
    expect(user).not.toHaveProperty("passwordSalt");
    expect(user).not.toHaveProperty("passwordSetAt");
    expect((await signIn(t, owner.email)).ok).toBe(false);
    expect(await t.query(api.people.me, { token: owner.token })).toBeNull();

    const secret = lastSecret();
    await usePassword(t, secret);
    expect((await signIn(t, owner.email)).ok).toBe(false);
    expect((await signIn(t, owner.email, NEW)).ok).toBe(true);

    const link = (await linksTo(t, owner)).at(-1);
    expect((await rowsAbout(t, owner, "user.status")).at(-1)).toMatchObject({
      actorId: hr.id,
      before: "deactivated",
      after: { status: "active", role: "owner", actorRole: "hr" },
    });
    expect(await rowsAbout(t, owner, "user.reset.send")).toMatchObject([
      {
        actorId: hr.id,
        after: { link: link?._id, role: "owner", actorRole: "hr" },
      },
    ]);
    const log = JSON.stringify(
      await t.run((ctx) => ctx.db.query("auditLog").collect()),
    );
    expect(log).not.toContain(secret);
    expect(log).not.toContain(link?.tokenHash);
  });

  test.each(["active", "invited"] as const)(
    "an older account without a work type goes on again (%s before)",
    async (status) => {
      const t = setup();
      const owner = await person(t, "owner");
      const older = await person(t, "employee");
      if (status === "invited") {
        // Made on the command line, and it never set a password.
        older.email = "older@example.com";
        older.id = await t.mutation(internal.auth.createAdminUser, {
          email: older.email,
          role: "employee",
          name: "Older Account",
        });
      }
      await calls.off(t, owner, older);
      expect(await calls.on(t, owner, older)).toEqual({
        on: "now",
        email: "sent",
      });
      expect(await statusOf(t, older)).toBe(status);
      expect(sdkSendMock.mock.lastCall?.[0]).toMatchObject({ to: older.email });
      await usePassword(t, lastSecret());
      expect((await signIn(t, older.email, NEW)).ok).toBe(true);
      expect((await account(t, older))?.workType).toBeUndefined();
    },
  );

  test("the list says it has no password, also when a role change ends its only link", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const hr = await person(t, "hr");
    const row = async () =>
      (await t.query(api.people.list, { token: owner.token })).find(
        (p) => p.id === hr.id,
      );
    expect(await row()).toMatchObject({ hasPassword: true });
    await calls.off(t, owner, hr);
    await calls.on(t, owner, hr);
    expect(await row()).toMatchObject({
      status: "active",
      hasPassword: false,
      linkExpiresAt: about(Date.now() + 24 * HOUR),
    });
    await t.mutation(api.people.setRole, {
      token: owner.token,
      userId: hr.id,
      role: "manager",
    });
    expect(await row()).toMatchObject({
      status: "active",
      hasPassword: false,
      linkExpiresAt: null,
    });
  });

  test("on already: nothing changes and nothing is sent", async () => {
    const { t, owner, turnOn } = await former();
    await turnOn();
    await usePassword(t, lastSecret());
    const before = await account(t, owner);
    sdkSendMock.mockClear();
    expect(await turnOn()).toEqual({ on: "already" });
    expect(await account(t, owner)).toEqual(before);
    expect(sdkSendMock).not.toHaveBeenCalled();
  });

  test.each([
    { answer: "a refusal", key: "test-key-not-real" },
    { answer: "no key", key: undefined },
  ])(
    "$answer: it is on, but nobody can sign in, and the link can be sent again",
    async ({ key }) => {
      const { t, hr, owner, turnOn } = await former();
      vi.stubEnv("RESEND_API_KEY", key);
      sdkSendMock.mockResolvedValueOnce({
        data: null,
        error: { statusCode: 422, message: "no" },
      });
      expect(await turnOn()).toEqual({ on: "now", email: "refused" });
      expect(await statusOf(t, owner)).toBe("active");
      expect((await signIn(t, owner.email)).ok).toBe(false);

      vi.stubEnv("RESEND_API_KEY", "test-key-not-real");
      // Without a key the refusal above was never used.
      sdkSendMock.mockReset();
      sdkSendMock.mockResolvedValue({ data: { id: "sent" }, error: null });
      expect(await calls.reset(t, hr, owner, PASSWORD)).toMatchObject({
        email: "sent",
      });
      expect((await signIn(t, owner.email)).ok).toBe(false);
      await usePassword(t, lastSecret());
      expect((await signIn(t, owner.email, NEW)).ok).toBe(true);
    },
  );

  test("an account that never had a password gets its setup link", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const email = "hire@example.com";
    const hire = {
      name: "New Hire",
      role: "employee" as const,
      workType: "contractor" as const,
      email,
    };
    await t.action(api.people.invite, { token: owner.token, ...hire });
    const first = lastSecret();
    const userId = (
      await t.query(api.people.list, { token: owner.token })
    ).find((p) => p.email === email)?.id as Id<"adminUsers">;
    const target = { id: userId, email, token: "" };
    await calls.off(t, owner, target);
    expect(await calls.on(t, owner, target)).toEqual({
      on: "now",
      email: "sent",
    });
    expect(await statusOf(t, target)).toBe("invited");
    expect(await rowsAbout(t, target, "user.invite.send")).toHaveLength(1);
    await expect(usePassword(t, first)).rejects.toThrow(GONE);
    await usePassword(t, lastSecret());
    expect((await signIn(t, email, NEW)).ok).toBe(true);
  });

  test("its email never says that nothing changes, and neither does a later one", async () => {
    const gone =
      "Your old password no longer works. You can sign in again once you have chosen a new one.";
    const emailSays = (subject: RegExp, old: boolean) => {
      const { html, text, ...email } = sdkSendMock.mock.lastCall?.[0] ?? {};
      expect(email.subject).toMatch(subject);
      for (const body of [html, text]) {
        if (old) expect(body).toContain(gone);
        else expect(body).not.toMatch(/old password|old one/i);
        expect(body).not.toMatch(/nothing changes/i);
      }
    };
    const { t, hr, owner, turnOn } = await former();
    await turnOn();
    emailSays(/^Reset/, true);
    const first = lastSecret();

    // On, but still without a password.
    later(16 * MINUTE);
    await calls.reset(t, hr, owner, PASSWORD);
    expect(lastSecret()).not.toBe(first);
    emailSays(/^Reset/, true);

    // Somebody who never had one gets the invite.
    const email = "hire@example.com";
    const hire = {
      name: "New Hire",
      role: "employee" as const,
      workType: "contractor" as const,
      email,
    };
    await t.action(api.people.invite, { token: hr.token, ...hire });
    const userId = (await t.query(api.people.list, { token: hr.token })).find(
      (p) => p.email === email,
    )?.id as Id<"adminUsers">;
    const target = { id: userId, email, token: "" };
    await calls.off(t, hr, target);
    const invited = lastSecret();
    await calls.on(t, hr, target);
    expect(lastSecret()).not.toBe(invited);
    emailSays(/^Set up/, false);
  });

  test("a password that was taken away is replaced by a reset, not an invite", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const hr = await person(t, "hr");
    await t.mutation(internal.auth.issuePasswordReset, { userId: hr.id });
    await calls.off(t, owner, hr);
    await calls.on(t, owner, hr);
    expect(await statusOf(t, hr)).toBe("active");
    expect((await linksTo(t, hr)).at(-1)).toMatchObject({ purpose: "reset" });
  });

  test("off and on again at once: only the newest link works", async () => {
    const { t, hr, owner, turnOn } = await former();
    await turnOn();
    const first = lastSecret();
    await calls.off(t, hr, owner, PASSWORD);
    expect(await turnOn()).toEqual({ on: "now", email: "sent" });
    await expect(usePassword(t, first)).rejects.toThrow(GONE);
    await usePassword(t, lastSecret());
    expect((await signIn(t, owner.email, NEW)).ok).toBe(true);
  });

  test("at 5 links in a day it still turns on, and says when to send one", async () => {
    const { t, hr, owner, turnOn } = await former();
    const firstAt = Date.now();
    for (let i = 0; i < 5; i++) {
      expect(await turnOn()).toMatchObject({ email: "sent" });
      await calls.off(t, hr, owner, PASSWORD);
    }
    sdkSendMock.mockClear();
    const on = await turnOn();
    expect(on).toMatchObject({ on: "now", email: "limited" });
    expect((on as { retryAt: number }).retryAt - firstAt).toBeGreaterThan(
      23 * HOUR,
    );
    expect(sdkSendMock).not.toHaveBeenCalled();
    expect(await statusOf(t, owner)).toBe("active");
    expect((await signIn(t, owner.email)).ok).toBe(false);
    await expect(calls.reset(t, hr, owner, PASSWORD)).rejects.toThrow(
      "Not sent: there is a limit on how often links can go out.",
    );
  });

  test("the time it gives is when a reset really goes out, 15 minutes after the last", async () => {
    const { t, hr, owner, turnOn } = await former();
    const again = async () => {
      expect(await turnOn()).toMatchObject({ email: "sent" });
      await calls.off(t, hr, owner, PASSWORD);
    };
    for (let i = 0; i < 4; i++) await again();
    // The first four stop counting a minute after the next try.
    later(24 * HOUR - 2 * MINUTE);
    hr.token = (await signIn(t, hr.email)).token ?? "";
    await again();
    const last = Date.now();
    later();
    const on = await turnOn();
    expect(on).toEqual({
      on: "now",
      email: "limited",
      retryAt: about(last + 15 * MINUTE),
    });
    const { retryAt } = on as { retryAt: number };
    vi.setSystemTime(retryAt - MINUTE);
    await expect(calls.reset(t, hr, owner, PASSWORD)).rejects.toThrow(
      "Not sent",
    );
    vi.setSystemTime(retryAt);
    expect(await calls.reset(t, hr, owner, PASSWORD)).toMatchObject({
      email: "sent",
    });
  });

  test("its link counts for the sender's 20 in a day too", async () => {
    const t = setup();
    const hr = await person(t, "hr");
    const people = [];
    for (let i = 0; i < 21; i++) {
      const who = await person(t, "employee", `worker-${i}`);
      await switchOff(t, who);
      people.push(who);
    }
    const answers = [];
    for (const who of people) answers.push(await calls.on(t, hr, who));
    expect(answers.slice(0, 20)).toEqual(
      Array(20).fill({ on: "now", email: "sent" }),
    );
    expect(answers[20]).toMatchObject({ on: "now", email: "limited" });
  });
});

describe("from the command line", () => {
  const restore = (t: T, who: Who) =>
    t.mutation(internal.auth.restoreAccount, { userId: who.id });

  test("an account can be turned on while every account is off", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const developer = await person(t, "developer");
    await calls.reset(t, developer, owner);
    await switchOff(t, owner);
    await switchOff(t, developer);

    const secret = await restore(t, owner);
    // Only the new link: the one from before is over.
    expect(await openLinks(t, owner)).toBe(1);
    expect(await statusOf(t, owner)).toBe("active");
    expect(await t.query(api.people.me, { token: owner.token })).toBeNull();
    expect((await signIn(t, owner.email)).ok).toBe(false);
    await usePassword(t, secret);
    const { ok, token = "" } = await signIn(t, owner.email, NEW);
    expect(ok).toBe(true);
    expect(await calls.on(t, { ...owner, token }, developer, NEW)).toEqual({
      on: "now",
      email: "sent",
    });

    const rows = [
      ...(await rowsAbout(t, owner, "user.status")),
      ...(await rowsAbout(t, owner, "user.reset.send")).slice(-1),
    ];
    expect(rows).toMatchObject([
      { before: "deactivated", after: { status: "active", role: "owner" } },
      {},
    ]);
    for (const row of rows) expect(row.actorId).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain(secret);
  });

  test("a new link alone doesn't turn an account on, and names what does", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const never = await t.mutation(internal.auth.createAdminUser, {
      email: "never@example.com",
      role: "employee",
    });
    await switchOff(t, owner);
    await t.run((ctx) => ctx.db.patch(never, { status: "deactivated" }));
    const before = await account(t, owner);
    await expect(
      t.mutation(internal.auth.issuePasswordReset, { userId: owner.id }),
    ).rejects.toThrow("restoreAccount");
    await expect(
      t.mutation(internal.auth.issueSetupToken, { userId: never }),
    ).rejects.toThrow("restoreAccount");
    expect(await account(t, owner)).toEqual(before);
  });

  test("an account that is on is left alone", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const before = await account(t, owner);
    await expect(restore(t, owner)).rejects.toThrow("issuePasswordReset");
    expect(await account(t, owner)).toEqual(before);
  });
});
