import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ROLES } from "./lib/permissions";
import { person, setup, type T } from "./testing.setup";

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
const EMAIL = "manager@example.com";
const PASSWORD = "a-long-enough-password";
const WRONG = { ok: false, error: "Email or password is incorrect." };
const EMAIL_LIMITED = {
  ok: false,
  limited: "email",
  error: "Too many sign-in attempts. Try again later.",
};

beforeEach(() => {
  vi.useFakeTimers();
  sdkSendMock.mockReset();
  sdkSendMock.mockResolvedValue({ data: { id: "sent" }, error: null });
  vi.stubEnv("RESEND_API_KEY", "test-key-not-real");
  vi.stubEnv("RESEND_TEST_MODE", "false");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Moves the clock, and a second more: each job moves it a millisecond too. */
const later = (ms: number) => vi.setSystemTime(Date.now() + ms + 1000);
const emails = () => sdkSendMock.mock.calls.length;

const request = (t: T, email = EMAIL) =>
  t.mutation(api.auth.requestSignInLink, { email });
const runJobs = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

/** The code in the newest email. */
function lastCode(): string {
  const text: string = sdkSendMock.mock.lastCall?.[0].text ?? "";
  const code = text.match(/\/admin#link=([0-9a-f]{64})\b/)?.[1];
  if (!code) throw new Error("no link in the email");
  return code;
}

/** Asks for a link and returns its code. Fails when no new email went out. */
async function newLink(t: T, email = EMAIL): Promise<string> {
  const before = emails();
  await request(t, email);
  await runJobs(t);
  expect(emails()).toBe(before + 1);
  return lastCode();
}

const signIn = (t: T, link?: string, password = PASSWORD, email = EMAIL) =>
  t.mutation(api.auth.login, { email, password, ...(link ? { link } : {}) });

/** Wrong passwords without a link until the email's own tries are used up. */
async function useUpEmailTries(t: T) {
  for (let i = 0; i < 11; i++) await signIn(t, undefined, "wrong password");
  expect(await signIn(t)).toEqual(EMAIL_LIMITED);
}

const rows = (t: T) => t.run((ctx) => ctx.db.query("signInLinks").collect());
/** Every job but the account notices, which a new owner's password sends. */
const jobs = async (t: T) =>
  (
    await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())
  ).filter(({ name }) => !name.endsWith(":deliverNotices"));

/** What Resend answers when it takes no email. */
const failure = (statusCode: number | null) => ({
  data: null,
  error: { message: "no", statusCode, name: "application_error" },
});

/** Sets a new password from a new setup link, as after a reset. */
async function newPassword(t: T, userId: Id<"adminUsers">) {
  const token = await t.mutation(internal.auth.issuePasswordReset, { userId });
  await t.mutation(api.auth.setPassword, { token, password: PASSWORD });
}

describe("signing in with a link", () => {
  test("works an hour later, and again after closing the tab", async () => {
    const t = setup();
    await person(t, "manager");
    const code = await newLink(t);
    later(HOUR);
    await useUpEmailTries(t);
    expect(await signIn(t, code)).toMatchObject({ ok: true });
    expect(await signIn(t, code)).toMatchObject({ ok: true });
  });

  test("works until 12 hours after the email and not longer", async () => {
    const t = setup();
    await person(t, "manager");
    const code = await newLink(t);
    later(12 * HOUR - 5000);
    await useUpEmailTries(t);
    expect(await signIn(t, code)).toMatchObject({ ok: true });
    later(5000);
    await useUpEmailTries(t);
    expect(await signIn(t, code)).toEqual(EMAIL_LIMITED);
  });

  test("a new link leaves the older ones working, and all share 5 tries per 15 minutes", async () => {
    const t = setup();
    await person(t, "manager");
    const first = await newLink(t);
    later(4 * HOUR);
    const second = await newLink(t);
    // The first one's 12 hours are not over yet.
    later(4 * HOUR);
    const third = await newLink(t);
    for (const code of [first, second, third, first]) {
      expect(await signIn(t, code, "wrong password")).toEqual(WRONG);
    }
    expect(await signIn(t, second)).toMatchObject({ ok: true });
    // The sixth is refused with the right password and tries of the email left.
    expect(await signIn(t, third)).toMatchObject({
      ok: false,
      limited: "link",
    });
    expect(await signIn(t)).toMatchObject({ ok: true });
    later(15 * MINUTE);
    expect(await signIn(t, third)).toMatchObject({ ok: true });
  });

  test("tries with a link and tries without one are counted apart", async () => {
    const t = setup();
    await person(t, "manager");
    const code = await newLink(t);
    later(15 * MINUTE);
    for (let i = 0; i < 6; i++) await signIn(t, code, "wrong password");
    // All 10 of the email are still there.
    for (let i = 0; i < 10; i++) {
      expect(await signIn(t, undefined, "wrong password")).toEqual(WRONG);
    }
    expect(await signIn(t)).toEqual(EMAIL_LIMITED);
    expect(await signIn(t, code)).toMatchObject({ limited: "link" });
  });

  test("a code that is wrong or another account's counts as a try without one", async () => {
    const t = setup();
    await person(t, "manager");
    await person(t, "employee");
    const others = await newLink(t, "employee@example.com");
    later(15 * MINUTE);
    for (let i = 0; i < 10; i++) {
      const code = i % 2 ? others : "0".repeat(64);
      expect(await signIn(t, code, "wrong password")).toEqual(WRONG);
    }
    expect(await signIn(t, others)).toEqual(EMAIL_LIMITED);
    expect(await signIn(t)).toEqual(EMAIL_LIMITED);
    // The other account's own tries with it are all left.
    for (let i = 0; i < 5; i++) {
      expect(
        await signIn(t, others, PASSWORD, "employee@example.com"),
      ).toMatchObject({ ok: true });
    }
  });

  test("a text that can't be a code is not hashed", async () => {
    const t = setup();
    await person(t, "manager");
    await useUpEmailTries(t);
    const digest = vi.spyOn(crypto.subtle, "digest");
    for (const text of ["a".repeat(63), "a".repeat(65), "A".repeat(64)]) {
      expect(await signIn(t, text)).toEqual(EMAIL_LIMITED);
    }
    expect(digest).not.toHaveBeenCalled();
    expect(await signIn(t, "a".repeat(64))).toEqual(EMAIL_LIMITED);
    expect(digest).toHaveBeenCalledTimes(1);
  });

  test("a tab without the new field gets the same answers as before, and `limited` when tries are used up", async () => {
    const t = setup();
    await person(t, "manager");
    later(15 * MINUTE);
    expect(await signIn(t)).toEqual({
      ok: true,
      token: expect.stringMatching(/^[0-9a-f]{64}$/),
      expiresAt: Date.now() + 12 * HOUR,
    });
    expect(await signIn(t, undefined, "wrong password")).toEqual(WRONG);
    expect(await signIn(t, undefined, PASSWORD, "no@example.com")).toEqual(
      WRONG,
    );
    for (let i = 0; i < 8; i++) await signIn(t, undefined, "wrong password");
    expect(await signIn(t)).toEqual(EMAIL_LIMITED);
  });
});

describe("ending the links of an account", () => {
  test("after a password reset the old link no longer counts and a new email can be asked for at once", async () => {
    const t = setup();
    const { id } = await person(t, "manager");
    const old = await newLink(t);
    await newPassword(t, id);
    await useUpEmailTries(t);
    expect(await signIn(t, old)).toEqual(EMAIL_LIMITED);
    expect(await signIn(t, await newLink(t))).toMatchObject({ ok: true });
  });

  test("a role change ends the link and the wait too", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const { id } = await person(t, "manager");
    const old = await newLink(t);
    await t.mutation(api.people.setRole, {
      token: owner.token,
      userId: id,
      role: "employee",
    });
    await useUpEmailTries(t);
    expect(await signIn(t, old)).toEqual(EMAIL_LIMITED);
    expect(await signIn(t, await newLink(t))).toMatchObject({ ok: true });
  });

  test("a deactivation ends the link, and no other email goes out", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const { id } = await person(t, "manager");
    await newLink(t);
    await t.mutation(api.people.setActive, {
      token: owner.token,
      userId: id,
      active: false,
    });
    expect(await rows(t)).toEqual([]);
    expect(await request(t)).toBeNull();
    await runJobs(t);
    expect(emails()).toBe(1);
  });

  // Each one leaves an account that may ask for a link again.
  const changes = {
    "a reset": async (t: T, userId: Id<"adminUsers">) => {
      await newPassword(t, userId);
    },
    "a role change": async (t: T, userId: Id<"adminUsers">, token: string) => {
      const role = "employee";
      await t.mutation(api.people.setRole, { token, userId, role });
    },
    "a deactivation": async (t: T, userId: Id<"adminUsers">, token: string) => {
      const off = { token, userId, active: false };
      await t.mutation(api.people.setActive, off);
      const args = { userId };
      const link = await t.mutation(internal.auth.restoreAccount, args);
      const password = PASSWORD;
      await t.mutation(api.auth.setPassword, { token: link, password });
    },
  };

  test.each(Object.entries(changes))(
    "%s between the request and its email stops the email",
    async (_name, change) => {
      const t = setup();
      const owner = await person(t, "owner");
      const { id } = await person(t, "manager");
      await request(t);
      await change(t, id, owner.token);
      await runJobs(t);
      expect(emails()).toBe(0);
      expect(await rows(t)).toEqual([]);
      expect(await signIn(t, await newLink(t))).toMatchObject({ ok: true });
    },
  );

  test.each(Object.entries(changes))(
    "%s while the email is being sent leaves no link and no wait",
    async (_name, change) => {
      const t = setup();
      const owner = await person(t, "owner");
      const { id } = await person(t, "manager");
      sdkSendMock.mockImplementationOnce(async () => {
        await change(t, id, owner.token);
        return { data: { id: "sent" }, error: null };
      });
      const old = await newLink(t);
      expect(await rows(t)).toEqual([]);
      await useUpEmailTries(t);
      expect(await signIn(t, old)).toEqual(EMAIL_LIMITED);
      expect(await signIn(t, await newLink(t))).toMatchObject({ ok: true });
    },
  );
});

