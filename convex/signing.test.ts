import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { passwordCheckedAt, signingIsOn } from "./lib/signing";
import { person, setup } from "./testing.setup";

const MINUTE = 60 * 1000;
const START = Date.UTC(2027, 2, 15, 16);
/** What `person` gives everyone. */
const PASSWORD = "a-long-enough-password";
const WRONG = "not-the-right-password";
const EMAIL = "employee@example.com";
const incorrect = { ok: false, error: "That password is incorrect." };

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
    confirm: (password = PASSWORD) =>
      t.mutation(api.signing.confirmPassword, { token, password }),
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

// `person` signed in once, so 9 of the 10 tries are left.
test.each([
  { place: "here", here: 9 },
  { place: "at sign-in", here: 0 },
  { place: "in both places", here: 4 },
])("9 wrong tries $place use up one limit for both", async ({ here }) => {
  const { confirm, login, checks } = await start();
  for (let i = 0; i < 9; i++) {
    const { error } = await (i < here ? confirm(WRONG) : login(WRONG));
    expect(error).toMatch(/password is incorrect\.$/);
  }
  // Now the right one is refused too.
  const error = "Too many password tries. Try again later.";
  expect(await confirm()).toEqual({ ok: false, error });
  expect((await login()).error).toMatch("Too many sign-in attempts.");
  expect(await checks()).toEqual([]);
});

test("a person, email or session sent by the browser is refused", async () => {
  const { t, id, token, session, checks } = await start();
  const extras = { email: EMAIL, userId: id, sessionId: session._id };
  for (const [name, value] of Object.entries(extras)) {
    const args = { token, password: PASSWORD, [name]: value };
    const sent = t.mutation(api.signing.confirmPassword, args);
    await expect(sent, name).rejects.toThrow(`Unexpected field \`${name}\``);
  }
  expect(await checks()).toEqual([]);
});

type Start = Awaited<ReturnType<typeof start>>;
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
])("%s: refused, and nothing is saved", async (_, before) => {
  const s = await start();
  await before(s);
  await expect(s.confirm()).rejects.toThrow("Not signed in.");
  expect(await s.checks()).toEqual([]);
});

test("no code changes or removes a check", () => {
  const sources = import.meta.glob<string>(
    ["./**/*.{ts,tsx,js}", "!./**/*.test.{ts,tsx}"],
    { query: "?raw", import: "default", eager: true },
  );
  const naming = Object.keys(sources).filter((file) =>
    sources[file]?.includes("signChecks"),
  );
  // lib/signing.test.ts holds that lib/signing.ts writes nothing at all.
  const allowed = ["./lib/signing.ts", "./schema.ts", "./signing.ts"];
  expect(naming.sort()).toEqual(allowed);
  expect(sources["./signing.ts"]).not.toMatch(/\b(patch|replace|delete)\b/);
});
