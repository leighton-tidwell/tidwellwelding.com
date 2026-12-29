import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import { defineSchema } from "convex/server";
import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import * as auth from "./auth";
import { requireSession } from "./lib/access";
import schema from "./schema";
import { person } from "./testing.setup";

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
]);

const EMAIL = "eric@tidwellwelding.com";
const GOOD_PASSWORD = "correct horse battery staple";

function setup() {
  const t = convexTest(schema, modules);
  rateLimiterComponent.register(t);
  return t;
}

/** Stops the clock until the test ends. The limiter's first 15-minute window
 * starts at a random moment in the last 15 minutes, so with a running clock it
 * can end between two tries and give all 10 back. */
function stopClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
}

/** Independent SHA-256 hex, computed in the test so we are not just echoing
 * whatever auth.ts happens to do. */
async function sha256Hex(input: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Independent PBKDF2-SHA256, so the test proves the real KDF parameters
 * rather than trusting auth.ts's own helper. */
async function pbkdf2Hex(
  password: string,
  saltHex: string,
  iterations: number,
): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const salt = Uint8Array.from(
    saltHex.match(/.{2}/g)!.map((h) => Number.parseInt(h, 16)),
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: salt as unknown as BufferSource,
      iterations,
      hash: "SHA-256",
    },
    key,
    256,
  );
  return Array.from(new Uint8Array(bits))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** login reports failure as a returned value (not a throw) so the rate-limit
 * counter commits; every other endpoint throws. */
async function expectLoginFailure(
  p: Promise<{ ok: boolean; error?: string }>,
  snippet: string,
) {
  const res = await p;
  expect(res.ok).toBe(false);
  expect(res.error).toContain(snippet);
  return res;
}

async function expectThrows(p: Promise<unknown>, snippet: string) {
  let caught: unknown;
  try {
    await p;
    expect.unreachable("expected the call to throw");
  } catch (e) {
    caught = e;
  }
  const text =
    caught instanceof ConvexError && typeof caught.data === "string"
      ? caught.data
      : caught instanceof Error
        ? caught.message
        : String(caught);
  expect(text).toContain(snippet);
}

describe("createAdminUser lengths", () => {
  test("a name may have 100 characters and an email 200; one more writes nothing", async () => {
    const t = setup();
    const email = (length: number) => `@example.com`.padStart(length, "a");
    const create = (args: { email: string; name?: string }) =>
      t.mutation(internal.auth.createAdminUser, args);
    await expectThrows(create({ email: email(201) }), "under 201 characters");
    await expectThrows(
      create({ email: EMAIL, name: "n".repeat(101) }),
      "under 101 characters",
    );
    const users = () => t.run((ctx) => ctx.db.query("adminUsers").collect());
    expect(await users()).toEqual([]);
    await create({ email: email(200), name: "n".repeat(100) });
    expect(await users()).toHaveLength(1);
  });
});

describe("createAdminUser", () => {
  test("creates the account with no password material at all", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const row = await t.run(async (ctx) => ctx.db.get(userId));
    expect(row).not.toBeNull();
    expect(row!.email).toBe(EMAIL);
    expect(row!.passwordHash).toBeUndefined();
    expect(row!.passwordSalt).toBeUndefined();
    expect(row!.passwordSetAt).toBeUndefined();
    expect(row!.createdAt).toBeGreaterThan(0);
  });

  test("refuses to create a second account with the same email", async () => {
    const t = setup();
    await t.mutation(internal.auth.createAdminUser, { email: EMAIL });
    await expectThrows(
      t.mutation(internal.auth.createAdminUser, { email: EMAIL }),
      "exists",
    );
    const rows = await t.run(async (ctx) =>
      ctx.db.query("adminUsers").collect(),
    );
    expect(rows).toHaveLength(1);
  });
});