/** Changes the account itself and leaves its links as they are. */
const unfit = {
  "a deactivated account": { status: "deactivated" },
  "an account without a password": { passwordHash: undefined },
} as const;

test.each(Object.entries(unfit))(
  "%s gets no email for a request it still has",
  async (_name, change) => {
    const t = setup();
    const { id } = await person(t, "manager");
    await request(t);
    await t.run((ctx) => ctx.db.patch(id, change));
    await runJobs(t);
    expect(emails()).toBe(0);
    expect((await rows(t))[0]?.tokenHash).toBeUndefined();
  },
);

test.each(Object.entries(unfit))(
  "%s starts no wait when its email was already on its way",
  async (_name, change) => {
    const t = setup();
    const { id } = await person(t, "manager");
    sdkSendMock.mockImplementationOnce(async () => {
      await t.run((ctx) => ctx.db.patch(id, change));
      return { data: { id: "sent" }, error: null };
    });
    await newLink(t);
    const [row] = await rows(t);
    expect(row?.nextEmailAt).toBeLessThanOrEqual(Date.now() + 2 * MINUTE);
  },
);

describe("asking for a link", () => {
  test.each([
    ["a real email", "false", EMAIL],
    ["one in test mode", "", "delivered@resend.dev"],
  ])("%s starts 4 hours without another one", async (_name, mode, to) => {
    vi.stubEnv("RESEND_TEST_MODE", mode);
    const t = setup();
    await person(t, "manager");
    await newLink(t);
    expect(sdkSendMock.mock.lastCall?.[0].to).toBe(to);
    const stored = await rows(t);
    later(4 * HOUR - 5000);
    await request(t);
    expect(await rows(t)).toEqual(stored);
    await runJobs(t);
    expect(emails()).toBe(1);
    later(5000);
    await newLink(t);
  });

  test("emails that failed hold up the next one for 2 minutes, and older links stay good", async () => {
    const t = setup();
    await person(t, "manager");
    const older = await newLink(t);
    later(4 * HOUR);

    sdkSendMock.mockResolvedValueOnce(failure(422));
    const refused = await newLink(t);
    // The older link keeps its hash, the refused one doesn't.
    const kept = (await rows(t)).map((row) => row.tokenHash !== undefined);
    expect(kept).toEqual([true, false]);
    await request(t);
    await runJobs(t);
    expect(emails()).toBe(2);
    later(2 * MINUTE);
    sdkSendMock.mockResolvedValueOnce(failure(null));
    const unanswered = await newLink(t);
    later(2 * MINUTE);
    sdkSendMock.mockResolvedValueOnce(failure(500));
    const broken = await newLink(t);
    later(2 * MINUTE);
    const good = await newLink(t);

    await useUpEmailTries(t);
    // Nobody can tell whether the other two arrived.
    expect(await signIn(t, refused)).toEqual(EMAIL_LIMITED);
    for (const code of [older, unanswered, broken, good]) {
      expect(await signIn(t, code)).toMatchObject({ ok: true });
    }
  });

  test("an email that ends in a thrown error keeps its link and starts no wait", async () => {
    const t = setup();
    await person(t, "manager");
    sdkSendMock.mockRejectedValueOnce(new Error("connection lost"));
    const code = await newLink(t);
    await useUpEmailTries(t);
    expect(await signIn(t, code)).toMatchObject({ ok: true });
    later(2 * MINUTE);
    await newLink(t);
  });

  test("the next link removes the account's expired ones", async () => {
    const t = setup();
    await person(t, "manager");
    await person(t, "employee");
    await newLink(t);
    await newLink(t, "employee@example.com");
    // The old one runs out between the request and its job.
    later(12 * HOUR - MINUTE);
    await request(t);
    later(MINUTE);
    await runJobs(t);
    expect(emails()).toBe(3);
    const left = await rows(t);
    // The new one, and the other account's.
    expect(left).toHaveLength(2);
    expect(new Set(left.map((row) => row.userId)).size).toBe(2);
  });

  test("requests that end without an email leave one row, not one each", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = setup();
    await person(t, "manager");
    for (let i = 0; i < 3; i++) {
      await request(t);
      await runJobs(t);
      later(2 * MINUTE);
    }
    expect(await jobs(t)).toHaveLength(3);
    expect(await rows(t)).toHaveLength(1);
  });

  test("a local backend without the fake's address sends no link", async () => {
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    vi.stubEnv("RESEND_BASE_URL", undefined);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const t = setup();
    await person(t, "manager");
    await request(t);
    await runJobs(t);
    expect(emails()).toBe(0);
    expect((await rows(t)).map((row) => row.tokenHash)).toEqual([undefined]);
  });

  test("many requests at the same moment send one email and write one row", async () => {
    const t = setup();
    await person(t, "manager");
    await Promise.all(Array.from({ length: 8 }, () => request(t)));
    expect(await rows(t)).toHaveLength(1);
    expect(await jobs(t)).toHaveLength(1);
    await runJobs(t);
    expect(emails()).toBe(1);
  });

  test("a request whose job runs late or twice sends no second email", async () => {
    const t = setup();
    await person(t, "manager");
    await request(t);
    later(2 * MINUTE);
    await request(t);
    expect(await jobs(t)).toHaveLength(2);
    await runJobs(t);
    expect(emails()).toBe(1);

    const [sent] = (await rows(t)).filter((row) => row.tokenHash);
    if (!sent) throw new Error("no link stored");
    await t.action(internal.signInLink.send, { linkId: sent._id });
    expect(emails()).toBe(1);
  });

  test("works while the email's tries are used up, and just after they start again", async () => {
    const t = setup();
    await person(t, "manager");
    await person(t, "employee");
    await useUpEmailTries(t);
    expect(await signIn(t, await newLink(t))).toMatchObject({ ok: true });
    later(15 * MINUTE);
    const employee = "employee@example.com";
    const code = await newLink(t, employee);
    expect(await signIn(t, code, PASSWORD, employee)).toMatchObject({
      ok: true,
    });
  });

  test("an account with a password and no saved status gets one", async () => {
    const t = setup();
    const { id } = await person(t, "manager");
    await t.run((ctx) => ctx.db.patch(id, { status: undefined }));
    expect(await signIn(t, await newLink(t))).toMatchObject({ ok: true });
  });

  test("answers null before any email, and only an active account with a password gets one", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const { id } = await person(t, "employee");
    await t.mutation(api.people.setActive, {
      token: owner.token,
      userId: id,
      active: false,
    });
    await t.mutation(internal.auth.createAdminUser, {
      email: "invited@example.com",
    });
    for (const email of [
      "employee@example.com",
      "invited@example.com",
      "nobody@example.com",
    ]) {
      expect(await request(t, email)).toBeNull();
    }
    expect(await rows(t)).toEqual([]);
    expect(await jobs(t)).toEqual([]);

    expect(await request(t, "owner@example.com")).toBeNull();
    expect(emails()).toBe(0);
    await runJobs(t);
    expect(sdkSendMock.mock.calls.map(([sent]) => sent.to)).toEqual([
      "owner@example.com",
    ]);
  });

  test("the code is in the email only: not in a job, a row or a log", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((k) =>
      vi.spyOn(console, k).mockImplementation(() => {}),
    );
    const t = setup();
    await person(t, "manager");
    sdkSendMock.mockResolvedValueOnce(failure(500));
    const failed = await newLink(t);
    later(2 * MINUTE);
    const code = await newLink(t);
    const jobArgs = (await jobs(t)).map((job) => job.args);
    expect(jobArgs).toEqual(
      (await rows(t)).map(({ _id }) => [{ linkId: _id }]),
    );
    const seen = JSON.stringify([
      await rows(t),
      await jobs(t),
      logs.flatMap((log) => log.mock.calls.map((call) => call.map(String))),
    ]);
    expect(seen).not.toContain(failed);
    expect(seen).not.toContain(code);
  });
});

