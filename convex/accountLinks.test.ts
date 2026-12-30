import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { sendLinkEmail } from "./accountEmails";
import { person, setup, type T } from "./testing.setup";

/** Sending and using the links that set a password. */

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
const OLD = "a-long-enough-password";
const NEW = "another-long-password";
const GONE = "That link is invalid or has expired.";
const refusal = (statusCode: number | null) => ({
  data: null,
  error: { statusCode, message: "no" },
});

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
const lastEmail = () => sdkSendMock.mock.lastCall?.[0];
/** The secret in the newest email. */
const lastSecret = (): string => {
  const secret = lastEmail()?.text.match(/token=([0-9a-f]{64})\b/)?.[1];
  if (!secret) throw new Error("no link in the last email");
  return secret;
};

type Who = { id: Id<"adminUsers">; token: string };
const send = (t: T, by: Who, to: Who) =>
  t.action(api.people.sendLink, { token: by.token, userId: to.id });
const use = (t: T, token: string, password = NEW) =>
  t.mutation(api.auth.setPassword, { token, password });
const stateOf = async (t: T, token: string) =>
  (await t.query(api.auth.checkSetupToken, { token })).state;
const signsIn = async (t: T, email: string, password: string) =>
  (await t.mutation(api.auth.login, { email, password })).ok;
const signInAgain = async (t: T, email: string) => {
  const result = await t.mutation(api.auth.login, { email, password: OLD });
  return result.token ?? "";
};
const signedIn = async (t: T, who: Who) =>
  (await t.query(api.people.me, { token: who.token })) !== null;
const linksTo = (t: T, who: Who) =>
  t.run((ctx) =>
    ctx.db
      .query("setupTokens")
      .withIndex("by_user", (q) => q.eq("userId", who.id))
      .collect(),
  );
const rowsAbout = async (t: T, who: Who, action: string) =>
  (await t.run((ctx) => ctx.db.query("auditLog").collect())).filter(
    (row) => row.targetId === who.id && row.action === action,
  );

/** What came of the resets emailed to them. */
const emailsAbout = async (t: T, who: Who) =>
  (await rowsAbout(t, who, "user.reset.email")).map(({ actorId, after }) => ({
    by: actorId,
    after,
  }));

/** An owner, and an HR account to send links to. */
async function two() {
  const t = setup();
  const owner = await person(t, "owner");
  const hr = await person(t, "hr");
  return { t, owner, hr, hrEmail: "hr@example.com" };
}