describe("no public registration path exists", () => {
  test("createAdminUser, issueSetupToken and issuePasswordReset are registered internal, not public", async () => {
    const mod = (await import("./auth")) as unknown as Record<
      string,
      { isInternal?: boolean; isPublic?: boolean }
    >;
    for (const name of [
      "createAdminUser",
      "issueSetupToken",
      "issuePasswordReset",
    ]) {
      expect(mod[name], `${name} must be exported`).toBeDefined();
      expect(mod[name]!.isInternal, `${name} must be internal`).toBe(true);
      expect(
        mod[name]!.isPublic,
        `${name} must NOT be reachable from a browser`,
      ).toBeFalsy();
    }
  });

  test("the only public auth endpoints are the five the UI needs", async () => {
    const mod = (await import("./auth")) as unknown as Record<
      string,
      { isPublic?: boolean } | undefined
    >;
    const publicNames = Object.keys(mod)
      .filter((k) => mod[k] && (mod[k] as { isPublic?: boolean }).isPublic)
      .sort();
    // checkSetupToken is read-only and answers only a reason code; every
    // account mutation stays internal. Anything else appearing here is a
    // mistake.
    expect(publicNames).toEqual([
      "checkSetupToken",
      "login",
      "logout",
      "requestSignInLink",
      "setPassword",
    ]);
  });
});

describe("issueSetupToken", () => {
  test("returns a plaintext token but stores only its SHA-256 hash, expiring in 72h", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const before = Date.now();
    const token = await t.mutation(internal.auth.issueSetupToken, { userId });

    // 32 random bytes, hex-encoded.
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const rows = await t.run(async (ctx) =>
      ctx.db.query("setupTokens").collect(),
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.userId).toBe(userId);
    expect(row.usedAt).toBeUndefined();
    // The plaintext must be nowhere in the stored row.
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.tokenHash).toBe(await sha256Hex(token));

    const seventyTwoHours = 72 * 60 * 60 * 1000;
    expect(row.expiresAt).toBeGreaterThanOrEqual(before + seventyTwoHours);
    expect(row.expiresAt).toBeLessThanOrEqual(Date.now() + seventyTwoHours);
  });

  test("refuses to issue a setup link once a password has been set", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(userId, { passwordSetAt: Date.now() });
    });
    await expectThrows(
      t.mutation(internal.auth.issueSetupToken, { userId }),
      "already",
    );
    const rows = await t.run(async (ctx) =>
      ctx.db.query("setupTokens").collect(),
    );
    expect(rows).toHaveLength(0);
  });
});

describe("setPassword (the burn-on-use link)", () => {
  async function userWithToken(t: ReturnType<typeof setup>) {
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const token = await t.mutation(internal.auth.issueSetupToken, { userId });
    return { userId, token };
  }

  test("rejects a token that was never issued", async () => {
    const t = setup();
    await userWithToken(t);
    await expectThrows(
      t.mutation(api.auth.setPassword, {
        token: "f".repeat(64),
        password: GOOD_PASSWORD,
      }),
      "invalid",
    );
    const user = await t.run(async (ctx) =>
      ctx.db
        .query("adminUsers")
        .withIndex("by_email", (q) => q.eq("email", EMAIL))
        .unique(),
    );
    expect(user!.passwordHash).toBeUndefined();
  });
});

