import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { recheckPassword, sha256Hex } from "./auth";
import { ARGS_REFUSED } from "./lib/server";
import { passwordCheckedAt } from "./lib/signing";
import * as signing from "./signing";
import { argsOf, person, setup, type T } from "./testing.setup";

// As it will be once open tasks lock the console, for everybody in this file.
vi.mock("./lib/access", async (original) => ({
  ...(await original<typeof import("./lib/access")>()),
  requireSession: async () => {
    throw new Error("Locked.");
  },
  requireAccess: async () => {
    throw new Error("Locked.");
  },
}));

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

const never = (): never => {
  throw new Error("a row is missing");
};

/** An employee who set a password, signed in and opened a made-up document, a
 * minute ago. */
async function start() {
  const t = setup();
  const { id, token } = await person(t, "employee");
  const { release, taskId } = await openedDocument(t, id);
  vi.setSystemTime(START + MINUTE);
  const checks = () => t.run((ctx) => ctx.db.query("signChecks").collect());
  const sessions = () =>
    t.run((ctx) => ctx.db.query("adminSessions").collect());
  const [session] = await sessions();
  if (!session) throw new Error("not signed in");
  const { assignmentId } = release;
  return {
    ...{ t, id, token, session, sessions, checks },
    ...{ release, assignmentId, taskId },
    confirm: (password = PASSWORD, from = token) =>
      t.mutation(api.signing.confirmPassword, { token: from, password }),
    confirmDocument: (password = PASSWORD) =>
      t.mutation(api.signing.confirmPassword, {
        ...{ token, password, assignmentId },
      }),
    login: (password = PASSWORD) =>
      t.mutation(api.auth.login, { email: EMAIL, password }),
    checkedAt: (userId = id, on = session) =>
      t.run(async (ctx) => {
        const user = await ctx.db.get(userId);
        const opened = { ...release, sessionId: on._id };
        return user && (await passwordCheckedAt(ctx, user, opened));
      }),
  };
}

/** Gives them a document to sign, released to their session just now. */
const openedDocument = (t: T, userId: Id<"adminUsers">) =>
  t.run(async (ctx) => {
    const [title, now] = ["Example paper", Date.now()];
    const by = { createdBy: userId, title };
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ ...by, kind: "sign", audience: "both", active: true },
      updatedAt: now,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...{ ...by, taskId, number: 1, bucket: "signing", createdAt: now },
      file: { key: "example-key", sha256: "a".repeat(64), bytes: 1 },
    });
    const assignmentId = await ctx.db.insert("onboardingAssignments", {
      ...{ userId, taskId, versionId, kind: "sign", order: 0, state: "open" },
      ...{ assignedBy: userId, assignedAt: now },
    });
    const session = await ctx.db.query("adminSessions").first();
    const opened = { userId, assignmentId, versionId, releasedAt: now };
    const row = { ...opened, sessionId: session?._id ?? never() };
    const release = await ctx.db.get(await ctx.db.insert("signOpens", row));
    return { taskId, release: release ?? never() };
  });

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
  // It needs no row for a switch, and works with W-9s off too.
  expect(await settings()).toEqual([]);
  const off = { w9On: false, updatedBy: id, updatedAt: START };
  await t.run((ctx) => ctx.db.insert("signSettings", off));
  expect(await confirm()).toEqual({ ok: true });
  // Nor is a wrong password logged or audited, also with no tries left.
  for (let i = 0; i < 5; i++) {
    expect(await confirm(WRONG)).toEqual(incorrect);
  }
  expect(await confirm(WRONG)).toEqual(tooMany);
  expect(await audit()).toEqual(before);
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

test("for a document, also while locked: the row holds the assignment and its newest release", async () => {
  const { t, id, release, checks, confirmDocument } = await start();
  const { _id, _creationTime, ...opened } = release;
  const again = (releasedAt: number) =>
    t.run((ctx) => ctx.db.insert("signOpens", { ...opened, releasedAt }));
  // Two in the same millisecond, then one from before and one from later on.
  await again(Date.now());
  const releaseId = await again(Date.now());
  await again(START - MINUTE);
  await again(START + 5 * MINUTE);
  expect(await confirmDocument()).toEqual({ ok: true });
  const { assignmentId, sessionId } = release;
  expect(await checks()).toEqual([
    {
      ...{ _id: expect.any(String), _creationTime: expect.any(Number) },
      ...{ userId: id, sessionId, assignmentId, releaseId },
      checkedAt: expect.any(Number),
    },
  ]);
});

