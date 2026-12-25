import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { person, setup } from "../testing.setup";
import { signerEvidence, signingIsOn } from "./signing";

const MINUTE = 60 * 1000;
const NAME = "Wanda Exámple";
const NEW_NAME = "Wanda Placeholder";
const EMAIL = "wanda@example.com";
const PASSWORD = "made-up-password-for-tests";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 2, 15, 16));
});
afterEach(() => {
  vi.useRealTimers();
});

/** Moves the clock on, so that no two steps happen at once. */
function later(): number {
  vi.setSystemTime(Date.now() + MINUTE);
  return Date.now();
}

/** The owner, and Wanda, whom the owner invited and gave a task. */
async function start() {
  const t = setup();
  const owner = await person(t, "owner");

  /** Sets Wanda's password with the token from a link, and signs in. */
  async function join(token: string) {
    const passwordSetAt = later();
    await t.mutation(api.auth.setPassword, { token, password: PASSWORD });
    const sessionStartedAt = later();
    const login = { email: EMAIL, password: PASSWORD };
    const { token: signedIn } = await t.mutation(api.auth.login, login);
    return { passwordSetAt, sessionStartedAt, token: signedIn };
  }
  async function rename(name: string, userId = id) {
    later();
    await t.mutation(api.people.setName, { token: owner.token, userId, name });
  }
  /** Wanda's account, and the one session of whoever is asked for. */
  const rows = (sessionOf: Id<"adminUsers">) =>
    t.run(async (ctx) => {
      const user = await ctx.db.get(id);
      const session = await ctx.db
        .query("adminSessions")
        .withIndex("by_user", (q) => q.eq("userId", sessionOf))
        .unique();
      if (!user || !session) throw new Error("a row is missing");
      return { user, session };
    });
  /** What the rows say now. */
  async function evidence(typed = NAME, sessionOf = id, taskOf = id) {
    const { user, session } = await rows(sessionOf);
    const task = { userId: taskOf, assignedAt };
    return await t.run((ctx) =>
      signerEvidence(ctx, user, session, task, typed),
    );
  }

  const invitedAt = later();
  const invite = { email: EMAIL, name: NAME, role: "employee" as const };
  const { userId: id, link } = await t.mutation(internal.people.prepareInvite, {
    token: owner.token,
    ...invite,
  });
  const joined = await join(tokenIn(link));
  const assignedAt = later();
  return { t, owner, id, invitedAt, ...joined, join, rename, rows, evidence };
}

const tokenIn = (link: string) => new URL(link).searchParams.get("token") ?? "";

describe("signingIsOn", () => {
  test.each([
    { row: "no row", signingOn: undefined, on: false },
    { row: "false", signingOn: false, on: false },
    { row: "true", signingOn: true, on: true },
  ])("$row reads as $on", async ({ signingOn, on }) => {
    const t = setup();
    const { id: updatedBy } = await person(t, "owner");
    const read = await t.run(async (ctx) => {
      if (signingOn !== undefined) {
        const row = { signingOn, updatedBy, updatedAt: Date.now() };
        await ctx.db.insert("signSettings", row);
      }
      return await signingIsOn(ctx);
    });
    expect(read).toBe(on);
  });
});

describe("signerEvidence: names", () => {
  test("renaming someone and back again still shows, and so does the first name", async () => {
    const { rename, evidence } = await start();
    const renamed = { nameChanged: true, earlierName: NAME };
    await rename(NEW_NAME);
    const during = await evidence(NEW_NAME);
    expect(during).toMatchObject({ ...renamed, nameDiffers: false });
    await rename(NAME);
    const after = await evidence(NEW_NAME);
    expect(after).toMatchObject({ ...renamed, nameDiffers: true });
    await rename("Wanda Sample");
    expect(await evidence()).toMatchObject(renamed);
  });

  test("a rename from before the task, or of someone else, does not count", async () => {
    const { t, id, rename, evidence } = await start();
    const other = await person(t, "hr");
    await rename("Otto Sample", other.id);
    await t.run(async (ctx) => {
      await ctx.db.insert("auditLog", {
        action: "user.name",
        targetId: id,
        before: "Wanda Before",
        after: NAME,
        at: Date.UTC(2027, 2, 15, 16),
      });
    });
    const found = await evidence();
    expect(found.nameChanged).toBe(false);
    expect(found).not.toHaveProperty("earlierName");
  });

  test("an account with no name differs from any, and naming it is a change", async () => {
    const { t, id, rename, evidence } = await start();
    await t.run((ctx) => ctx.db.patch(id, { name: undefined }));
    const unnamed = { nameDiffers: true, nameChanged: false };
    expect(await evidence()).toMatchObject(unnamed);
    expect(await evidence("")).toMatchObject(unnamed);
    await rename(NAME);
    const named = { nameDiffers: false, nameChanged: true, earlierName: null };
    expect(await evidence()).toMatchObject(named);
  });

  test("case and spacing don't make a name differ, letters do", async () => {
    const { evidence } = await start();
    const same = [NAME, " wANDA\u00a0  EXÁMPLE ", "WandaExámple"];
    // The accent as a character of its own.
    for (const typed of [...same, NAME.normalize("NFD")]) {
      expect((await evidence(typed)).nameDiffers, typed).toBe(false);
    }
    for (const typed of ["Wanda Exámples", "Wanda", ""]) {
      expect((await evidence(typed)).nameDiffers, typed).toBe(true);
    }
  });
});