describe("checkSetupToken (so a spent link does not show a live form)", () => {
  async function userWithToken(t: ReturnType<typeof setup>) {
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const token = await t.mutation(internal.auth.issueSetupToken, { userId });
    return { userId, token };
  }

  test("reports a fresh link as usable", async () => {
    const t = setup();
    const { token } = await userWithToken(t);

    expect(await t.query(api.auth.checkSetupToken, { token })).toEqual({
      state: "valid",
    });
  });

  test("names a spent link as spent, not merely unusable", async () => {
    const t = setup();
    const { token } = await userWithToken(t);
    await t.mutation(api.auth.setPassword, { token, password: GOOD_PASSWORD });

    expect(await t.query(api.auth.checkSetupToken, { token })).toEqual({
      state: "spent",
    });
  });

  test("reports a token that was never issued as unknown", async () => {
    const t = setup();
    expect(
      await t.query(api.auth.checkSetupToken, { token: "f".repeat(64) }),
    ).toEqual({ state: "unknown" });
  });

  test("reports a truncated or malformed token as unknown", async () => {
    const t = setup();
    const { token } = await userWithToken(t);

    expect(
      await t.query(api.auth.checkSetupToken, { token: token.slice(0, 20) }),
    ).toEqual({ state: "unknown" });
    expect(
      await t.query(api.auth.checkSetupToken, { token: "not-a-token" }),
    ).toEqual({ state: "unknown" });
  });

  test("reports an expired link as expired", async () => {
    const t = setup();
    const { token } = await userWithToken(t);
    await t.run(async (ctx) => {
      const row = await ctx.db.query("setupTokens").first();
      await ctx.db.patch(row!._id, { expiresAt: Date.now() - 1 });
    });

    expect(await t.query(api.auth.checkSetupToken, { token })).toEqual({
      state: "expired",
    });
  });

  test("a spent link that also expired still reads as spent", async () => {
    // Burned is burned: the 72h window running out afterwards does not change
    // what the holder needs to be told.
    const t = setup();
    const { token } = await userWithToken(t);
    await t.mutation(api.auth.setPassword, { token, password: GOOD_PASSWORD });
    await t.run(async (ctx) => {
      const row = await ctx.db.query("setupTokens").first();
      await ctx.db.patch(row!._id, { expiresAt: Date.now() - 1 });
    });

    expect(await t.query(api.auth.checkSetupToken, { token })).toEqual({
      state: "spent",
    });
  });

  test("reports a pristine token on an account that already has a password as already_set", async () => {
    const t = setup();
    const { userId, token } = await userWithToken(t);
    // The password arrived by some other route, leaving the token unburned.
    await t.run(async (ctx) => {
      await ctx.db.patch(userId, { passwordSetAt: Date.now() });
    });

    expect(await t.query(api.auth.checkSetupToken, { token })).toEqual({
      state: "already_set",
    });
  });

  test("reports a token whose account is gone as unknown", async () => {
    const t = setup();
    const { userId, token } = await userWithToken(t);
    await t.run(async (ctx) => {
      await ctx.db.delete(userId);
    });

    expect(await t.query(api.auth.checkSetupToken, { token })).toEqual({
      state: "unknown",
    });
  });

  test("says nothing about who the token belongs to", async () => {
    // The reply names why a token failed and nothing else: a link handed to
    // the wrong person must not reveal whose account it is.
    const t = setup();
    const { token } = await userWithToken(t);

    const reply = await t.query(api.auth.checkSetupToken, { token });
    expect(Object.keys(reply)).toEqual(["state"]);
    expect(JSON.stringify(reply)).not.toContain(EMAIL);
  });
});

describe("setPassword happy path and replay", () => {
  async function userWithToken(t: ReturnType<typeof setup>) {
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const token = await t.mutation(internal.auth.issueSetupToken, { userId });
    return { userId, token };
  }

  test("writes the hash, burns the token and stamps passwordSetAt together", async () => {
    const t = setup();
    const { userId, token } = await userWithToken(t);
    await t.mutation(api.auth.setPassword, {
      token,
      password: GOOD_PASSWORD,
    });

    const user = await t.run(async (ctx) => ctx.db.get(userId));
    expect(user!.passwordSalt).toMatch(/^[0-9a-f]{32}$/);
    expect(user!.passwordHash).toMatch(/^[0-9a-f]{64}$/);
    // The plaintext must never be stored, in any field.
    expect(JSON.stringify(user)).not.toContain(GOOD_PASSWORD);
    expect(user!.passwordSetAt).toBeGreaterThan(0);

    const row = await t.run(async (ctx) =>
      ctx.db.query("setupTokens").collect(),
    );
    expect(row[0]!.usedAt).toBeGreaterThan(0);
  });

  test("a used setup link cannot be redeemed a second time", async () => {
    const t = setup();
    const { userId, token } = await userWithToken(t);
    await t.mutation(api.auth.setPassword, { token, password: GOOD_PASSWORD });
    const firstHash = await t.run(
      async (ctx) => (await ctx.db.get(userId))!.passwordHash,
    );

    await expectThrows(
      t.mutation(api.auth.setPassword, {
        token,
        password: "an entirely different password",
      }),
      "invalid",
    );
    const afterHash = await t.run(
      async (ctx) => (await ctx.db.get(userId))!.passwordHash,
    );
    expect(afterHash).toBe(firstHash);
  });
});