test("a check for a document: each try is counted before its password is compared", async () => {
  const { t, id, token, assignmentId, checks } = await start();
  const config = {
    kind: "fixed window",
    rate: 20,
    period: 15 * MINUTE,
  } as const;
  const total = { name: "passwordRecheckTotal", key: id, config };
  const left: number[] = [];
  await t.run(async (ctx) => {
    const compare = crypto.subtle.deriveBits.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "deriveBits").mockImplementation(
      async (...args) => {
        const { getValue } = components.rateLimiter.lib;
        left.push((await ctx.runQuery(getValue, total)).value);
        return await compare(...args);
      },
    );
    for (const password of [PASSWORD, WRONG, PASSWORD]) {
      const args = { token, password, assignmentId };
      await ctx.runMutation(api.signing.confirmPassword, args);
    }
  });
  expect(left).toEqual([19, 18, 17]);
  expect(await checks()).toHaveLength(2);
});

test("20 checks in all, with and without a document", async () => {
  const s = await start();
  for (let i = 0; i < 10; i++) {
    expect(await s.confirm()).toEqual({ ok: true });
    expect(await s.confirmDocument()).toEqual({ ok: true });
  }
  await refused(s);
  await refused({ ...s, confirm: s.confirmDocument });
});

test("an assignment ID that isn't one is refused, and nothing is saved", async () => {
  const { t, id, token, checks, confirmDocument } = await start();
  for (const assignmentId of [id, "", "made up", null]) {
    const bad = { assignmentId: assignmentId as never };
    const args = { token, password: PASSWORD, ...bad };
    const sent = t.mutation(api.signing.confirmPassword, args);
    await expect(sent, String(assignmentId)).rejects.toThrow(ARGS_REFUSED);
  }
  expect(await checks()).toEqual([]);
  expect(await confirmDocument()).toEqual({ ok: true });
});

type Change = (s: Start, db: MutationCtx["db"]) => Promise<unknown>;
const notOpen = "That task is not open for you.";
const notMeant =
  "This document isn't meant for your work type. The owner can close this task.";
const notOpened = "Open the document first.";

/** The document is refused with the right and a wrong password: nothing
 * compared or saved. */
async function documentRefused(s: Start, refusal: string) {
  const hashing = vi.spyOn(crypto.subtle, "deriveBits");
  // Without what a second person's sign-in in the same test added.
  hashing.mockClear();
  for (const password of [PASSWORD, WRONG]) {
    await expect(s.confirmDocument(password)).rejects.toMatchObject({
      data: refusal,
    });
  }
  expect(hashing).not.toHaveBeenCalled();
  expect(await s.checks()).toEqual([]);
}