describe("sending a reset", () => {
  test("changes nothing about the account until its link is used", async () => {
    const { t, owner, hr, hrEmail } = await two();
    const before = await t.run((ctx) => ctx.db.get(hr.id));
    expect(await send(t, owner, hr)).toEqual({ emailed: true, email: "sent" });
    expect(await t.run((ctx) => ctx.db.get(hr.id))).toEqual(before);
    expect(await signedIn(t, hr)).toBe(true);
    expect(await signsIn(t, hrEmail, OLD)).toBe(true);

    const [row] = (
      await t.query(api.people.list, { token: owner.token })
    ).filter((p) => p.id === hr.id);
    expect(row).toMatchObject({
      status: "active",
      linkExpiresAt: about(Date.now() + 24 * HOUR),
    });
    expect(lastEmail()).toMatchObject({ to: hrEmail });
    expect(lastEmail().text).toContain("24 hours");
  });

  test("the email says whether the old password still works", async () => {
    const { t, owner, hr } = await two();
    const works =
      "Until you use the link, nothing changes. When you choose a new password, it replaces your old one and signs you out on every device.";
    const gone =
      "Your old password no longer works. You can sign in again once you have chosen a new one.";
    const saysOnly = (line: string | null) => {
      const { html, text } = lastEmail();
      for (const body of [html, text]) {
        for (const each of [works, gone]) {
          if (each === line) expect(body).toContain(each);
          else expect(body).not.toContain(each);
        }
        if (line !== works) expect(body).not.toMatch(/nothing changes/i);
      }
    };
    await send(t, owner, hr);
    saysOnly(works);

    // Its password was taken away, so nothing keeps working.
    await t.mutation(internal.auth.issuePasswordReset, { userId: hr.id });
    later(16 * MINUTE);
    await send(t, owner, hr);
    expect(lastEmail().subject).toMatch(/^Reset/);
    saysOnly(gone);

    // It never had one.
    await t.action(api.people.invite, {
      token: owner.token,
      email: "new@example.com",
      name: "New Person",
      role: "employee",
      workType: "contractor",
    });
    expect(lastEmail().subject).toMatch(/^Set up/);
    saysOnly(null);
  });

  test("an older account without a work type gets its invite again", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const email = "older@example.com";
    const userId = await t.mutation(internal.auth.createAdminUser, {
      email,
      role: "employee",
      name: "Older Account",
    });
    const args = { token: owner.token, userId };
    expect(await t.action(api.people.sendLink, args)).toEqual({
      emailed: true,
      email: "sent",
    });
    expect(lastEmail()).toMatchObject({ to: email });
    expect(lastEmail().subject).toMatch(/^Set up/);
    await use(t, lastSecret());
    expect(await signsIn(t, email, NEW)).toBe(true);
    const account = await t.run((ctx) => ctx.db.get(userId));
    expect(account).toMatchObject({ status: "active", role: "employee" });
    expect(account?.workType).toBeUndefined();
  });

  test("is written down without the link, its secret or its hash", async () => {
    const { t, owner, hr } = await two();
    await send(t, owner, hr);
    const secret = lastSecret();
    later();
    await use(t, secret);
    const [link] = (await linksTo(t, hr)).slice(-1);
    expect(await rowsAbout(t, hr, "user.reset.send")).toMatchObject([
      {
        actorId: owner.id,
        after: { link: link?._id, role: "hr", actorRole: "owner" },
      },
    ]);
    expect(await emailsAbout(t, hr)).toEqual([
      { by: owner.id, after: { link: link?._id, outcome: "sent" } },
    ]);
    expect((await rowsAbout(t, hr, "user.password.set")).at(-1)).toMatchObject({
      actorId: hr.id,
      after: {
        purpose: "reset",
        link: {
          id: link?._id,
          sentBy: owner.id,
          sentAt: about(Date.now() - MINUTE),
        },
      },
    });
    const log = JSON.stringify(
      await t.run((ctx) => ctx.db.query("auditLog").collect()),
    );
    expect(log).not.toContain(secret);
    expect(log).not.toContain(link?.tokenHash);
  });

  test.each([
    { answer: "a refusal", mock: () => refusal(422) },
    { answer: "no key", mock: null },
  ])(
    "$answer: not sent, the link is dead, and another can go at once",
    async ({ mock }) => {
      const { t, owner, hr, hrEmail } = await two();
      if (mock) sdkSendMock.mockResolvedValueOnce(mock());
      else vi.stubEnv("RESEND_API_KEY", undefined);
      expect(await send(t, owner, hr)).toEqual({
        emailed: false,
        email: "refused",
      });
      const row = (await linksTo(t, hr)).at(-1);
      expect(row).toMatchObject({ notSent: true, usedAt: about(Date.now()) });
      expect(await emailsAbout(t, hr)).toEqual([
        { by: owner.id, after: { link: row?._id, outcome: "refused" } },
      ]);
      expect(await signsIn(t, hrEmail, OLD)).toBe(true);

      vi.stubEnv("RESEND_API_KEY", "test-key-not-real");
      expect((await send(t, owner, hr)).email).toBe("sent");
      expect(await stateOf(t, lastSecret())).toBe("valid");
    },
  );

  test("a refused email leaves an older link alone", async () => {
    const { t, owner, hr } = await two();
    await send(t, owner, hr);
    const first = lastSecret();
    later(16 * MINUTE);
    sdkSendMock.mockResolvedValueOnce(refusal(422));
    await send(t, owner, hr);
    expect(await stateOf(t, first)).toBe("valid");
  });

  test.each([
    { answer: "a server error", fail: async () => refusal(500) },
    { answer: "no answer", fail: async () => refusal(null) },
    {
      answer: "a lost connection",
      fail: async () => {
        throw new Error("gone");
      },
    },
  ])("$answer: nobody can tell, so the link stays good", async ({ fail }) => {
    const { t, owner, hr } = await two();
    sdkSendMock.mockImplementationOnce(fail);
    expect(await send(t, owner, hr)).toEqual({
      emailed: false,
      email: "unsure",
    });
    const secret = lastSecret();
    expect(await stateOf(t, secret)).toBe("valid");
    const link = (await linksTo(t, hr)).at(-1);
    expect(await emailsAbout(t, hr)).toEqual([
      { by: owner.id, after: { link: link?._id, outcome: "unsure" } },
    ]);
    const log = JSON.stringify(
      await t.run((ctx) => ctx.db.query("auditLog").collect()),
    );
    expect(log).not.toContain(secret);
    expect(log).not.toContain(link?.tokenHash);
    await expect(send(t, owner, hr)).rejects.toThrow("in 15 minutes");
  });

  test("an invite's email is written down as an invite's", async () => {
    const { t, owner } = await two();
    await t.action(api.people.invite, {
      token: owner.token,
      email: "new@example.com",
      name: "New Person",
      role: "employee",
      workType: "contractor",
    });
    const [link] = (
      await t.run((ctx) => ctx.db.query("setupTokens").collect())
    ).slice(-1);
    const rows = await t.run((ctx) => ctx.db.query("auditLog").collect());
    expect(
      rows.filter((row) => row.action === "user.invite.email"),
    ).toMatchObject([
      {
        actorId: owner.id,
        targetId: link?.userId,
        after: { link: link?._id, outcome: "sent" },
      },
    ]);
  });

  test.each([
    {
      email: "sent",
      mock: { data: { id: "sent" }, error: null },
      answer: { status: "fulfilled", value: "sent" },
    },
    // Its link couldn't be closed, so nobody is told to send it again.
    {
      email: "refused",
      mock: refusal(422),
      answer: { status: "rejected", reason: new Error("gone") },
    },
  ])("what the sender hears when $email can't be saved", async (each) => {
    sdkSendMock.mockResolvedValueOnce(each.mock);
    const runMutation = vi.fn().mockRejectedValue(new Error("gone"));
    const sending = sendLinkEmail({ runMutation } as unknown as ActionCtx, {
      userId: "user" as Id<"adminUsers">,
      tokenId: "link" as Id<"setupTokens">,
      email: "pat@example.com",
      name: "Pat Example",
      link: "https://example.com/admin/set-password?token=example",
      purpose: "reset",
      hasPassword: true,
      askedBy: "Sam Example",
    });
    expect(await Promise.allSettled([sending])).toEqual([each.answer]);
    expect(runMutation).toHaveBeenCalledTimes(1);
  });

  test("needs the right to manage accounts, not only to invite", async () => {
    const { t, owner, hr } = await two();
    const worker = await person(t, "employee");
    await t.mutation(api.people.setOverride, {
      token: owner.token,
      userId: hr.id,
      permission: "users.manage",
      effect: "deny",
      reason: "Example",
    });
    await expect(send(t, hr, worker)).rejects.toThrow(
      "You do not have access to that.",
    );
    expect(sdkSendMock).not.toHaveBeenCalled();
    expect(await rowsAbout(t, worker, "user.reset.send")).toEqual([]);
  });
});