describe("setPassword refuses every other path", () => {
  async function userWithToken(t: ReturnType<typeof setup>) {
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const token = await t.mutation(internal.auth.issueSetupToken, { userId });
    return { userId, token };
  }

  test("rejects an expired token", async () => {
    const t = setup();
    const { userId, token } = await userWithToken(t);
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("setupTokens").collect())[0]!;
      await ctx.db.patch(row._id, { expiresAt: Date.now() - 1000 });
    });
    await expectThrows(
      t.mutation(api.auth.setPassword, { token, password: GOOD_PASSWORD }),
      "expired",
    );
    const user = await t.run(async (ctx) => ctx.db.get(userId));
    expect(user!.passwordHash).toBeUndefined();
  });

  test("rejects a pristine token when the user already has a password set", async () => {
    const t = setup();
    const { userId, token } = await userWithToken(t);
    // Token untouched: unused and unexpired. Only passwordSetAt is present.
    await t.run(async (ctx) => {
      await ctx.db.patch(userId, { passwordSetAt: Date.now() });
    });
    const row = await t.run(
      async (ctx) => (await ctx.db.query("setupTokens").collect())[0]!,
    );
    expect(row.usedAt).toBeUndefined();
    expect(row.expiresAt).toBeGreaterThan(Date.now());

    await expectThrows(
      t.mutation(api.auth.setPassword, { token, password: GOOD_PASSWORD }),
      "invalid",
    );
    const user = await t.run(async (ctx) => ctx.db.get(userId));
    expect(user!.passwordHash).toBeUndefined();
  });

  test("rejects a password shorter than 12 characters and leaves the token unburned", async () => {
    const t = setup();
    const { userId, token } = await userWithToken(t);
    await expectThrows(
      t.mutation(api.auth.setPassword, { token, password: "elevenchars" }),
      "12 characters",
    );
    const user = await t.run(async (ctx) => ctx.db.get(userId));
    expect(user!.passwordHash).toBeUndefined();
    expect(user!.passwordSetAt).toBeUndefined();
    const row = await t.run(
      async (ctx) => (await ctx.db.query("setupTokens").collect())[0]!,
    );
    expect(row.usedAt).toBeUndefined();
  });
});

