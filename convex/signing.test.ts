import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { sha256Hex } from "./auth";
import { ARGS_REFUSED } from "./lib/server";
import { passwordCheckedAt, signingIsOn } from "./lib/signing";
import { person, setup } from "./testing.setup";

const MINUTE = 60 * 1000;
const START = Date.UTC(2027, 2, 15, 16);
/** What `person` gives everyone. */
const PASSWORD = "a-long-enough-password";
const WRONG = "not-the-right-password";
const EMAIL = "employee@example.com";
const incorrect = { ok: false, error: "That password is incorrect." };
const tooMany = {
  ok: false,
  error: "Too many password tries. Try again later.",
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  // The limiter's first window starts at a random moment in the last 15
  // minutes. This makes it start now, so that it can't end during a test.
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** An employee who set a password and signed in, a minute ago. */
async function start() {
  const t = setup();
  const { id, token } = await person(t, "employee");
  vi.setSystemTime(START + MINUTE);
  const checks = () => t.run((ctx) => ctx.db.query("signChecks").collect());
  const sessions = () =>
    t.run((ctx) => ctx.db.query("adminSessions").collect());
  const [session] = await sessions();
  if (!session) throw new Error("not signed in");
  return {
    ...{ t, id, token, session, sessions, checks },
    confirm: (password = PASSWORD, from = token) =>
      t.mutation(api.signing.confirmPassword, { token: from, password }),
    login: (password = PASSWORD) =>
      t.mutation(api.auth.login, { email: EMAIL, password }),
    checkedAt: (userId = id, on = session) =>
      t.run(async (ctx) => {
        const user = await ctx.db.get(userId);
        return user && (await passwordCheckedAt(ctx, user, on));
      }),
  };
}

test("the right password adds one row, with no secret in it, and changes nothing else", async () => {
  const { t, id, session, checks, confirm } = await start();
  const methods = ["debug", "error", "info", "log", "trace", "warn"] as const;
  const logs = methods.map((name) => vi.spyOn(console, name));
  const audit = () => t.run((ctx) => ctx.db.query("auditLog").collect());
  const settings = () => t.run((ctx) => ctx.db.query("signSettings").collect());
  const before = await audit();
  vi.setSystemTime(START + 2 * MINUTE);
  expect(await confirm()).toEqual({ ok: true });
  expect(await checks()).toEqual([
    {
      _id: expect.any(String),
      _creationTime: expect.any(Number),
      userId: id,
      sessionId: session._id,
      checkedAt: START + 2 * MINUTE,
    },
  ]);
  expect(await audit()).toEqual(before);
  // Signing had no settings, and is still off. It works with them too.
  expect(await settings()).toEqual([]);
  const off = { signingOn: false, updatedBy: id, updatedAt: START };
  await t.run((ctx) => ctx.db.insert("signSettings", off));
  expect(await confirm()).toEqual({ ok: true });
  expect(await t.run((ctx) => signingIsOn(ctx))).toBe(false);
  // Nor is a wrong password logged or audited, also with no tries left.
  for (const answer of [incorrect, incorrect, incorrect, tooMany]) {
    expect(await confirm(WRONG)).toEqual(answer);
  }
  expect(await audit()).toEqual(before);
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

test("a check counts for that session only", async () => {
  const { t, id, confirm, login, checkedAt, sessions } = await start();
  const other = await person(t, "hr");
  await login();
  // After both passwords were set, so that only the session can matter.
  vi.setSystemTime(START + 2 * MINUTE);
  await confirm();
  const [mine, theirs, second] = await sessions();
  const people = [mine, theirs, second].map((row) => row?.userId);
  expect(people).toEqual([id, other.id, id]);
  expect(await checkedAt(id, mine)).toBe(START + 2 * MINUTE);
  expect(await checkedAt(id, second)).toBeNull();
  expect(await checkedAt(other.id, theirs)).toBeNull();
  // One person's session with another person's account.
  expect(await checkedAt(id, theirs)).toBeNull();
  expect(await checkedAt(other.id, mine)).toBeNull();
});

test("a check counts for exactly 10 minutes, and a wrong password doesn't end it", async () => {
  const { confirm, checkedAt, checks } = await start();
  expect(await confirm(WRONG)).toEqual(incorrect);
  expect(await checks()).toEqual([]);
  expect(await checkedAt()).toBeNull();
  await confirm();
  await confirm(WRONG);
  const [first] = await checks();
  const at = first?.checkedAt ?? 0;
  vi.setSystemTime(at + 10 * MINUTE);
  expect(await checkedAt()).toBe(at);
  vi.setSystemTime(at + 10 * MINUTE + 1);
  expect(await checkedAt()).toBeNull();
  // A new check leaves the old row as it was.
  await confirm();
  const rows = await checks();
  expect(rows).toEqual([first, expect.anything()]);
  expect(await checkedAt()).toBe(rows[1]?.checkedAt);
});

test.each([
  { set: "just before the check", after: -1, counts: true },
  { set: "at the same moment", after: 0, counts: false },
  { set: "after the check", after: 1, counts: false },
])("a password set $set: counts is $counts", async ({ after, counts }) => {
  const { t, id, confirm, checks, checkedAt } = await start();
  await confirm();
  const at = (await checks())[0]?.checkedAt ?? 0;
  await t.run((ctx) => ctx.db.patch(id, { passwordSetAt: at + after }));
  expect(await checkedAt()).toBe(counts ? at : null);
});

type Start = Awaited<ReturnType<typeof start>>;

/** Uses up what sign-in has left: `person` took 1 of the 10 tries. */
async function useUpSignIn({ login }: Start, left = 9) {
  for (let i = 0; i < left; i++) {
    expect((await login(WRONG)).error).toBe("Email or password is incorrect.");
  }
  expect((await login()).error).toMatch("Too many sign-in attempts.");
}

/** Holds that exactly 5 tries are left: the right password is refused after. */
async function useUpAll5({ confirm }: Start, from?: string) {
  for (let i = 0; i < 5; i++) {
    expect(await confirm(WRONG, from)).toEqual(incorrect);
  }
  expect(await confirm(PASSWORD, from)).toEqual(tooMany);
}

test("using up sign-in's tries doesn't stop a signed-in person, or cost them one", async () => {
  const s = await start();
  await useUpSignIn(s);
  expect(await s.confirm()).toEqual({ ok: true });
  for (let i = 0; i < 4; i++) {
    expect(await s.confirm(WRONG)).toEqual(incorrect);
  }
  expect(await s.confirm()).toEqual(tooMany);
});

test("tries here cost none at sign-in, also when refused", async () => {
  const s = await start();
  await useUpAll5(s);
  await useUpSignIn(s);
});

test("5 tries for a person, in all their sessions and whatever their email", async () => {
  const s = await start();
  const { t, id, confirm, login, checks } = s;
  const other = await person(t, "hr");
  await useUpAll5(s);
  // Signing in again works, and gives no new tries.
  const { token: second = "" } = await login();
  expect(await confirm(PASSWORD, second)).toEqual(tooMany);
  await t.run((ctx) => ctx.db.patch(id, { email: "renamed@example.com" }));
  expect(await confirm()).toEqual(tooMany);
  expect(await checks()).toEqual([]);
  expect(await confirm(PASSWORD, other.token)).toEqual({ ok: true });
});

test("a right password counts, and clears neither count", async () => {
  const s = await start();
  for (let i = 0; i < 8; i++) await s.login(WRONG);
  for (const password of [WRONG, WRONG, PASSWORD, WRONG, PASSWORD]) {
    const right = password === PASSWORD;
    expect(await s.confirm(password)).toEqual(right ? { ok: true } : incorrect);
  }
  expect(await s.confirm()).toEqual(tooMany);
  await useUpSignIn(s, 1);
});

test("of 30 tries at once, 5 get as far as the password", async () => {
  const { confirm } = await start();
  const hashing = vi.spyOn(crypto.subtle, "deriveBits");
  const all = await Promise.all(Array.from({ length: 30 }, () => confirm()));
  expect(all.filter(({ ok }) => ok)).toHaveLength(5);
  expect(all.filter(({ error }) => error === tooMany.error)).toHaveLength(25);
  expect(hashing).toHaveBeenCalledTimes(5);
});

test("it opens again after 15 minutes, and saves up no tries", async () => {
  const s = await start();
  const first = Date.now();
  await useUpAll5(s);
  vi.setSystemTime(first + 14 * MINUTE);
  expect(await s.confirm()).toEqual(tooMany);
  vi.setSystemTime(first + 16 * MINUTE);
  expect(await s.confirm()).toEqual({ ok: true });
  // Several windows later, most of them unused.
  vi.setSystemTime(first + 100 * MINUTE);
  await useUpAll5(s);
});

test("a person, email or session sent by the browser is refused", async () => {
  const { t, id, token, session, checks } = await start();
  const extras = { email: EMAIL, userId: id, sessionId: session._id };
  for (const [name, value] of Object.entries(extras)) {
    const args = { token, password: PASSWORD, [name]: value };
    const sent = t.mutation(api.signing.confirmPassword, args);
    await expect(sent, name).rejects.toThrow(ARGS_REFUSED);
  }
  expect(await checks()).toEqual([]);
});

test.each<[string, (s: Start) => unknown]>([
  ["signed out", (s) => s.t.mutation(api.auth.logout, { token: s.token })],
  ["session ran out", (s) => vi.setSystemTime(s.session.expiresAt)],
  [
    "deactivated, even with a session left",
    ({ t, id }) => t.run((ctx) => ctx.db.patch(id, { status: "deactivated" })),
  ],
  [
    "password was reset",
    ({ t, id: userId }) =>
      t.mutation(internal.auth.issuePasswordReset, { userId }),
  ],
])("%s: refused, and nothing is saved or counted", async (_, before) => {
  const s = await start();
  await before(s);
  for (const password of [PASSWORD, WRONG]) {
    await expect(s.confirm(password)).rejects.toThrow("Not signed in.");
  }
  expect(await s.checks()).toEqual([]);
  // Let back in, they have all their tries.
  const tokenHash = await sha256Hex("back in");
  await s.t.run(async (ctx) => {
    await ctx.db.patch(s.id, { status: "active" });
    const [createdAt, expiresAt] = [Date.now(), Date.now() + MINUTE];
    const row = { tokenHash, userId: s.id, createdAt, expiresAt };
    await ctx.db.insert("adminSessions", row);
  });
  await useUpAll5(s, "back in");
});

test("no code changes or removes a check", () => {
  const sources = import.meta.glob<string>(
    ["./**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}", "!./**/*.test.{ts,tsx}"],
    { query: "?raw", import: "default", eager: true },
  );
  const naming = Object.keys(sources).filter((file) =>
    sources[file]?.includes("signChecks"),
  );
  // lib/signing.test.ts holds that lib/signing.ts only adds consent wording and
  // signatures.
  const allowed = ["./lib/signing.ts", "./schema.ts", "./signing.ts"];
  expect(naming.sort()).toEqual(allowed);
  expect(sources["./signing.ts"]).not.toMatch(/\b(patch|replace|delete)\b/);
});