describe("how many links", () => {
  test("one person: 15 minutes apart, whoever sends them", async () => {
    const { t, owner, hr } = await two();
    const developer = await person(t, "developer");
    await send(t, owner, hr);
    const count = (await linksTo(t, hr)).length;
    await expect(send(t, developer, hr)).rejects.toThrow(
      "Not sent: there is a limit on how often links can go out. You can send the next one in 15 minutes.",
    );
    // A refused one leaves nothing behind.
    expect(await linksTo(t, hr)).toHaveLength(count);
    expect(await rowsAbout(t, hr, "user.reset.send")).toHaveLength(1);
    later(16 * MINUTE);
    await send(t, developer, hr);
  });

  test("one person: 5 in 24 hours, invites too", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const invite = {
      name: "New Hire",
      role: "employee" as const,
      workType: "contractor" as const,
    };
    const email = "hire@example.com";
    await t.action(api.people.invite, { token: owner.token, ...invite, email });
    const hire = (await t.query(api.people.list, { token: owner.token })).find(
      (p) => p.email === email,
    );
    const args = { token: owner.token, userId: hire?.id as Id<"adminUsers"> };
    for (let sent = 1; sent < 5; sent++) {
      later(HOUR);
      await t.action(api.people.sendLink, args);
    }
    later(HOUR);
    await use(t, lastSecret());
    await expect(t.action(api.people.sendLink, args)).rejects.toThrow(
      "in 20 hours",
    );
    later(20 * HOUR);
    const token = await signInAgain(t, "owner@example.com");
    await t.action(api.people.sendLink, { ...args, token });
  });

  test("one sender: 20 in 24 hours, a refused invite adds nobody", async () => {
    const t = setup();
    const owner = await person(t, "owner");
    const invite = (i: number, token = owner.token) =>
      t.action(api.people.invite, {
        token,
        email: `hire${i}@example.com`,
        name: `Hire ${i}`,
        role: "employee",
        workType: "contractor",
      });
    for (let i = 0; i < 20; i++) await invite(i);
    await expect(invite(20)).rejects.toThrow("in 24 hours");
    expect(await t.query(api.people.list, { token: owner.token })).toHaveLength(
      21,
    );
    // Others may still send.
    const developer = await person(t, "developer");
    await send(t, developer, owner);
    later(24 * HOUR + MINUTE);
    await invite(20, await signInAgain(t, "owner@example.com"));
  });

  test("the command line neither waits nor counts", async () => {
    const { t, owner, hr, hrEmail } = await two();
    await send(t, owner, hr);
    const reset = { userId: hr.id };
    for (let i = 0; i < 6; i++) {
      await t.mutation(internal.auth.issuePasswordReset, reset);
    }
    await use(
      t,
      await t.mutation(internal.auth.issuePasswordReset, reset),
      OLD,
    );
    later(16 * MINUTE);
    await send(t, owner, hr);
    // Nor does any of it use up a sign-in try.
    expect(await signsIn(t, hrEmail, OLD)).toBe(true);
  });
});