describe("login", () => {
  async function readyUser(t: ReturnType<typeof setup>) {
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const token = await t.mutation(internal.auth.issueSetupToken, { userId });
    await t.mutation(api.auth.setPassword, { token, password: GOOD_PASSWORD });
    return userId;
  }

  test("issues a 12h session token for the right password", async () => {
    const t = setup();
    const userId = await readyUser(t);
    const before = Date.now();
    const res = await t.mutation(api.auth.login, {
      email: EMAIL,
      password: GOOD_PASSWORD,
    });
    expect(res.ok).toBe(true);
    const token = res.token as string;
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const session = await t.run(
      async (ctx) => (await ctx.db.query("adminSessions").collect())[0],
    );
    expect(session!.userId).toBe(userId);
    const twelveHours = 12 * 60 * 60 * 1000;
    expect(session!.expiresAt).toBeGreaterThanOrEqual(before + twelveHours);
    expect(session!.expiresAt).toBeLessThanOrEqual(Date.now() + twelveHours);
  });

  test("stores the session token only as its SHA-256 hash", async () => {
    const t = setup();
    await readyUser(t);
    const { token } = await t.mutation(api.auth.login, {
      email: EMAIL,
      password: GOOD_PASSWORD,
    });
    const rows = await t.run(async (ctx) =>
      ctx.db.query("adminSessions").collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toBe(await sha256Hex(token as string));
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  test("rejects a wrong password and creates no session", async () => {
    const t = setup();
    await readyUser(t);
    await expectLoginFailure(
      t.mutation(api.auth.login, {
        email: EMAIL,
        password: "wrong password here",
      }),
      "Email or password is incorrect.",
    );
    const sessions = await t.run(async (ctx) =>
      ctx.db.query("adminSessions").collect(),
    );
    expect(sessions).toHaveLength(0);
  });

  test("does not reveal whether the email exists", async () => {
    const t = setup();
    await readyUser(t);
    const messages: (string | undefined)[] = [];
    for (const args of [
      { email: EMAIL, password: "wrong password here" },
      { email: "nobody@example.com", password: "wrong password here" },
    ]) {
      const res = await t.mutation(api.auth.login, args);
      expect(res.ok).toBe(false);
      messages.push(res.error);
    }
    expect(messages[0]).toBe("Email or password is incorrect.");
    expect(messages[0]).toBe(messages[1]);
  });

  test("rejects a user who has not set a password yet", async () => {
    const t = setup();
    await t.mutation(internal.auth.createAdminUser, { email: EMAIL });
    await expectLoginFailure(
      t.mutation(api.auth.login, { email: EMAIL, password: GOOD_PASSWORD }),
      "Email or password is incorrect.",
    );
  });

  test("uses a per-user random salt and >=150000 PBKDF2 iterations", async () => {
    const t = setup();
    const userId = await readyUser(t);
    const user = await t.run(async (ctx) => ctx.db.get(userId));

    // A second account with the SAME password must not share a hash.
    const otherId = await t.mutation(internal.auth.createAdminUser, {
      email: "other@example.com",
    });
    const otherToken = await t.mutation(internal.auth.issueSetupToken, {
      userId: otherId,
    });
    await t.mutation(api.auth.setPassword, {
      token: otherToken,
      password: GOOD_PASSWORD,
    });
    const other = await t.run(async (ctx) => ctx.db.get(otherId));
    expect(other!.passwordSalt).not.toBe(user!.passwordSalt);
    expect(other!.passwordHash).not.toBe(user!.passwordHash);

    // Recompute independently at 150k iterations; must match what login accepts.
    const expected = await pbkdf2Hex(
      GOOD_PASSWORD,
      user!.passwordSalt as string,
      150000,
    );
    expect(user!.passwordHash).toBe(expected);
  });
});

describe("requireSession and logout", () => {
  async function loggedIn(t: ReturnType<typeof setup>) {
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const setupToken = await t.mutation(internal.auth.issueSetupToken, {
      userId,
    });
    await t.mutation(api.auth.setPassword, {
      token: setupToken,
      password: GOOD_PASSWORD,
    });
    const res = await t.mutation(api.auth.login, {
      email: EMAIL,
      password: GOOD_PASSWORD,
    });
    expect(res.ok).toBe(true);
    return { userId, token: res.token as string };
  }

  test("auth exports no gate that only checks for a session", () => {
    // A bare session check ignores role and status, so any signed-in account
    // would pass it. Every admin function goes through lib/access instead.
    expect(Object.keys(auth)).not.toContain("requireAdmin");
  });

  test("requireSession returns the account for a live session", async () => {
    const t = setup();
    const { userId, token } = await loggedIn(t);
    const got = await t.run(async (ctx) =>
      String((await requireSession(ctx, token)).user._id),
    );
    expect(got).toBe(userId);
  });

  test("requireSession rejects an unknown token", async () => {
    const t = setup();
    await loggedIn(t);
    await expectThrows(
      t.run(async (ctx) => requireSession(ctx, "a".repeat(64))),
      "Not signed in",
    );
  });

  test("requireSession rejects an expired session", async () => {
    const t = setup();
    const { token } = await loggedIn(t);
    await t.run(async (ctx) => {
      const s = (await ctx.db.query("adminSessions").collect())[0]!;
      await ctx.db.patch(s._id, { expiresAt: Date.now() - 1 });
    });
    await expectThrows(
      t.run(async (ctx) => requireSession(ctx, token)),
      "Not signed in",
    );
  });

  test("logout deletes the session so the token stops working", async () => {
    const t = setup();
    const { userId, token } = await loggedIn(t);
    // The same person, signed in on a second device.
    const second = await t.mutation(api.auth.login, {
      email: EMAIL,
      password: GOOD_PASSWORD,
    });
    const otherToken = second.token as string;
    await t.mutation(api.auth.logout, { token });
    const sessions = await t.run(async (ctx) =>
      ctx.db.query("adminSessions").collect(),
    );
    expect(sessions.map((s) => s.tokenHash)).toEqual([
      await sha256Hex(otherToken),
    ]);
    await expectThrows(
      t.run(async (ctx) => requireSession(ctx, token)),
      "Not signed in",
    );
    const still = await t.run(async (ctx) =>
      String((await requireSession(ctx, otherToken)).user._id),
    );
    expect(still).toBe(userId);
  });
});

describe("a session row read from the table", () => {
  test("holds nothing that signs anyone in or out", async () => {
    const t = setup();
    const { token } = await person(t, "owner");
    const row = await t.run(
      async (ctx) => (await ctx.db.query("adminSessions").collect())[0]!,
    );
    const texts = Object.values(row).filter((v) => typeof v === "string");
    expect(texts).toContain(await sha256Hex(token));
    for (const text of texts) {
      expect(await t.query(api.people.me, { token: text })).toBeNull();
      await t.mutation(api.auth.logout, { token: text });
    }
    expect((await t.query(api.people.me, { token }))?.role).toBe("owner");
  });

  test("can't be one that holds the token itself", async () => {
    const t = setup();
    const { id } = await person(t, "owner");
    const old = { token: "old-token", userId: id, expiresAt: 0, createdAt: 0 };
    await expect(
      t.run(async (ctx) => {
        // @ts-expect-error The shape login wrote before tokenHash.
        await ctx.db.insert("adminSessions", old);
      }),
    ).rejects.toThrow(/tokenHash/);
  });
});

describe("sessionsWithoutHash", () => {
  test("counts only the sign-ins that have no hash", async () => {
    // Stored rows can be older than the schema, so this one checks none.
    const t = convexTest(
      defineSchema(schema.tables, { schemaValidation: false }),
      modules,
    );
    rateLimiterComponent.register(t);
    const { id } = await person(t, "owner");
    const count = () => t.query(internal.auth.sessionsWithoutHash, {});
    expect(await count()).toBe(0);
    const old = { token: "old", userId: id, expiresAt: 0, createdAt: 0 };
    await t.run(async (ctx) => {
      await ctx.db.insert("adminSessions", old as never);
      await ctx.db.insert("adminSessions", old as never);
    });
    expect(await count()).toBe(2);
  });
});

describe("issuePasswordReset (the only escape hatch)", () => {
  test("clears passwordSetAt, kills every session, and mints a usable fresh token", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const first = await t.mutation(internal.auth.issueSetupToken, { userId });
    await t.mutation(api.auth.setPassword, {
      token: first,
      password: GOOD_PASSWORD,
    });
    // Two live sessions from two logins.
    const a = await t.mutation(api.auth.login, {
      email: EMAIL,
      password: GOOD_PASSWORD,
    });
    const b = await t.mutation(api.auth.login, {
      email: EMAIL,
      password: GOOD_PASSWORD,
    });
    expect(a.ok && b.ok).toBe(true);
    const oldHash = await t.run(
      async (ctx) => (await ctx.db.get(userId))!.passwordHash,
    );

    const fresh = await t.mutation(internal.auth.issuePasswordReset, {
      userId,
    });
    expect(fresh).toMatch(/^[0-9a-f]{64}$/);
    expect(fresh).not.toBe(first);

    // Both sessions are gone.
    const sessions = await t.run(async (ctx) =>
      ctx.db.query("adminSessions").collect(),
    );
    expect(sessions).toHaveLength(0);
    for (const tok of [a.token as string, b.token as string]) {
      await expectThrows(
        t.run(async (ctx) => requireSession(ctx, tok)),
        "Not signed in",
      );
    }

    // passwordSetAt cleared, so the fresh link works.
    const user = await t.run(async (ctx) => ctx.db.get(userId));
    expect(user!.passwordSetAt).toBeUndefined();

    const NEW_PASSWORD = "a brand new passphrase";
    await t.mutation(api.auth.setPassword, {
      token: fresh,
      password: NEW_PASSWORD,
    });
    const after = await t.run(async (ctx) => ctx.db.get(userId));
    expect(after!.passwordHash).not.toBe(oldHash);
    const relogin = await t.mutation(api.auth.login, {
      email: EMAIL,
      password: NEW_PASSWORD,
    });
    expect(relogin.ok).toBe(true);
    expect(relogin.token).toMatch(/^[0-9a-f]{64}$/);
    // The old password no longer works.
    await expectLoginFailure(
      t.mutation(api.auth.login, { email: EMAIL, password: GOOD_PASSWORD }),
      "Email or password is incorrect.",
    );
  });

  test("the old password stops working immediately, before any new one is set", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const first = await t.mutation(internal.auth.issueSetupToken, { userId });
    await t.mutation(api.auth.setPassword, {
      token: first,
      password: GOOD_PASSWORD,
    });
    await t.mutation(internal.auth.issuePasswordReset, { userId });

    await expectLoginFailure(
      t.mutation(api.auth.login, { email: EMAIL, password: GOOD_PASSWORD }),
      "Email or password is incorrect.",
    );
    const sessions = await t.run(async (ctx) =>
      ctx.db.query("adminSessions").collect(),
    );
    expect(sessions).toHaveLength(0);
  });

  test("wipes the stored credential, not just passwordSetAt", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const first = await t.mutation(internal.auth.issueSetupToken, { userId });
    await t.mutation(api.auth.setPassword, {
      token: first,
      password: GOOD_PASSWORD,
    });
    await t.mutation(internal.auth.issuePasswordReset, { userId });

    const user = await t.run(async (ctx) => ctx.db.get(userId));
    expect(user!.passwordHash).toBeUndefined();
    expect(user!.passwordSalt).toBeUndefined();
    expect(user!.passwordSetAt).toBeUndefined();
  });

  test("login denies when passwordSetAt is unset, even if a valid hash and salt remain", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const first = await t.mutation(internal.auth.issueSetupToken, { userId });
    await t.mutation(api.auth.setPassword, {
      token: first,
      password: GOOD_PASSWORD,
    });
    // Simulate a credential left behind (e.g. a reset from before the hash was
    // wiped): hash and salt intact, passwordSetAt cleared.
    await t.run(async (ctx) => {
      await ctx.db.patch(userId, { passwordSetAt: undefined });
    });

    await expectLoginFailure(
      t.mutation(api.auth.login, { email: EMAIL, password: GOOD_PASSWORD }),
      "Email or password is incorrect.",
    );
    const sessions = await t.run(async (ctx) =>
      ctx.db.query("adminSessions").collect(),
    );
    expect(sessions).toHaveLength(0);
  });

  test("the superseded setup link cannot be used after a reset", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const first = await t.mutation(internal.auth.issueSetupToken, { userId });
    await t.mutation(api.auth.setPassword, {
      token: first,
      password: GOOD_PASSWORD,
    });
    await t.mutation(internal.auth.issuePasswordReset, { userId });
    // `first` was burned when it was used; a reset must not resurrect it.
    await expectThrows(
      t.mutation(api.auth.setPassword, {
        token: first,
        password: "yet another passphrase",
      }),
      "invalid",
    );
  });
});