describe("the 12 emails a day for accounts that aren't owners", () => {
  const OWNER = "owner@example.com";
  const NOON = Date.UTC(2026, 0, 6, 12);
  beforeEach(() => {
    vi.setSystemTime(NOON);
  });

  /** Emails that all fail, so one account can ask every 2 minutes. */
  async function fillPlaces(t: T, count: number) {
    for (let i = 0; i < count; i++) {
      sdkSendMock.mockResolvedValueOnce(failure(500));
      await newLink(t);
      later(2 * MINUTE);
    }
  }

  /** Asks, and expects the usual answer with nothing sent or written. */
  async function getsNone(t: T, email = EMAIL) {
    const before = [emails(), await rows(t), await jobs(t)];
    expect(await request(t, email)).toBeNull();
    await runJobs(t);
    expect([emails(), await rows(t), await jobs(t)]).toEqual(before);
  }

  test("are shared by them all, start again at midnight UTC, and don't count an owner's", async () => {
    vi.setSystemTime(Date.UTC(2026, 0, 6));
    const t = setup();
    for (const role of ROLES) await person(t, role);
    for (let round = 0; round < 4; round++) {
      await newLink(t, "developer@example.com");
      await newLink(t, "hr@example.com");
      await newLink(t);
      // An owner's emails use none of the places.
      await newLink(t, OWNER);
      later(4 * HOUR);
    }
    await getsNone(t, "employee@example.com");
    await newLink(t, OWNER);

    vi.setSystemTime(Date.UTC(2026, 0, 7) - 1000);
    await getsNone(t, "employee@example.com");
    vi.setSystemTime(Date.UTC(2026, 0, 7));
    await newLink(t, "employee@example.com");
  });

  test("a failed email keeps its place", async () => {
    const t = setup();
    await person(t, "manager");
    await fillPlaces(t, 12);
    await getsNone(t);
  });

  test("many accounts at the same moment send one email when one is left", async () => {
    const t = setup();
    const roles = ["developer", "hr", "manager", "employee"] as const;
    for (const role of roles) await person(t, role);
    await fillPlaces(t, 11);
    await Promise.all(roles.map((role) => request(t, `${role}@example.com`)));
    await runJobs(t);
    expect(emails()).toBe(12);
  });

  test("a request that sends nothing uses no place", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const { id } = await person(t, "employee");
    await person(t, "hr");
    await person(t, "manager");
    await t.mutation(api.people.setActive, {
      token: owner.token,
      userId: id,
      active: false,
    });
    await t.mutation(internal.auth.createAdminUser, {
      email: "invited@example.com",
      role: "employee",
    });
    // The first place. From here this account waits 4 hours.
    await newLink(t, "hr@example.com");
    // The second. It is in its 2 minutes until the email has gone out.
    await request(t);
    for (let i = 0; i < 12; i++) {
      for (const email of [
        EMAIL,
        "hr@example.com",
        "nobody@example.com",
        "employee@example.com",
        "invited@example.com",
      ]) {
        expect(await request(t, email)).toBeNull();
      }
    }
    sdkSendMock.mockResolvedValueOnce(failure(500));
    await runJobs(t);
    expect(emails()).toBe(2);
    later(2 * MINUTE);
    await fillPlaces(t, 10);
    await getsNone(t);
  });

  test("count an account by the role it has when it asks", async () => {
    const t = setup();
    const { token } = await person(t, "developer");
    const { id: ownerId } = await person(t, "owner");
    const { id: hrId } = await person(t, "hr");
    await person(t, "manager");
    await fillPlaces(t, 12);
    const setRole = (userId: Id<"adminUsers">, role: "owner" | "hr") =>
      t.mutation(api.people.setRole, {
        token,
        userId,
        role,
        password: PASSWORD,
      });
    await getsNone(t, "hr@example.com");
    await setRole(hrId, "owner");
    await newLink(t, "hr@example.com");
    await setRole(ownerId, "hr");
    await getsNone(t, OWNER);
  });
});
