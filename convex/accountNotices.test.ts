import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PHONE_DISPLAY } from "../src/lib/business";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { person, setup, type T } from "./testing.setup";

/** The emails that say something happened to an HR, owner or developer account. */

type Notice = { to: string; subject: string; html: string; text: string };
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
/** Runs what is waiting, up to the last try. */
const deliver = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
const sent = () => sendMock.mock.calls.map(([email]) => email as Notice);
/** Who got one, in the order of the alphabet. */
const readers = () =>
  sent()
    .map(({ to }) => to)
    .sort();

beforeEach(() => {
  vi.useFakeTimers();
  sendMock.mockReset();
  sendMock.mockResolvedValue(SENT);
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

type Who = { id: Id<"adminUsers">; token: string };

/** One account of each role, and an owner whose account is off. */
async function shop() {
  const t = setup();
  const developer = await person(t, "developer");
  const owner = await person(t, "owner");
  const hr = await person(t, "hr");
  const manager = await person(t, "manager");
  await t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      email: "former@example.com",
      role: "owner",
      status: "deactivated",
      createdAt: Date.now(),
    }),
  );
  await deliver(t);
  sendMock.mockClear();
  return { t, developer, owner, hr, manager };
}
const turn = async (t: T, by: Who, who: Who, on: boolean) => {
  const args = { token: by.token, userId: who.id };
  await (on
    ? t.mutation(internal.accounts.prepareTurnOn, args)
    : t.mutation(api.people.setActive, { ...args, active: false }));
  await deliver(t);
};
const newPassword = async (t: T, who: Who) => {
  const reset = { userId: who.id };
  const token = await t.mutation(internal.auth.issuePasswordReset, reset);
  await t.mutation(api.auth.setPassword, {
    token,
    password: "another-long-password",
  });
  await deliver(t);
  return token;
};

describe("who gets one", () => {
  test("the account itself, also when it is off, and active owners and developers", async () => {
    const { t, developer, hr } = await shop();
    await turn(t, developer, hr, false);
    const everybody = [
      "developer@example.com",
      "hr@example.com",
      "owner@example.com",
    ];
    expect(readers()).toEqual(everybody);
    expect(sent()[0]?.subject).toBe("TSWS admin account turned off");

    sendMock.mockClear();
    await turn(t, developer, hr, true);
    expect(readers()).toEqual(everybody);
    expect(sent()[0]?.subject).toBe("TSWS admin account turned on");
    expect(sent()[0]?.text).toContain(
      "It needs a new password before anybody can sign in.",
    );

    sendMock.mockClear();
    await newPassword(t, hr);
    expect(readers()).toEqual(everybody);
    expect(sent()[0]?.subject).toBe("New password on a TSWS admin account");
  });

  test("an owner or a developer gets one each, not two", async () => {
    const { t, developer, owner } = await shop();
    for (const who of [owner, developer]) {
      sendMock.mockClear();
      await newPassword(t, who);
      expect(readers()).toEqual(["developer@example.com", "owner@example.com"]);
    }
  });

  test("nobody when it is another role, or when nothing changed", async () => {
    const { t, developer, hr, manager } = await shop();
    await turn(t, developer, manager, false);
    await turn(t, developer, manager, true);
    await newPassword(t, manager);
    // On already.
    await turn(t, developer, hr, true);
    expect(sendMock).not.toHaveBeenCalled();
    // The check above only means something if this one does send.
    await turn(t, developer, hr, false);
    expect(sendMock).toHaveBeenCalledTimes(3);
  });

  test("Resend's test address while emails are in test mode", async () => {
    const { t, developer, hr } = await shop();
    vi.stubEnv("RESEND_TEST_MODE", undefined);
    await turn(t, developer, hr, false);
    expect(new Set(readers())).toEqual(new Set(["delivered@resend.dev"]));
  });
});

test.each([
  // The command line prints its link, so the email can't say it was emailed.
  ["password", "Somebody used a link to set a new password for WHOSE."],
  ["off", "Somebody turned WHOSE off. Nobody can sign in to it now."],
  [
    "on",
    "Somebody turned WHOSE on again. It needs a new password before anybody can sign in.",
  ],
])(
  "the email about %s greets its reader and says what happened to whose account",
  async (event, says) => {
    const { t, developer, hr } = await shop();
    if (event === "on") await turn(t, developer, hr, false);
    sendMock.mockClear();
    if (event === "password") await newPassword(t, hr);
    else await turn(t, developer, hr, event === "on");
    expect(sent()).toHaveLength(3);
    for (const { html, text, to } of sent()) {
      const own = to === "hr@example.com";
      const said = says.replace("WHOSE", own ? "your account" : "this account");
      expect(text).toContain(`Hi ${to.split("@")[0]},\n\n${said}\n\n`);
      expect(html).toContain(said);
    }
  },
);

test("it names the account, the time and the phone, and links to nothing", async () => {
  const { t, hr } = await shop();
  vi.setSystemTime(new Date("2027-01-15T20:05:00Z"));
  const secret = await newPassword(t, hr);
  expect(sent()).toHaveLength(3);
  for (const { html, text } of sent()) {
    for (const body of [html, text]) {
      expect(body).toContain("hr (hr@example.com)");
      expect(body).toMatch(/Jan 15, 2027, 2:05\sPM, Texas time/);
      expect(body).toContain(PHONE_DISPLAY);
      expect(body).not.toContain(secret);
    }
    expect(html).not.toMatch(/<a\b/);
    expect(text).not.toContain("http");
  }
});

test("the change counts when none can be sent, and each is tried three times", async () => {
  const { t, developer, hr } = await shop();
  const from = Date.now();
  const minutes: number[] = [];
  sendMock.mockImplementation(async ({ to }: Notice) => {
    const past = Math.round((Date.now() - from) / 60_000);
    if (to === "hr@example.com") minutes.push(past);
    return REFUSED;
  });
  await turn(t, developer, hr, false);
  expect(minutes).toEqual([0, 1, 11]);
  expect(await t.run((ctx) => ctx.db.get(hr.id))).toMatchObject({
    status: "deactivated",
  });
  expect(await t.query(api.people.me, { token: hr.token })).toBeNull();
  const everybody = [
    "developer@example.com",
    "hr@example.com",
    "owner@example.com",
  ];
  expect(readers()).toEqual(everybody.flatMap((to) => [to, to, to]));
});

test.each([
  ["was refused", async () => REFUSED],
  ["got no answer", () => Promise.reject(new Error("no connection"))],
])("only the one that %s is sent again", async (_what, answer) => {
  const { t, developer, hr } = await shop();
  sendMock.mockImplementationOnce(answer);
  await turn(t, developer, hr, false);
  expect(readers()).toEqual([
    "developer@example.com",
    "hr@example.com",
    "hr@example.com",
    "owner@example.com",
  ]);
});

test("the change counts, and nothing is sent, when there is no key", async () => {
  const { t, developer, owner } = await shop();
  vi.stubEnv("RESEND_API_KEY", undefined);
  await turn(t, developer, owner, false);
  expect(await t.run((ctx) => ctx.db.get(owner.id))).toMatchObject({
    status: "deactivated",
  });
  expect(sendMock).not.toHaveBeenCalled();
  // The same change does send one once there is a key.
  vi.stubEnv("RESEND_API_KEY", "test-key-not-real");
  await turn(t, developer, owner, true);
  expect(sendMock).toHaveBeenCalled();
});