describe("using a link", () => {
  test("replaces the password, ends every sign-in, and burns all links", async () => {
    const { t, owner, hr, hrEmail } = await two();
    await send(t, owner, hr);
    const first = lastSecret();
    later(16 * MINUTE);
    await send(t, owner, hr);
    const second = lastSecret();
    await t.run((ctx) =>
      ctx.db.insert("signInLinks", {
        userId: hr.id,
        expiresAt: Date.now() + HOUR,
        nextEmailAt: Date.now() + HOUR,
      }),
    );

    // Not only the newest one works.
    await use(t, first);
    expect(await signedIn(t, hr)).toBe(false);
    expect(
      await t.run((ctx) => ctx.db.query("signInLinks").first()),
    ).toBeNull();
    expect(await signsIn(t, hrEmail, OLD)).toBe(false);
    expect(await signsIn(t, hrEmail, NEW)).toBe(true);
    expect(await signedIn(t, owner)).toBe(true);
    for (const link of [first, second]) {
      expect(await stateOf(t, link)).toBe("spent");
      await expect(use(t, link, OLD)).rejects.toThrow(GONE);
    }
    expect(await signsIn(t, hrEmail, NEW)).toBe(true);
  });

  /** Puts a link in directly, as an older version or a lost race would. */
  async function plant(t: T, who: Who, row: object, secret = "ab".repeat(32)) {
    const bytes = new TextEncoder().encode(secret);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    await t.run((ctx) =>
      ctx.db.insert("setupTokens", {
        tokenHash: Buffer.from(digest).toString("hex"),
        userId: who.id,
        expiresAt: Date.now() + HOUR,
        createdAt: Date.now(),
        ...row,
      }),
    );
    return secret;
  }

  test.each([
    { link: "an invite", row: { purpose: "invite" } },
    {
      link: "a reset from before links were marked",
      row: { purpose: "reset" },
    },
    { link: "one from before purposes", row: {} },
    {
      link: "a reset for an older password",
      row: { purpose: "reset", passwordSetAt: 1 },
      never: true,
    },
  ])("$link does nothing while there is another password", async (c) => {
    const { t, hr, hrEmail } = await two();
    const secret = await plant(t, hr, c.row);
    expect(await stateOf(t, secret)).toBe("spent");
    await expect(use(t, secret)).rejects.toThrow(GONE);
    expect(await signsIn(t, hrEmail, OLD)).toBe(true);
    if (c.never) return;

    await t.run((ctx) =>
      ctx.db.patch(hr.id, {
        passwordHash: undefined,
        passwordSalt: undefined,
        passwordSetAt: undefined,
      }),
    );
    expect(await stateOf(t, secret)).toBe("valid");
    const [planted] = (await linksTo(t, hr)).slice(-1);
    await use(t, secret);
    expect(await signsIn(t, hrEmail, NEW)).toBe(true);
    // It doesn't say who sent it, only when.
    const [set] = (await rowsAbout(t, hr, "user.password.set")).slice(-1);
    expect(set?.after.link).toEqual({
      id: planted?._id,
      sentAt: planted?.createdAt,
    });
  });

  test("a reset stays dead after its password is taken away", async () => {
    const { t, owner, hr } = await two();
    await send(t, owner, hr);
    const first = lastSecret();
    later(16 * MINUTE);
    await send(t, owner, hr);
    const links = [first, lastSecret()];
    for (const link of links) expect(await stateOf(t, link)).toBe("valid");
    await t.mutation(internal.auth.issuePasswordReset, { userId: hr.id });
    for (const link of links) {
      expect(await stateOf(t, link)).toBe("spent");
      await expect(use(t, link)).rejects.toThrow(GONE);
    }
  });

  test("expired, and for an account that is off, which reads as unknown", async () => {
    const { t, owner, hr } = await two();
    await send(t, owner, hr);
    const link = lastSecret();
    later(24 * HOUR + MINUTE);
    expect(await stateOf(t, link)).toBe("expired");
    await expect(use(t, link)).rejects.toThrow(GONE);

    const secret = await plant(t, hr, {});
    await t.run((ctx) => ctx.db.patch(hr.id, { status: "deactivated" }));
    const answer = await t.query(api.auth.checkSetupToken, { token: secret });
    expect(answer).toEqual({ state: "unknown" });
    await expect(use(t, secret)).rejects.toThrow(GONE);
    expect(await t.run((ctx) => ctx.db.get(hr.id))).toMatchObject({
      status: "deactivated",
    });
  });
});

