import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import crons from "./crons";
import { MOST_EMAILS, TAKEN_FOR } from "./lateCopyEmails";
import { MAX_TRIES } from "./signedCopies";
import { setup } from "./testing.setup";

/** The email that says a signature still has no copy a day after signing. */

const sendMock = vi.hoisted(() => vi.fn());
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
    emails = { send: sendMock };
  },
}));

const SENT = { data: { id: "sent" }, error: null };
const REFUSED = { data: null, error: { statusCode: 429, message: "no" } };
/** What the SDK answers when the connection broke. */
const NO_ANSWER = { data: null, error: { statusCode: null, message: "lost" } };

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SIGNED = Date.UTC(2027, 2, 15, 16, 30);
const READER = "site@example.com";

/** Every line in the log, whichever way it got there. */
const log: unknown[][] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(SIGNED + DAY);
  sendMock.mockReset();
  sendMock.mockResolvedValue(SENT);
  vi.stubEnv("RESEND_API_KEY", "test-key-not-real");
  vi.stubEnv("RESEND_TEST_MODE", "false");
  log.length = 0;
  for (const way of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, way).mockImplementation((...line) => {
      log.push(line);
    });
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Job = Partial<Omit<Doc<"signCopyJobs">, "_id" | "_creationTime">>;
type User = Partial<Doc<"adminUsers">>;

/** Somebody who signed a made-up document, the site's Owner and the account the
 * setting names. */
async function start() {
  const t = setup();
  const account = (email: string, fields: User) =>
    t.run((ctx) =>
      ctx.db.insert("adminUsers", {
        ...{ email, status: "active", createdAt: SIGNED, ...fields },
      }),
    );
  const userId = await account("wanda@example.com", {
    ...{ role: "employee", name: "Wanda Example" },
  });
  const ownerId = await account("owner@example.com", { role: "owner" });
  const readerId = await account(READER, { role: "developer" });
  vi.stubEnv("ADMIN_OWNER_ID", ownerId);
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", readerId);
  const recordId = await t.run(async (ctx) => {
    const by = { createdBy: userId, title: "Example paper" };
    const sessionId = await ctx.db.insert("adminSessions", {
      ...{ userId, tokenHash: "made-up", createdAt: SIGNED },
      expiresAt: SIGNED + DAY,
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ ...by, kind: "sign", audience: "both", active: true },
      updatedAt: SIGNED,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...{ ...by, taskId, number: 1, bucket: "signing", createdAt: SIGNED },
      file: { key: "original", sha256: "0".repeat(64), bytes: 1 },
    });
    const assignmentId = await ctx.db.insert("onboardingAssignments", {
      ...{ userId, taskId, versionId, kind: "sign", order: 0 },
      ...{ assignedBy: userId, assignedAt: SIGNED, state: "done" },
    });
    return await ctx.db.insert("signRecords", {
      ...{ userId, assignmentId, versionId, sessionId, signedAt: SIGNED },
      ...{ schemaVersion: 1, accountEmail: "wanda@example.com" },
      ...{ typedName: "Wanda Example", sha256: "0".repeat(64) },
      ...{ act: "received", statement: "I got the example." },
      ...{ consentVersion: "v1", consentWording: "TEST consent" },
      ...{ releasedAt: SIGNED, passwordCheckedAt: SIGNED },
      ...{ sessionStartedAt: SIGNED, passwordSetAt: SIGNED },
      ...{ passwordSetFrom: null, linkSent: null, nameChanged: false },
      ...{ earlierPasswordOnRecord: false, nameDiffers: false },
    });
  });
  return {
    ...{ t, readerId, recordId },
    /** One more copy to make. */
    copy: (fields: Job = {}) =>
      t.run((ctx) =>
        ctx.db.insert("signCopyJobs", {
          ...{ recordId, queuedAt: SIGNED, tries: 5, ...fields },
        }),
      ),
    change: (id: Id<"signCopyJobs">, fields: Job) =>
      t.run((ctx) => ctx.db.patch(id, fields)),
    setReader: (fields: User) => t.run((ctx) => ctx.db.patch(readerId, fields)),
    row: (id: Id<"signCopyJobs">) => t.run((ctx) => ctx.db.get(id)),
    /** How many emails one run sends. */
    run: async () => {
      const before = sendMock.mock.calls.length;
      await t.action(internal.lateCopyEmails.send, {});
      return sendMock.mock.calls.length - before;
    },
  };
}
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("when", () => {
  test("not 23 hours and 59 minutes after signing, but after 24 hours, and only once", async () => {
    vi.setSystemTime(SIGNED + DAY - MINUTE);
    const { copy, run } = await start();
    await copy();
    expect(await run()).toBe(0);
    vi.setSystemTime(SIGNED + DAY);
    expect(await run()).toBe(1);
    later(HOUR);
    expect(await run()).toBe(0);
    later(30 * DAY);
    expect(await run()).toBe(0);
  });

  test.each<[string, Job]>([
    ["still tried", { tries: 5, startedAt: SIGNED, problem: "not made" }],
    ["waiting", { tries: 5, startedAt: SIGNED, waits: true }],
    ["stopped", { tries: MAX_TRIES, startedAt: SIGNED, problem: "too big" }],
    ["never begun", { tries: 0 }],
  ])("one that is %s, and its job stays as it was", async (_, fields) => {
    const { copy, row, run } = await start();
    const id = await copy(fields);
    const before = await row(id);
    expect(await run()).toBe(1);
    expect(await row(id)).toEqual(before);
  });

  test("not a copy that is there", async () => {
    const { copy, run } = await start();
    await copy({ doneAt: SIGNED + HOUR });
    await copy();
    expect(await run()).toBe(1);
  });

  test("not a copy that got ready just before sending", async () => {
    const { change, copy, run } = await start();
    await copy({ queuedAt: SIGNED - 1 });
    const second = await copy();
    sendMock.mockImplementationOnce(async () => {
      await change(second, { doneAt: Date.now() });
      return SENT;
    });
    expect(await run()).toBe(1);
  });
});