test.each<[string, string, Change]>([
  ["is gone", notOpen, (s, db) => db.delete(s.assignmentId)],
  [
    "is somebody else's",
    notOpen,
    async ({ id, assignmentId }, db) => {
      const { _id, _creationTime, ...row } = (await db.get(id)) ?? never();
      const userId = await db.insert("adminUsers", {
        ...row,
        email: "b@example.com",
      });
      await db.patch(assignmentId, { userId });
    },
  ],
  [
    "is finished",
    notOpen,
    (s, db) => db.patch(s.assignmentId, { state: "done" }),
  ],
  [
    "isn't one to sign",
    notOpen,
    (s, db) => db.patch(s.assignmentId, { kind: "acknowledge" }),
  ],
  [
    "is for another work type",
    notMeant,
    async (s, db) => {
      await db.patch(s.id, { workType: "employee" });
      await db.patch(s.taskId, { audience: "contractor" });
    },
  ],
  [
    "needs a work type, and none is set",
    notMeant,
    (s, db) => db.patch(s.taskId, { audience: "employee" }),
  ],
  ["was never opened", notOpened, (s, db) => db.delete(s.release._id)],
  [
    "was opened in another session only",
    notOpened,
    async (s, db) => {
      const { userId, createdAt, expiresAt } = s.session;
      const row = { userId, createdAt, expiresAt, tokenHash: "another" };
      const sessionId = await db.insert("adminSessions", row);
      await db.patch(s.release._id, { sessionId });
    },
  ],
  [
    "is of another edition than the one opened",
    notOpened,
    async (s, db) => {
      const { _id, _creationTime, ...row } =
        (await db.get(s.release.versionId)) ?? never();
      const versionId = await db.insert("onboardingVersions", row);
      await db.patch(s.assignmentId, { versionId });
    },
  ],
  [
    "was opened later than now",
    notOpened,
    (s, db) => db.patch(s.release._id, { releasedAt: START + 5 * MINUTE }),
  ],
])(
  "a document that %s: refused, nothing compared, counted or saved",
  async (_, refusal, change) => {
    const s = await start();
    await s.t.run((ctx) => change(s, ctx.db));
    await documentRefused(s, refusal);
    await useUpBoth(s);
  },
);

test("a document for contractors: somebody with no work type can give their password for it, but not an owner or developer", async () => {
  const { t, id, taskId, checks, confirmDocument } = await start();
  await t.run((ctx) => ctx.db.patch(taskId, { audience: "contractor" }));
  const user = await t.run((ctx) => ctx.db.get(id));
  expect(user?.workType).toBeUndefined();
  expect(await confirmDocument()).toEqual({ ok: true });
  expect(await checks()).toHaveLength(1);
  const withRole = async (role: "owner" | "developer") => {
    const s = await start();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.id, { role });
      await ctx.db.patch(s.taskId, { audience: "contractor" });
    });
    return s;
  };
  const notSet = "Your work type isn't set yet. A developer can set it.";
  const owner = await withRole("owner");
  await documentRefused(owner, notSet);
  await useUpBoth(owner);
  const developer = await withRole("developer");
  await documentRefused(developer, notSet);
  await useUpBoth(developer);
});

test.each<["owner" | "developer" | "hr", string]>([
  ["owner", "This document isn't meant for your work type."],
  ["developer", "This document isn't meant for your work type."],
  ["hr", notMeant],
])(
  "a document for another work type, given to somebody with the role %s: what the refusal says",
  async (role, refusal) => {
    const s = await start();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.id, { role, workType: "employee" });
      await ctx.db.patch(s.taskId, { audience: "contractor" });
    });
    await documentRefused(s, refusal);
  },
);