describe("login rate limiting", () => {
  test("the 11th login attempt for one email is blocked, and the block is per-email", async () => {
    stopClock();
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const setupToken = await t.mutation(internal.auth.issueSetupToken, {
      userId,
    });
    await t.mutation(api.auth.setPassword, {
      token: setupToken,
      password: GOOD_PASSWORD,
    });

    // 10 wrong-password attempts are allowed through to the password check.
    for (let i = 0; i < 10; i++) {
      await expectLoginFailure(
        t.mutation(api.auth.login, { email: EMAIL, password: "wrong guess 1" }),
        "Email or password is incorrect.",
      );
    }
    // The 11th is refused by the limiter — even with the CORRECT password,
    // which proves the limit runs before the credential check.
    await expectLoginFailure(
      t.mutation(api.auth.login, { email: EMAIL, password: GOOD_PASSWORD }),
      "Too many",
    );

    // A different email is unaffected: it still reaches the credential check.
    await expectLoginFailure(
      t.mutation(api.auth.login, {
        email: "someone.else@example.com",
        password: GOOD_PASSWORD,
      }),
      "Email or password is incorrect.",
    );
  });
});

describe("failed login attempts are actually counted", () => {
  test("a wrong-password attempt persists limiter state instead of rolling back", async () => {
    stopClock();
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const st = await t.mutation(internal.auth.issueSetupToken, { userId });
    await t.mutation(api.auth.setPassword, {
      token: st,
      password: GOOD_PASSWORD,
    });

    // Nine failures, then a tenth attempt with the CORRECT password. If the
    // failures had rolled back the limiter (which a throwing mutation does),
    // there would still be full budget left; instead only one slot remains,
    // so the eleventh call is refused.
    for (let i = 0; i < 9; i++) {
      await expectLoginFailure(
        t.mutation(api.auth.login, { email: EMAIL, password: "bad guess xyz" }),
        "Email or password is incorrect.",
      );
    }
    const tenth = await t.mutation(api.auth.login, {
      email: EMAIL,
      password: GOOD_PASSWORD,
    });
    expect(tenth.ok).toBe(true);

    await expectLoginFailure(
      t.mutation(api.auth.login, { email: EMAIL, password: GOOD_PASSWORD }),
      "Too many",
    );
  });
});