describe("again", () => {
  test.each([
    ["refused", () => Promise.resolve(REFUSED)],
    ["without a clear answer", () => Promise.resolve(NO_ANSWER)],
    ["cut off", () => Promise.reject(new Error("lost"))],
  ])("an email that was %s goes out an hour later", async (_, answer) => {
    const { copy, run } = await start();
    await copy();
    sendMock.mockImplementationOnce(answer);
    expect(await run()).toBe(1);
    later(HOUR);
    expect(await run()).toBe(1);
    later(HOUR);
    expect(await run()).toBe(0);
  });

  test("one that fails doesn't keep the next from going out", async () => {
    const { copy, run } = await start();
    await copy({ queuedAt: SIGNED - 1 });
    await copy();
    sendMock.mockResolvedValueOnce(REFUSED);
    expect(await run()).toBe(2);
    later(HOUR);
    expect(await run()).toBe(1);
  });

  test("two runs at once send one", async () => {
    const { copy, run, t } = await start();
    await copy();
    await Promise.all([
      t.action(internal.lateCopyEmails.send, {}),
      t.action(internal.lateCopyEmails.send, {}),
    ]);
    expect(sendMock).toHaveBeenCalledTimes(1);
    later(HOUR);
    expect(await run()).toBe(0);
  });

  test("a second run sends nothing while the first is still sending", async () => {
    const { copy, run, t } = await start();
    await copy();
    let second: number | undefined;
    sendMock.mockImplementationOnce(async () => {
      later(TAKEN_FOR - 1);
      second = await run();
      return SENT;
    });
    await t.action(internal.lateCopyEmails.send, {});
    expect(second).toBe(0);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});

describe("many", () => {
  test("six: five in the first run, one in the next", async () => {
    const { copy, run } = await start();
    for (let made = 0; made < 6; made++) await copy();
    expect(await run()).toBe(MOST_EMAILS);
    expect(MOST_EMAILS).toBe(5);
    later(HOUR);
    expect(await run()).toBe(1);
    later(HOUR);
    expect(await run()).toBe(0);
  });

  test("a new one beside a hundred stopped ones somebody was told about", async () => {
    const { copy, run, t } = await start();
    const stopped: Job = { tries: MAX_TRIES, problem: "too big" };
    for (let made = 0; made < 100; made++) {
      const jobId = await copy({ ...stopped, queuedAt: SIGNED - DAY });
      const takenAt = SIGNED;
      await t.run((ctx) =>
        ctx.db.insert("lateCopyEmails", { jobId, takenAt, sentAt: takenAt }),
      );
    }
    expect(await run()).toBe(0);
    await copy();
    expect(await run()).toBe(1);
  });

  test("a new one goes before five that fail each time", async () => {
    const { copy, run, t } = await start();
    for (let made = 0; made < 5; made++) await copy({ queuedAt: SIGNED - DAY });
    sendMock.mockResolvedValue(REFUSED);
    expect(await run()).toBe(5);
    const jobId = await copy();
    sendMock.mockResolvedValueOnce(SENT);
    later(HOUR);
    expect(await run()).toBe(5);
    const told = await t.run((ctx) => ctx.db.query("lateCopyEmails").collect());
    expect(told.filter((row) => row.sentAt).map((row) => row.jobId)).toEqual([
      jobId,
    ]);
  });
});

describe("who", () => {
  test("only the account in the setting, at the address it has then", async () => {
    const { copy, run, setReader } = await start();
    await copy();
    await setReader({ email: "moved@example.com" });
    expect(await run()).toBe(1);
    expect(sendMock.mock.calls[0]?.[0].to).toBe("moved@example.com");
  });

  test("in test mode, only Resend's test address", async () => {
    vi.stubEnv("RESEND_TEST_MODE", undefined);
    const { copy, run } = await start();
    await copy();
    expect(await run()).toBe(1);
    expect(sendMock.mock.calls[0]?.[0].to).toBe("delivered@resend.dev");
  });

  type Shop = Awaited<ReturnType<typeof start>>;
  const setting = (value: string | undefined) =>
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", value);
  test.each<[string, (shop: Shop) => unknown]>([
    ["no setting", () => setting(undefined)],
    ["a setting that is no ID", () => setting("nobody")],
    ["the Owner in the setting", () => setting(process.env.ADMIN_OWNER_ID)],
    ["an account that is off", (s) => s.setReader({ status: "deactivated" })],
    ["an account only invited", (s) => s.setReader({ status: "invited" })],
    ["another role", (s) => s.setReader({ role: "owner" })],
  ])(
    "nobody with %s, one line in the log, and later the right account",
    async (_, spoil) => {
      const shop = await start();
      await shop.copy();
      await shop.copy();
      await spoil(shop);
      expect(await shop.run()).toBe(0);
      expect(log).toEqual([
        [
          "ADMIN_SIGNING_DEVELOPER_ID names no active Developer. Nobody was told about a late signed copy.",
        ],
      ]);
      setting(shop.readerId);
      await shop.setReader({ status: "active", role: "developer" });
      later(HOUR);
      expect(await shop.run()).toBe(2);
      expect(sendMock.mock.calls.map(([{ to }]) => to)).toEqual([
        READER,
        READER,
      ]);
    },
  );
});

test("runs every hour, a quarter of an hour after the missing copies are made", () => {
  expect(crons.crons["tell about late signed copies"]).toMatchObject({
    name: "lateCopyEmails:send",
    schedule: { type: "hourly", minuteUTC: 45 },
  });
});

test("a mistake in ADMIN_OWNER_ID doesn't stop the email", async () => {
  const shop = await start();
  for (const owner of [undefined, "nobody", shop.readerId]) {
    await shop.copy();
    vi.stubEnv("ADMIN_OWNER_ID", owner);
    expect(await shop.run()).toBe(1);
    later(HOUR);
  }
  expect(sendMock.mock.calls.map(([{ to }]) => to)).toEqual([
    READER,
    READER,
    READER,
  ]);
});

test("the exact words, and nothing about whose copy it is, also not in the log", async () => {
  const { copy, recordId, run } = await start();
  const jobId = await copy();
  sendMock.mockResolvedValueOnce(REFUSED).mockResolvedValueOnce(NO_ANSWER);
  for (let hour = 0; hour < 3; hour++) {
    expect(await run()).toBe(1);
    later(HOUR);
  }
  const text =
    "A signed copy isn't ready a day after signing. The signature is saved. Sign in to the site to see which one.";
  for (const [email] of sendMock.mock.calls) {
    expect(email).toEqual({
      from: expect.any(String),
      to: READER,
      subject: "A signed copy isn't ready",
      text,
      html: `<p>${text}</p>`,
      headers: { "Idempotency-Key": "email-id" },
    });
  }
  // The two that failed are in it.
  expect(log).toHaveLength(2);
  const lines = log.flat().map(String).join("\n");
  const secrets = [jobId, recordId, "Wanda", "wanda", "Example paper", READER];
  for (const secret of secrets) expect(lines).not.toContain(secret);
});

test("a run that breaks in the middle names no copy and goes on with the next", async () => {
  const { copy, run, t } = await start();
  const first = await copy({ queuedAt: SIGNED - 1 });
  await copy();
  sendMock.mockImplementationOnce(async () => {
    // Two rows for one job, so noting that the email went out fails.
    await t.run((ctx) =>
      ctx.db.insert("lateCopyEmails", { jobId: first, takenAt: 0 }),
    );
    return SENT;
  });
  expect(await run()).toBe(2);
  expect(log).toEqual([["An email about a late signed copy failed."]]);
});