describe("signerEvidence: the password and its link", () => {
  test("a reset someone sent, and not a link from after it", async () => {
    const { t, id, join, evidence } = await start();
    const hr = await person(t, "hr");
    const at = later();
    const args = { token: hr.token, userId: id };
    const { link } = await t.mutation(internal.people.prepareLink, args);
    const { passwordSetAt } = await join(tokenIn(link));
    await t.run(async (ctx) => {
      const tooLate = { action: "user.reset.send", targetId: id, at: later() };
      await ctx.db.insert("auditLog", tooLate);
    });
    expect(await evidence()).toMatchObject({
      passwordSetAt,
      passwordSetFrom: "reset",
      linkSent: { by: hr.id, at },
    });
  });

  test("links from the command line", async () => {
    const { t, id, join, evidence } = await start();
    const by = "command line";
    let at = later();
    const reset = { userId: id };
    await join(await t.mutation(internal.auth.issuePasswordReset, reset));
    const fromReset = { passwordSetFrom: "reset", linkSent: { by, at } };
    expect(await evidence()).toMatchObject(fromReset);
    // Back to an account that was never set up, for the other command.
    await t.mutation(internal.auth.issuePasswordReset, reset);
    at = later();
    await join(await t.mutation(internal.auth.issueSetupToken, reset));
    const fromInvite = { passwordSetFrom: "invite", linkSent: { by, at } };
    expect(await evidence()).toMatchObject(fromInvite);
  });

  test("not known when only an older password left a row", async () => {
    const { t, id, passwordSetAt, evidence } = await start();
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("auditLog").collect();
      const hers = rows.filter((row) => row.targetId === id);
      for (const row of hers) await ctx.db.delete(row._id);
      await ctx.db.insert("auditLog", {
        action: "user.password.set",
        targetId: id,
        after: { purpose: "reset" },
        at: passwordSetAt - MINUTE,
      });
    });
    const unknown = { passwordSetFrom: null, linkSent: null };
    expect(await evidence()).toMatchObject({ passwordSetAt, ...unknown });
  });
});

describe("signerEvidence: whose it is", () => {
  test("someone else's session or task, or no password, is refused", async () => {
    const { t, id, owner, evidence } = await start();
    const refusal = "You can only sign for yourself.";
    await expect(evidence(NAME, owner.id)).rejects.toThrow(refusal);
    await expect(evidence(NAME, id, owner.id)).rejects.toThrow(refusal);
    await t.run((ctx) => ctx.db.patch(id, { passwordSetAt: undefined }));
    await expect(evidence()).rejects.toThrow("Not signed in.");
  });

  test("an invite someone sent: every field, and none is a secret", async () => {
    const { owner, id, rows, evidence, ...known } = await start();
    const { user, session } = await rows(id);
    const found = await evidence();
    expect(found).toEqual({
      sessionId: session._id,
      sessionStartedAt: known.sessionStartedAt,
      passwordSetAt: known.passwordSetAt,
      passwordSetFrom: "invite",
      linkSent: { by: owner.id, at: known.invitedAt },
      nameDiffers: false,
      nameChanged: false,
    });
    const secrets = [known.token, user.passwordHash, user.passwordSalt];
    for (const secret of secrets) {
      expect(secret).toBeTruthy();
      expect(JSON.stringify(found)).not.toContain(secret);
    }
  });
});