describe("audit log for links and passwords", () => {
  const audits = (t: ReturnType<typeof setup>) =>
    t.run(async (ctx) => ctx.db.query("auditLog").collect());

  test("a setup link from the CLI is audited with no actor", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    await t.mutation(internal.auth.issueSetupToken, { userId });
    const row = (await audits(t)).find((a) => a.action === "user.invite.send");
    expect(row).toMatchObject({ targetId: userId });
    expect(row?.actorId).toBeUndefined();
  });

  test("setting a password from a link is audited as that person, with the link's purpose", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const link = await t.mutation(internal.auth.issueSetupToken, { userId });
    await t.mutation(api.auth.setPassword, {
      token: link,
      password: GOOD_PASSWORD,
    });
    const row = (await audits(t)).find((a) => a.action === "user.password.set");
    expect(row).toMatchObject({
      actorId: userId,
      targetId: userId,
      after: { purpose: "invite", status: "active" },
    });
  });

  test("a reset from the CLI is audited with no actor", async () => {
    const t = setup();
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email: EMAIL,
    });
    const link = await t.mutation(internal.auth.issueSetupToken, { userId });
    await t.mutation(api.auth.setPassword, {
      token: link,
      password: GOOD_PASSWORD,
    });
    await t.mutation(internal.auth.issuePasswordReset, { userId });
    const row = (await audits(t)).find((a) => a.action === "user.reset.send");
    expect(row).toMatchObject({ targetId: userId });
    expect(row?.actorId).toBeUndefined();
  });
});