describe("which links go when an account changes", () => {
  test("off: those to it, and the resets it sent", async () => {
    const { t, owner, hr } = await two();
    const manager = await person(t, "manager");
    await send(t, hr, manager);
    const fromHr = lastSecret();
    await send(t, owner, hr);
    const toHr = lastSecret();
    const args = { token: owner.token, userId: hr.id };
    await t.mutation(api.people.setActive, { ...args, active: false });
    expect(await stateOf(t, fromHr)).toBe("spent");
    await expect(send(t, owner, hr)).rejects.toThrow("Reactivate this account");
    await t.mutation(api.people.setActive, { ...args, active: true });
    expect(await stateOf(t, toHr)).toBe("spent");
    expect(await stateOf(t, fromHr)).toBe("spent");
  });

  test("another role: resets to it, not an invite or the resets it sent", async () => {
    const { t, owner, hr } = await two();
    const manager = await person(t, "manager");
    const setRole = (userId: Id<"adminUsers">, role: "hr" | "manager") =>
      t.mutation(api.people.setRole, { token: owner.token, userId, role });
    await send(t, hr, manager);
    const fromHr = lastSecret();
    await send(t, owner, hr);
    const toHr = lastSecret();
    await setRole(hr.id, "manager");
    expect(await stateOf(t, toHr)).toBe("spent");
    expect(await stateOf(t, fromHr)).toBe("valid");

    const email = "hire@example.com";
    const hire = {
      name: "New Hire",
      role: "employee" as const,
      workType: "contractor" as const,
      email,
    };
    await t.action(api.people.invite, { token: owner.token, ...hire });
    const invited = (
      await t.query(api.people.list, { token: owner.token })
    ).find((p) => p.email === email);
    await setRole(invited?.id as Id<"adminUsers">, "manager");
    expect(await stateOf(t, lastSecret())).toBe("valid");
  });

  test("a new password: those to it, not the ones it sent", async () => {
    const { t, owner, hr } = await two();
    const manager = await person(t, "manager");
    await send(t, hr, manager);
    const fromHr = lastSecret();
    await send(t, owner, hr);
    const first = lastSecret();
    later(16 * MINUTE);
    await send(t, owner, hr);
    await use(t, first);
    expect(await stateOf(t, lastSecret())).toBe("spent");
    expect(await stateOf(t, fromHr)).toBe("valid");
  });
});