test("a check counts for that session only", async () => {
  const { t, id, confirmDocument, login, checkedAt, sessions } = await start();
  const other = await person(t, "hr");
  await login();
  // After both passwords were set, so that only the session can matter.
  vi.setSystemTime(START + 2 * MINUTE);
  await confirmDocument();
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
  const { confirmDocument: confirm, checkedAt, checks } = await start();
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
  const { t, id, confirmDocument, checks, checkedAt } = await start();
  await confirmDocument();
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

/** Holds that exactly 5 wrong tries are left: the right password is refused
 * after. */
async function useUpAll5({ confirm }: Start, from?: string) {
  for (let i = 0; i < 5; i++) {
    expect(await confirm(WRONG, from)).toEqual(incorrect);
  }
  expect(await confirm(PASSWORD, from)).toEqual(tooMany);
}

const right = (times: number) => Array<string>(times).fill(PASSWORD);
const wrong = (times: number) => Array<string>(times).fill(WRONG);

/** Gives the passwords one after another, and holds that each is compared. */
async function answered({ confirm }: Start, tries: string[], from?: string) {
  for (const password of tries) {
    const answer = password === PASSWORD ? { ok: true } : incorrect;
    expect(await confirm(password, from)).toEqual(answer);
  }
}

/** Holds that a right and a wrong password are refused, neither compared. */
async function refused({ confirm }: Start, from?: string) {
  const hashing = vi.spyOn(crypto.subtle, "deriveBits");
  const before = hashing.mock.calls.length;
  expect(await confirm(PASSWORD, from)).toEqual(tooMany);
  expect(await confirm(WRONG, from)).toEqual(tooMany);
  expect(hashing).toHaveBeenCalledTimes(before);
}

/** Holds that nothing was counted yet: 20 checks are left, 5 of them wrong. */
async function useUpBoth(s: Start, from?: string) {
  await answered(s, [...right(15), ...wrong(5)], from);
  await refused(s, from);
}

test("using up sign-in's tries doesn't stop a signed-in person, or cost them one", async () => {
  const s = await start();
  await useUpSignIn(s);
  await useUpBoth(s);
});

test("tries here cost none at sign-in, also when refused", async () => {
  const s = await start();
  await useUpBoth(s);
  await useUpSignIn(s);
});

test("5 wrong tries for a person, in all their sessions and whatever their email", async () => {
  const s = await start();
  const { t, id, confirm, confirmDocument, login, checks } = s;
  const other = await person(t, "hr");
  // With and without a document, it is the same 5.
  for (const give of [confirm, confirmDocument, confirm, confirmDocument]) {
    expect(await give(WRONG)).toEqual(incorrect);
  }
  expect(await confirmDocument(WRONG)).toEqual(incorrect);
  expect(await confirmDocument()).toEqual(tooMany);
  expect(await confirm()).toEqual(tooMany);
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
  await answered(s, [WRONG, WRONG, PASSWORD, WRONG, PASSWORD]);
  // Neither right one took a wrong try, or gave one back.
  await answered(s, wrong(2));
  expect(await s.confirm()).toEqual(tooMany);
  await useUpSignIn(s, 1);
});

test.each([
  ["3 right, then 5 wrong", [...right(3), ...wrong(5)]],
  ["4 wrong, 1 right, 1 wrong", [...wrong(4), PASSWORD, WRONG]],
  ["20 right", right(20)],
])("%s: all compared, and then none", async (_, tries) => {
  const s = await start();
  const hashing = vi.spyOn(crypto.subtle, "deriveBits");
  await answered(s, tries);
  expect(hashing).toHaveBeenCalledTimes(tries.length);
  await refused(s);
  // Only a right password leaves a row.
  const rights = tries.filter((password) => password === PASSWORD);
  expect(await s.checks()).toHaveLength(rights.length);
});

/** Sends them all at once. Gives how many got each answer, and how many
 * passwords were compared. */
async function atOnce({ confirm }: Start, tries: string[], from?: string) {
  const hashing = vi.spyOn(crypto.subtle, "deriveBits");
  const before = hashing.mock.calls.length;
  const all = await Promise.all(
    tries.map((password) => confirm(password, from)),
  );
  const got = (error?: string) => all.filter((a) => a.error === error).length;
  return {
    ok: got(),
    incorrect: got(incorrect.error),
    tooMany: got(tooMany.error),
    compared: hashing.mock.calls.length - before,
  };
}

test("of 30 tries at once, 5 wrong ones or 20 right ones are compared", async () => {
  const s = await start();
  const other = await person(s.t, "hr");
  expect(await atOnce(s, wrong(30))).toEqual({
    ok: 0,
    incorrect: 5,
    tooMany: 25,
    compared: 5,
  });
  expect(await atOnce(s, right(30), other.token)).toEqual({
    ok: 20,
    incorrect: 0,
    tooMany: 10,
    compared: 20,
  });
});

test("one wrong try left: right and wrong ones at once get one wrong answer", async () => {
  const s = await start();
  await answered(s, wrong(4));
  const mixed = Array.from({ length: 10 }, () => [PASSWORD, WRONG]).flat();
  const got = await atOnce(s, mixed);
  expect(got.incorrect).toBe(1);
  expect(got.ok).toBeGreaterThan(0);
  expect(got.compared).toBe(got.ok + 1);
  await refused(s);
});

test.each([
  ["right", [PASSWORD, WRONG]],
  ["wrong", [WRONG, PASSWORD]],
])(
  "one check left, %s one first: only one of 20 at once is compared",
  async (_, pair) => {
    const s = await start();
    await answered(s, right(19));
    const mixed = Array.from({ length: 10 }, () => pair).flat();
    const got = await atOnce(s, mixed);
    expect(got.ok + got.incorrect).toBe(1);
    expect(got).toMatchObject({ tooMany: 19, compared: 1 });
    await refused(s);
  },
);

test.each([
  ["5 wrong", [...right(3), ...wrong(5)]],
  ["20 in all", right(20)],
])("%s: for a person, not for a session or an email", async (_, tries) => {
  const s = await start();
  const { t, id, token, login } = s;
  const other = await person(t, "hr");
  const { token: second = "" } = await login();
  for (const [i, password] of tries.entries()) {
    await answered(s, [password], i % 2 ? token : second);
  }
  const { token: third = "" } = await login();
  await t.run((ctx) => ctx.db.patch(id, { email: "renamed@example.com" }));
  for (const from of [token, second, third]) await refused(s, from);
  await useUpBoth(s, other.token);
});

type Limit = "passwordRecheckTotal" | "passwordRecheck";
const configOf = (name: Limit) => {
  const rate = name === "passwordRecheck" ? 5 : 20;
  return { kind: "fixed window", rate, period: 15 * MINUTE } as const;
};

/** What is left of each limit, and since when its window runs. */
const counts = ({ t, id }: Start) =>
  t.run(async (ctx) => {
    const read = async (name: Limit) => {
      const args = { name, key: id, config: configOf(name) };
      const row = await ctx.runQuery(components.rateLimiter.lib.getValue, args);
      return { left: row.value, since: row.ts };
    };
    const all = await read("passwordRecheckTotal");
    return { all, wrong: await read("passwordRecheck") };
  });

/** Checks a password, and gives the counts it wrote, in order. */
const checkOnce = ({ t, id }: Start, password: string) =>
  t.run(async (ctx) => {
    const writes = vi.spyOn(ctx, "runMutation");
    const user = (await ctx.db.get(id)) ?? never();
    const { result } = await recheckPassword(ctx, user, password);
    const wrote = writes.mock.calls.map(([, args]) => args?.name);
    return { result, wrote };
  });
const both = ["passwordRecheckTotal", "passwordRecheck"];

/** Moves on a minute. The window for wrong tries then began 10 minutes ago, with
 * none used; the one for all checks only begins with the first check. */
async function startWrongWindowEarlier({ t, id }: Start) {
  const now = Date.now() + MINUTE;
  const name = "passwordRecheck";
  const config = { ...configOf(name), start: now - 10 * MINUTE };
  const args = { name, key: id, config, count: 0 };
  await t.mutation(components.rateLimiter.lib.rateLimit, args);
  vi.setSystemTime(now);
}

type Before = (s: Start) => Promise<unknown>;
type Each = { all: number; wrong: number };
test.each<[string, Before, minute: number, left: Each, since: Each]>([
  [
    "no count yet",
    async () => {},
    0,
    { all: 20, wrong: 5 },
    { all: 0, wrong: 0 },
  ],
  [
    "both counted before",
    (s) => answered(s, [PASSWORD, WRONG]),
    1,
    { all: 18, wrong: 4 },
    { all: 0, wrong: 0 },
  ],
  [
    "both windows just ended",
    (s) => answered(s, [PASSWORD, WRONG]),
    15,
    { all: 20, wrong: 5 },
    { all: 15, wrong: 15 },
  ],
  [
    "one window just ended",
    async (s) => {
      await startWrongWindowEarlier(s);
      await answered(s, [PASSWORD, WRONG]);
    },
    6,
    { all: 18, wrong: 5 },
    { all: 1, wrong: 6 },
  ],
])(
  "%s: a right and a wrong password write both counts, once and in the same order",
  async (_, before, minute, left, since) => {
    // Hours apart, because the clock of the test backend never goes back.
    for (const [hour, password, result, used] of [
      [1, PASSWORD, "right", 0],
      [2, WRONG, "wrong", 1],
    ] as const) {
      const s = await start();
      const first = START + hour * 60 * MINUTE;
      vi.setSystemTime(first);
      await before(s);
      vi.setSystemTime(first + minute * MINUTE);
      expect(await checkOnce(s, password)).toEqual({ result, wrote: both });
      expect(await counts(s)).toEqual({
        all: { left: left.all - 1, since: first + since.all * MINUTE },
        wrong: { left: left.wrong - used, since: first + since.wrong * MINUTE },
      });
    }
  },
);

test.each([0, 1, 4])(
  "with %i wrong tries used, a right password writes that count and leaves it as it was",
  async (used) => {
    const s = await start();
    await answered(s, wrong(used));
    const { wrote } = await checkOnce(s, PASSWORD);
    expect(wrote).toEqual(both);
    expect((await counts(s)).wrong.left).toBe(5 - used);
    await answered(s, wrong(5 - used));
    await refused(s);
  },
);

test.each([
  ["5 wrong", [PASSWORD, ...wrong(5)]],
  ["20 in all", right(20)],
])("%s: each writes both counts, and after that neither", async (_, tries) => {
  const s = await start();
  for (const password of tries) {
    expect((await checkOnce(s, password)).wrote).toEqual(both);
  }
  const before = await counts(s);
  for (const password of [PASSWORD, WRONG]) {
    const got = await checkOnce(s, password);
    expect(got).toEqual({ result: "limited", wrote: [] });
  }
  expect(await counts(s)).toEqual(before);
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

test("each limit opens when its own window ends, and a refusal uses up nothing", async () => {
  const s = await start();
  await startWrongWindowEarlier(s);
  const first = Date.now();
  const at = (minutes: number, ms = 0) =>
    vi.setSystemTime(first + minutes * MINUTE + ms);
  // The window for all checks starts now, the next for wrong ones in 5 minutes.
  await answered(s, right(1));
  at(5);
  await answered(s, wrong(5));
  at(15);
  for (let i = 0; i < 25; i++) await refused(s);
  at(20, -1);
  await refused(s);
  at(20);
  await answered(s, right(20));
  await refused(s);
  at(30, -1);
  await refused(s);
  at(30);
  await answered(s, wrong(5));
  await refused(s);
  // Many windows later, most of them unused.
  at(200);
  await useUpBoth(s);
});

type Step = [minute: number, tries: string[]];
test.each<{ full: string; steps: Step[]; opens: number }>([
  {
    full: "5",
    steps: [
      [0, right(3)],
      [5, wrong(5)],
    ],
    opens: 20,
  },
  {
    full: "20",
    steps: [
      [0, right(1)],
      [5, right(19)],
    ],
    opens: 15,
  },
  {
    full: "20, and the 5 for longer",
    steps: [
      [0, right(15)],
      [5, wrong(5)],
    ],
    opens: 20,
  },
  {
    full: "5, and the 20 for longer",
    steps: [
      [0, right(1)],
      [5, wrong(1)],
      [16, [...right(16), ...wrong(4)]],
    ],
    opens: 30,
  },
])(
  "at the limit of $full: it says when to try again",
  async ({ steps, opens }) => {
    const s = await start();
    await startWrongWindowEarlier(s);
    const first = Date.now();
    for (const [minute, tries] of steps) {
      vi.setSystemTime(first + minute * MINUTE);
      await answered(s, tries);
    }
    const again = await s.t.run(async (ctx) => {
      const user = await ctx.db.get(s.id);
      return user && (await recheckPassword(ctx, user, PASSWORD));
    });
    const retryAt = first + opens * MINUTE;
    expect(again).toEqual({ result: "limited", retryAt });
    vi.setSystemTime(retryAt - 1);
    await refused(s);
    vi.setSystemTime(retryAt);
    await answered(s, right(1));
  },
);

test("a person, email or session sent by the browser is refused", async () => {
  const { t, id, token, session, checks, release } = await start();
  const { _id: releaseId, versionId, releasedAt } = release;
  const extras = {
    ...{ email: EMAIL, userId: id, sessionId: session._id },
    ...{ releaseId, versionId, releasedAt, checkedAt: Date.now() },
  };
  for (const [name, value] of Object.entries(extras)) {
    const args = { token, password: PASSWORD, [name]: value };
    const sent = t.mutation(api.signing.confirmPassword, args);
    await expect(sent, name).rejects.toThrow(ARGS_REFUSED);
  }
  expect(await checks()).toEqual([]);
});

const notSignedIn: [string, (s: Start) => unknown][] = [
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
];

test.each(notSignedIn)(
  "%s: refused, and nothing is saved or counted",
  async (_, before) => {
    const s = await start();
    const user = await s.t.run((ctx) => ctx.db.get(s.id));
    if (!user) throw new Error("no account");
    await before(s);
    for (const password of [PASSWORD, WRONG]) {
      await expect(s.confirm(password)).rejects.toThrow("Not signed in.");
      const forDocument = s.confirmDocument(password);
      await expect(forDocument).rejects.toThrow("Not signed in.");
    }
    expect(await s.checks()).toEqual([]);
    // Let back in, they have all their tries.
    const tokenHash = await sha256Hex("back in");
    await s.t.run(async (ctx) => {
      await ctx.db.replace(s.id, user);
      const [createdAt, expiresAt] = [Date.now(), Date.now() + MINUTE];
      const row = { tokenHash, userId: s.id, createdAt, expiresAt };
      await ctx.db.insert("adminSessions", row);
    });
    await useUpBoth(s, "back in");
  },
);

test.each(notSignedIn)("%s: no consent wording", async (_, before) => {
  const s = await start();
  await before(s);
  const asked = s.t.query(api.signing.currentConsent, { token: s.token });
  await expect(asked).rejects.toThrow("Not signed in.");
});

// "Locked" is the mock at the top. The person does have an open task to sign.
test("the consent wording takes nothing but the session", async () => {
  const { t, id, token } = await start();
  expect(await t.query(api.signing.currentConsent, { token })).toEqual({
    version: "2",
    wording: expect.stringMatching(/^I agree to receive .* the company\.$/),
    sha256: "ccf86011f964dc0df9faf49238b989b4e4155bca0c93d1b3bbbd07bfd4452af6",
  });
  const extras = { version: "1", checked: true, sha256: "a", userId: id };
  for (const [name, value] of Object.entries(extras)) {
    const args = { token, [name]: value };
    const asked = t.query(api.signing.currentConsent, args);
    await expect(asked, name).rejects.toThrow(ARGS_REFUSED);
  }
});

test("saving a signature isn't public, takes no consent ID, mark, time or older record, and gives back three fields", () => {
  const found = Object.entries(signing).map(([name, fn]) => [
    name,
    "isPublic" in fn ? "public" : "isInternal" in fn && "internal",
  ]);
  expect(Object.fromEntries(found)).toEqual({
    confirmPassword: "public",
    currentConsent: "public",
    recordSignature: "internal",
  });
  const fn = signing.recordSignature as unknown as {
    exportArgs: () => string;
    exportReturns: () => string;
  };
  const fields = (json: string) => Object.keys(JSON.parse(json).value).sort();
  expect(fields(fn.exportReturns())).toEqual([
    "created",
    "recordId",
    "signedAt",
  ]);
  expect(fields(argsOf(fn))).toEqual([
    "act",
    "assignmentId",
    "consentSha256",
    "consentVersion",
    "shownSha256",
    "statementSha256",
    "storedSha256",
    "textsSha256",
    "token",
    "typedName",
  ]);
});

test("no code changes or removes a check", () => {
  const sources = import.meta.glob<string>(
    "./**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
    // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
    {
      query: "?raw",
      import: "default",
      eager: true,
      exhaustive: true,
    } as { query: "?raw"; import: "default"; eager: true },
  );
  // The file's own name says whether it is a test, not its folder's.
  const naming = Object.keys(sources).filter(
    (file) =>
      !/\.test\.tsx?$/.test(file) && sources[file]?.includes("signChecks"),
  );
  // lib/signing.test.ts holds that lib/signing.ts only adds consent wording and
  // signatures.
  expect(naming.sort()).toEqual([
    // Only a list of names, which lib/signing.test.ts holds too.
    "./lib/growOnly.ts",
    "./lib/signing.ts",
    "./schema.ts",
    "./signing.ts",
  ]);
  expect(sources["./signing.ts"]).not.toMatch(/\b(patch|replace|delete)\b/);
});
