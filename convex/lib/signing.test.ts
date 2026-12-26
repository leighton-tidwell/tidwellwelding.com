import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { person, setup } from "../testing.setup";
import * as signing from "./signing";

const { signerEvidence, signingIsOn } = signing;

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

/** Moves the clock on, so that no two steps happen at once */
function later(): number {
  vi.setSystemTime(Date.now() + MINUTE);
  return Date.now();
}

/** The owner, and Wanda, whom the owner invited (twice if asked) and gave a
 * task. */
async function start(inviteAgain = false) {
  const t = setup();
  const owner = await person(t, "owner");

  /** Sets Wanda's password with the token from a link, and signs in. */
  async function join(token: string) {
    const passwordSetAt = later();
    await t.mutation(api.auth.setPassword, { token, password: PASSWORD });
    return { passwordSetAt, ...(await signIn()) };
  }
  async function signIn() {
    const sessionStartedAt = later();
    const login = { email: EMAIL, password: PASSWORD };
    const { token } = await t.mutation(api.auth.login, login);
    if (!token) throw new Error("no sign-in for Wanda");
    return { sessionStartedAt, token };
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
  async function evidence(
    typed = NAME,
    sessionOf = id,
    task = { userId: id, assignedAt },
  ) {
    const { user, session } = await rows(sessionOf);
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
  const again = { token: owner.token, userId: id };
  const used = inviteAgain
    ? await t.mutation(internal.people.prepareLink, again)
    : { link };
  const joined = await join(tokenIn(used.link));
  const assignedAt = later();
  /** As if her first password were older than the audit log. */
  const forgetFirstPassword = () =>
    t.run(async (ctx) => {
      const log = await ctx.db.query("auditLog").collect();
      const hers = log.filter((row) => row.targetId === id);
      const set = hers.find((row) => row.action === "user.password.set");
      if (!set) throw new Error("the row is missing");
      await ctx.db.delete(set._id);
    });
  const steps = { join, signIn, rename, forgetFirstPassword };
  return { t, owner, id, invitedAt, ...joined, ...steps, rows, evidence };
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

describe("nothing can turn signing on", () => {
  // Slice 6 adds the one function that may, and changes this test.
  test("no backend code writes the switch", () => {
    const sources = import.meta.glob<string>(
      ["../**/*.{ts,tsx,js}", "!../**/*.test.{ts,tsx}"],
      { query: "?raw", import: "default", eager: true },
    );
    const naming = Object.entries(sources)
      .filter(([, source]) => source.includes("signSettings"))
      .map(([file]) => file);
    expect(naming.sort()).toEqual(["../schema.ts", "./signing.ts"]);
    // A replace with a pattern is one on text.
    const write = /\b(insert|patch|delete)\b|\breplace\b(?!\(\/)/;
    for (const form of ["const { patch } = ctx.db", 'ctx.db["patch"](id)']) {
      expect(form).toMatch(write);
    }
    expect(sources["./signing.ts"]).not.toMatch(write);
  });

  test("the helpers are not public functions", () => {
    // Only these: one that gave out the switch's row would let other code
    // write it.
    expect(Object.keys(signing).sort()).toEqual([
      "passwordCheckedAt",
      "signerEvidence",
      "signingIsOn",
    ]);
    for (const [name, exported] of Object.entries(signing)) {
      expect(exported, name).not.toHaveProperty("isPublic");
    }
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

  test("a rename at the very moment of the task counts", async () => {
    const { id, rename, evidence } = await start();
    await rename(NEW_NAME);
    const task = { userId: id, assignedAt: Date.now() };
    const renamed = { nameChanged: true, earlierName: NAME };
    expect(await evidence(NAME, id, task)).toMatchObject(renamed);
  });

  test("renaming yourself counts, also from before you signed in", async () => {
    const { t, id, token, signIn, rows, evidence } = await start();
    const renamedAt = later();
    await t.mutation(api.people.updateMyProfile, { token, name: NEW_NAME });
    const renamed = {
      nameDiffers: false,
      nameChanged: true,
      earlierName: NAME,
    };
    expect(await evidence(NEW_NAME)).toMatchObject(renamed);
    await t.mutation(api.auth.logout, { token });
    await signIn();
    const { session } = await rows(id);
    expect(session.createdAt).toBeGreaterThan(renamedAt);
    expect(await evidence(NEW_NAME)).toMatchObject(renamed);
  });

  test.each([
    { none: "missing", name: undefined },
    { none: "empty", name: "" },
    { none: "only spaces", name: " \u00a0 " },
  ])(
    "a $none name differs from any, and naming it is a change",
    async ({ name }) => {
      const { t, id, rename, evidence } = await start();
      await t.run((ctx) => ctx.db.patch(id, { name }));
      const unnamed = { nameDiffers: true, nameChanged: false };
      expect(await evidence()).toMatchObject(unnamed);
      expect(await evidence("")).toMatchObject(unnamed);
      await rename(NAME);
      const named = {
        nameDiffers: false,
        nameChanged: true,
        earlierName: null,
      };
      expect(await evidence()).toMatchObject(named);
    },
  );

  test("case and spacing don't make a name differ, letters do", async () => {
    const { t, id, evidence } = await start();
    const same = [NAME, " wANDA\u00a0  EXÁMPLE ", "WandaExámple"];
    // The accent as a character of its own.
    for (const typed of [...same, NAME.normalize("NFD")]) {
      expect((await evidence(typed)).nameDiffers, typed).toBe(false);
    }
    for (const typed of ["Wanda Exámples", "Wanda Example", "Wanda", ""]) {
      expect((await evidence(typed)).nameDiffers, typed).toBe(true);
    }
    // Only ß is spelled out: a dotless ı, the single character ﬁ and a long ſ
    // stay letters of their own.
    const pairs = [
      ["Wanda Ilgın", "Wanda Ilgin"],
      ["Seraﬁna Example", "SERAFINA EXAMPLE"],
      ["Roſa Example", "Rosa Example"],
    ];
    for (const [name, typed] of pairs) {
      await t.run((ctx) => ctx.db.patch(id, { name }));
      expect((await evidence(name)).nameDiffers, name).toBe(false);
      expect((await evidence(typed)).nameDiffers, typed).toBe(true);
    }
  });

  test("a curly or straight apostrophe is the same, no apostrophe is not", async () => {
    const { t, id, evidence } = await start();
    const spellings = ["Wanda O'Example", "Wanda O’Example", "Wanda O‘Example"];
    for (const name of spellings) {
      await t.run((ctx) => ctx.db.patch(id, { name }));
      for (const typed of spellings) {
        const { nameDiffers } = await evidence(typed);
        expect(nameDiffers, `${typed} for ${name}`).toBe(false);
      }
      expect((await evidence("Wanda OExample")).nameDiffers, name).toBe(true);
    }
  });

  test("other punctuation counts", async () => {
    const { t, id, evidence } = await start();
    const pairs = [
      ["Ann-Lee Example", "Ann Lee Example"],
      ["Lee... Example", "Lee… Example"],
      ["J. Example", "J Example"],
      ['Lee "L" Example', "Lee “L” Example"],
    ];
    for (const [name, typed] of pairs) {
      await t.run((ctx) => ctx.db.patch(id, { name }));
      expect((await evidence(typed)).nameDiffers, typed).toBe(true);
    }
  });

  test("a Greek name in capitals is the same, with or without the space", async () => {
    const { t, id, evidence } = await start();
    // Lower case ends the first word in ς, and capitals split the ΐ in two.
    const name = "Ταΐς Δείγμα";
    await t.run((ctx) => ctx.db.patch(id, { name }));
    const capitals = name.toUpperCase();
    for (const typed of [capitals, capitals.replace(" ", "")]) {
      expect((await evidence(typed)).nameDiffers, typed).toBe(false);
    }
  });

  test("a German name in capitals is the same, ß or ss, and is kept as it is", async () => {
    const { t, id, rename, evidence } = await start();
    const spellings = ["Weiß Groß", "WEISS GROSS", "WEIẞ GROẞ"];
    for (const name of spellings) {
      await t.run((ctx) => ctx.db.patch(id, { name }));
      for (const typed of spellings) {
        const { nameDiffers } = await evidence(typed);
        expect(nameDiffers, `${typed} for ${name}`).toBe(false);
      }
      expect((await evidence("Weiß Gros")).nameDiffers, name).toBe(true);
    }
    await t.run((ctx) => ctx.db.patch(id, { name: "Weiß Groß" }));
    await rename(NEW_NAME);
    expect((await evidence()).earlierName).toBe("Weiß Groß");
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

  test("a link from the very moment the password was set counts", async () => {
    const { t, id, owner, invitedAt, evidence } = await start();
    await t.run((ctx) => ctx.db.patch(id, { passwordSetAt: invitedAt }));
    const linkSent = { by: owner.id, at: invitedAt };
    expect(await evidence()).toMatchObject({ linkSent });
  });

  test("links from the command line, and an earlier password only if it left a row", async () => {
    const { t, owner, id, join, forgetFirstPassword, evidence } = await start();
    await forgetFirstPassword();
    // Someone else's reset, which is not hers.
    const { id: userId } = await person(t, "hr");
    const theirs = { token: owner.token, userId };
    await t.mutation(internal.people.prepareLink, theirs);
    const by = "command line";
    let at = later();
    const reset = { userId: id };
    await join(await t.mutation(internal.auth.issuePasswordReset, reset));
    const fromReset = { passwordSetFrom: "reset", linkSent: { by, at } };
    expect(await evidence()).toMatchObject({
      ...fromReset,
      earlierPasswordOnRecord: false,
    });
    // Back to an account that was never set up, for the other command.
    await t.mutation(internal.auth.issuePasswordReset, reset);
    at = later();
    await join(await t.mutation(internal.auth.issueSetupToken, reset));
    const fromInvite = { passwordSetFrom: "invite", linkSent: { by, at } };
    expect(await evidence()).toMatchObject({
      ...fromInvite,
      earlierPasswordOnRecord: true,
    });
  });

  test("an unused invite sent again is no earlier password", async () => {
    const { evidence } = await start(true);
    const first = { passwordSetFrom: "invite", earlierPasswordOnRecord: false };
    expect(await evidence()).toMatchObject(first);
  });

  test.each([
    { first: "left a row", forget: false },
    { first: "left no row", forget: true },
  ])(
    "a reset, off and on, then an invite: the first password $first",
    async ({ forget }) => {
      const { t, id, join, forgetFirstPassword, evidence } = await start();
      if (forget) await forgetFirstPassword();
      const hr = await person(t, "hr");
      const args = { token: hr.token, userId: id };
      await t.mutation(internal.people.prepareLink, args);
      await t.mutation(api.people.setActive, { ...args, active: false });
      await t.mutation(api.people.setActive, { ...args, active: true });
      const at = later();
      const { link } = await t.mutation(internal.people.prepareLink, args);
      await join(tokenIn(link));
      expect(await evidence()).toMatchObject({
        passwordSetFrom: "invite",
        earlierPasswordOnRecord: true,
        linkSent: { by: hr.id, at },
      });
    },
  );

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
    const theirs = { userId: owner.id, assignedAt: Date.now() };
    await expect(evidence(NAME, id, theirs)).rejects.toThrow(refusal);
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
      earlierPasswordOnRecord: false,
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
