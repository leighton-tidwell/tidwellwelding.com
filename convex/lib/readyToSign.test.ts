import type { WithoutSystemFields } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Doc, Id, TableNames } from "../_generated/dataModel";
import { sha256Hex } from "../auth";
import schema from "../schema";
import { person, setup } from "../testing.setup";
import { requireSession } from "./access";
import { requireReadyToSign, saveSignature, signerEvidence } from "./signing";

// As it will be once open tasks lock the console, for everybody in this file.
vi.mock("./access", async (original) => ({
  ...(await original<typeof import("./access")>()),
  requireSession: async () => {
    throw new Error("Locked.");
  },
}));

const MINUTE = 60 * 1000;
const START = Date.UTC(2027, 2, 15, 16);
const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

/** An employee with everything in place to sign one made-up document. The
 * other person, version, assignment and session are for putting one thing
 * wrong. */
async function start() {
  const t = setup();
  const add = <N extends TableNames>(
    table: N,
    row: WithoutSystemFields<Doc<N>>,
  ) => t.run((ctx) => ctx.db.insert(table, row));
  const set = <N extends TableNames>(id: Id<N>, change: Partial<Doc<N>>) =>
    t.run((ctx) => ctx.db.patch(id, change));
  const drop = (id: Id<TableNames>) => t.run((ctx) => ctx.db.delete(id));

  const { id: userId, token } = await person(t, "employee");
  const { id: otherUser, token: hrToken } = await person(t, "hr");
  await set(userId, { workType: "employee" });
  const times = { createdAt: START, expiresAt: START + 60 * MINUTE };
  const sessionId = await t.run(async (ctx) => {
    const sessions = await ctx.db.query("adminSessions").collect();
    const mine = sessions.find((row) => row.userId === userId);
    if (!mine) throw new Error("not signed in");
    return mine._id;
  });
  const otherSession = await add("adminSessions", {
    userId,
    tokenHash: OTHER,
    ...times,
  });

  const [title, createdBy] = ["Example paper", otherUser];
  const paper = {
    title,
    createdBy,
    kind: "sign" as const,
    audience: "employee" as const,
    active: true,
    updatedAt: START,
  };
  const taskId = await add("onboardingTasks", paper);
  const otherTask = await add("onboardingTasks", paper);
  const file = { key: "example-key", sha256: SHA, bytes: 1 };
  const version = {
    taskId,
    title,
    createdBy,
    bucket: "signing" as const,
    file,
    createdAt: START,
  };
  const versionId = await add("onboardingVersions", { ...version, number: 1 });
  const otherVersion = await add("onboardingVersions", {
    ...version,
    number: 2,
  });
  const task = {
    userId,
    taskId,
    versionId,
    kind: "sign" as const,
    order: 0,
    assignedBy: otherUser,
    assignedAt: START,
    state: "open" as const,
  };
  const assignmentId = await add("onboardingAssignments", task);
  const otherAssignment = await add("onboardingAssignments", task);

  const updated = { updatedBy: otherUser, updatedAt: START };
  const settings = await add("signSettings", { signingOn: true, ...updated });
  const signVersion = await add("signVersions", {
    versionId,
    act: "received",
    statement: "I received the example.",
    editionLabel: "1.0",
    editionDate: START,
    pages: 3,
  });
  const consent = (name: string) =>
    add("signConsents", { version: name, wording: "TEST", sha256: OTHER });
  const opened = { userId, assignmentId, versionId, sessionId };
  const releasedAt = START + MINUTE;
  const release = await add("signOpens", { ...opened, releasedAt });
  const checkedAt = START + 2 * MINUTE;
  const checked = { userId, sessionId, assignmentId, releaseId: release };
  const check = await add("signChecks", { ...checked, checkedAt });
  vi.setSystemTime(START + 3 * MINUTE);

  const browser = {
    token,
    assignmentId,
    typedName: " Wanda  Exa\u0301mple ",
    shownSha256: SHA,
    consentVersion: "v1",
  };
  const currentConsentId = await consent("v1");
  const server = { storedSha256: SHA, currentConsentId };
  return {
    t,
    add,
    set,
    drop,
    consent,
    file,
    opened,
    checked,
    checkedAt,
    browser,
    server,
    userId,
    sessionId,
    taskId,
    versionId,
    assignmentId,
    settings,
    signVersion,
    release,
    check,
    otherUser,
    otherSession,
    otherVersion,
    otherAssignment,
    otherTask,
    hrToken,
    ready: () => t.run((ctx) => requireReadyToSign(ctx, browser, server)),
    sign: (change: Partial<typeof browser> = {}) =>
      t.run((ctx) => saveSignature(ctx, { ...browser, ...change }, server)),
    records: () => t.run((ctx) => ctx.db.query("signRecords").collect()),
    /** The person gives their password, for this document or for none. */
    confirm: (assignmentId?: Id<"onboardingAssignments">) =>
      t.mutation(api.signing.confirmPassword, {
        ...{ token, password: "a-long-enough-password", assignmentId },
      }),
  };
}
type Start = Awaited<ReturnType<typeof start>>;

test("a locked person with everything in place: the rows it read, and the newest release", async () => {
  const s = await start();
  const { t, browser, server, ready } = s;
  await expect(
    t.run((ctx) => requireSession(ctx, browser.token)),
  ).rejects.toThrow("Locked.");
  const newest = await s.add("signOpens", {
    ...s.opened,
    releasedAt: START + 2 * MINUTE,
  });
  await s.add("signOpens", { ...s.opened, releasedAt: START });
  await s.set(s.check, { releaseId: newest });
  const row = (_id: string) => expect.objectContaining({ _id });
  const got = await ready();
  expect(got).toEqual({
    person: row(s.userId),
    session: row(s.sessionId),
    assignment: row(s.assignmentId),
    version: row(s.versionId),
    signVersion: row(s.signVersion),
    release: row(newest),
    consent: row(server.currentConsentId),
    passwordCheckedAt: s.checkedAt,
    typedName: browser.typedName,
  });
  expect(JSON.stringify(got)).not.toContain(browser.token);
});

/** For each refusal, what makes only that one thing wrong. */
const wrong: Record<string, Record<string, (s: Start) => unknown>> = {
  "Signing here is off.": {
    "signing is off": (s) => s.set(s.settings, { signingOn: false }),
  },
  "Not signed in.": {
    "signed out": (s) => s.drop(s.sessionId),
    "session ran out": (s) => s.set(s.sessionId, { expiresAt: Date.now() }),
    "account switched off": (s) => s.set(s.userId, { status: "deactivated" }),
  },
  "That task is not open for you.": {
    "someone else's": (s) => s.set(s.assignmentId, { userId: s.otherUser }),
    finished: (s) => s.set(s.assignmentId, { state: "done" }),
    invented: (s) => s.drop(s.assignmentId),
    "not one to sign": (s) => s.set(s.assignmentId, { kind: "acknowledge" }),
  },
  "This document isn't meant for your work type.": {
    "work type changed": (s) => s.set(s.userId, { workType: "contractor" }),
    "no mark for whom it is": (s) => s.set(s.taskId, { audience: undefined }),
    "no work type": (s) => s.set(s.userId, { workType: undefined }),
  },
  "This document can't be signed here.": {
    "only another version has its signVersions row": (s) =>
      s.set(s.signVersion, { versionId: s.otherVersion }),
    "the version belongs to another task": (s) =>
      s.set(s.versionId, { taskId: s.otherTask }),
    "the task isn't one to sign": (s) =>
      s.set(s.taskId, { kind: "acknowledge" }),
  },
  "The document's file has changed.": {
    "other SHA-256 in storage": (s) => {
      s.server.storedSha256 = OTHER;
    },
    "other SHA-256 on the version": (s) =>
      s.set(s.versionId, { file: { ...s.file, sha256: OTHER } }),
  },
  "That isn't the document you have to sign.": {
    "other SHA-256 shown": (s) => {
      s.browser.shownSha256 = OTHER;
    },
  },
  "Open the document first.": {
    "never released": (s) => s.drop(s.release),
    "released only in another session of theirs": (s) =>
      s.set(s.release, { sessionId: s.otherSession }),
    "opened and password checked in one session, signing from a later one":
      async (s) => {
        s.browser.token = "later session";
        const tokenHash = await sha256Hex(s.browser.token);
        await s.set(s.otherSession, { tokenHash });
      },
    "released for another assignment": (s) =>
      s.set(s.release, { assignmentId: s.otherAssignment }),
    "released for another version": (s) =>
      s.set(s.release, { versionId: s.otherVersion }),
    "released to someone else": (s) =>
      s.set(s.release, { userId: s.otherUser }),
    "release dated later than now": (s) =>
      s.set(s.release, { releasedAt: Date.now() + MINUTE }),
  },
  "Give your password again.": {
    "password never checked": (s) => s.drop(s.check),
    "password checked in another session": (s) =>
      s.set(s.check, { sessionId: s.otherSession }),
    "password checked over 10 minutes ago": (s) =>
      vi.setSystemTime(s.checkedAt + 10 * MINUTE + 1),
    "password check dated later than now": (s) =>
      s.set(s.check, { checkedAt: Date.now() + MINUTE }),
    "password changed since the check": (s) =>
      s.set(s.userId, { passwordSetAt: s.checkedAt + 1 }),
    "password set in the same millisecond as the check, then checked for no document":
      async (s) => {
        await s.set(s.userId, { passwordSetAt: s.checkedAt });
        await s.confirm();
      },
    "password checked before the document was opened": (s) =>
      s.set(s.release, { releasedAt: s.checkedAt + 1 }),
    "password checked by someone else, then by them for no document": async (
      s,
    ) => {
      await s.set(s.check, { userId: s.otherUser });
      await s.confirm();
    },
    "password checked for another assignment": (s) =>
      s.set(s.check, { assignmentId: s.otherAssignment }),
    "password checked for another edition": async (s) => {
      const versionId = s.otherVersion;
      const releasedAt = s.checkedAt - 1;
      const row = { ...s.opened, versionId, releasedAt };
      await s.set(s.check, { releaseId: await s.add("signOpens", row) });
    },
    "password checked for an opening dated later than now": async (s) => {
      const row = { ...s.opened, releasedAt: Date.now() + MINUTE };
      await s.set(s.check, { releaseId: await s.add("signOpens", row) });
    },
    "document opened again after the check": (s) =>
      s.add("signOpens", { ...s.opened, releasedAt: s.checkedAt + 1 }),
    "document opened again, saved after the check with an earlier time": (s) =>
      s.add("signOpens", { ...s.opened, releasedAt: s.checkedAt - 1 }),
    "document opened again in the same millisecond as the check": (s) =>
      s.add("signOpens", { ...s.opened, releasedAt: s.checkedAt }),
    "password then checked for another document, in the same millisecond": (
      s,
    ) =>
      s.add("signChecks", {
        ...{ ...s.checked, assignmentId: s.otherAssignment },
        checkedAt: s.checkedAt,
      }),
    "password checked for no document, as in every older row": (s) =>
      s.set(s.check, { assignmentId: undefined, releaseId: undefined }),
  },
  "The consent wording has changed.": {
    "agreed to an older wording": async (s) => {
      s.server.currentConsentId = await s.consent("v2");
    },
    'agreed to "v1 ", not "v1"': (s) => {
      s.browser.consentVersion = "v1 ";
    },
    'agreed to "v1", not "v1 "': async (s) => {
      s.server.currentConsentId = await s.consent("v1 ");
    },
    'agreed to "V1", not "v1"': (s) => {
      s.browser.consentVersion = "V1";
    },
  },
  "Type your name.": {
    "only spaces typed": (s) => {
      s.browser.typedName = "  ";
    },
  },
  "hidden character": {
    "a hidden character in the name": (s) => {
      s.browser.typedName = "Wanda\u200b Exámple";
    },
  },
};
const cases = Object.entries(wrong).flatMap(([refusal, changes]) =>
  Object.entries(changes).map(([what, change]) => ({ what, refusal, change })),
);

test.each(cases)("$what: refused", async ({ refusal, change }) => {
  const s = await start();
  await expect(s.ready()).resolves.toBeTruthy();
  await change(s);
  await expect(s.ready()).rejects.toThrow(refusal);
  await expect(s.sign()).rejects.toThrow(refusal);
});

test("a version whose file has a key alone: refused, and no signature is saved", async () => {
  const s = await start();
  await expect(s.ready()).resolves.toBeTruthy();
  await s.set(s.versionId, { file: { key: s.file.key } });
  // The whole wording: the next check would refuse it too, in other words.
  const refusal = { data: "This document can't be signed here." };
  await expect(s.ready()).rejects.toMatchObject(refusal);
  await expect(s.sign()).rejects.toMatchObject(refusal);
  expect(await s.records()).toEqual([]);
});

test("no work type: a document for contractors can be signed, but not by an owner or developer", async () => {
  const s = await start();
  await expect(s.ready()).resolves.toBeTruthy();
  await s.set(s.userId, { workType: undefined });
  const notSet = "Your work type isn't set yet.";
  for (const role of ["owner", "developer"] as const) {
    await s.set(s.userId, { role });
    for (const audience of ["employee", "contractor"] as const) {
      await s.set(s.taskId, { audience });
      await expect(s.ready(), `${role}, ${audience}`).rejects.toThrow(notSet);
      await expect(s.sign(), `${role}, ${audience}`).rejects.toThrow(notSet);
    }
  }
  expect(await s.records()).toEqual([]);
  // The document is for contractors now.
  await s.set(s.userId, { role: "employee" });
  await expect(s.ready()).resolves.toBeTruthy();
  await s.sign();
  expect(await s.records()).toHaveLength(1);
});

test("a password check dated later than now doesn't hide a good one", async () => {
  const s = await start();
  const checkedAt = Date.now() + MINUTE;
  await s.add("signChecks", { ...s.checked, checkedAt });
  await expect(s.ready()).resolves.toMatchObject({
    passwordCheckedAt: s.checkedAt,
  });
});

test("a release dated later than now doesn't hide a good one", async () => {
  const s = await start();
  const releasedAt = Date.now() + MINUTE;
  await s.add("signOpens", { ...s.opened, releasedAt });
  await expect(s.ready()).resolves.toMatchObject({
    release: { _id: s.release },
  });
});

const thrown = (promise: Promise<unknown>) =>
  promise.then(
    () => "nothing",
    (error) => String(error),
  );

describe("giving the password for one document", () => {
  const again = "Give your password again.";

  test("two of the same edition: it counts for the one it was last given for", async () => {
    const s = await start();
    const [one, two] = [s.assignmentId, s.otherAssignment];
    const releasedAt = START + MINUTE;
    await s.add("signOpens", { ...s.opened, assignmentId: two, releasedAt });
    const sign = (assignmentId: typeof one) => s.sign({ assignmentId });
    await s.confirm(one);
    await expect(s.ready()).resolves.toBeTruthy();
    await expect(sign(two)).rejects.toThrow(again);
    await s.confirm(two);
    await expect(s.ready()).rejects.toThrow(again);
    await sign(two);
    // Never back to the older check, also with the newer one used.
    await expect(sign(one)).rejects.toThrow(again);
    await s.confirm(one);
    await sign(one);
    expect(await s.records()).toHaveLength(2);
  });

  test("the same document given again needs its own", async () => {
    const s = await start();
    await s.confirm(s.assignmentId);
    await s.sign();
    const assignmentId = s.otherAssignment;
    const releasedAt = Date.now();
    await s.add("signOpens", { ...s.opened, assignmentId, releasedAt });
    await expect(s.sign({ assignmentId })).rejects.toThrow(again);
    await s.confirm(assignmentId);
    await s.sign({ assignmentId });
    expect(await s.records()).toHaveLength(2);
  });

  test("it lasts while the document isn't opened again", async () => {
    const s = await start();
    await s.confirm(s.assignmentId);
    const { passwordCheckedAt } = await s.ready();
    expect(passwordCheckedAt).toBeGreaterThan(s.checkedAt);
    vi.setSystemTime(passwordCheckedAt + 9 * MINUTE);
    await expect(s.ready()).resolves.toMatchObject({ passwordCheckedAt });
    await s.add("signOpens", { ...s.opened, releasedAt: Date.now() });
    await expect(s.ready()).rejects.toThrow(again);
    await s.confirm(s.assignmentId);
    await expect(s.ready()).resolves.toBeTruthy();
  });

  test("a later check for no document doesn't end it, or stand in for it", async () => {
    const s = await start();
    expect(await s.confirm()).toEqual({ ok: true });
    await expect(s.ready()).resolves.toMatchObject({
      passwordCheckedAt: s.checkedAt,
    });
    await s.drop(s.check);
    await expect(s.ready()).rejects.toThrow(again);
  });

  test("it works while locked and with signing off, and signing stays refused", async () => {
    const s = await start();
    await s.drop(s.check);
    await s.confirm();
    await expect(s.ready()).rejects.toThrow(again);
    await s.set(s.settings, { signingOn: false });
    expect(await s.confirm(s.assignmentId)).toEqual({ ok: true });
    await expect(s.sign()).rejects.toThrow("Signing here is off.");
    await s.set(s.settings, { signingOn: true });
    await s.sign();
  });
});

describe("saveSignature", () => {
  test("one row with copies of everything, and only its ID and time in the answer", async () => {
    const s = await start();
    const { user, session } = await s.t.run(async (ctx) => ({
      user: await ctx.db.get(s.userId),
      session: await ctx.db.get(s.sessionId),
    }));
    const answer = await s.sign();
    const [record, ...more] = await s.records();
    expect(more).toEqual([]);
    expect(answer).toEqual({
      recordId: record?._id,
      signedAt: record?.signedAt,
    });
    // convex-test may add a millisecond for each call.
    expect(Math.floor(answer.signedAt / MINUTE)).toBe(START / MINUTE + 3);
    expect(record).toEqual({
      _id: expect.any(String),
      _creationTime: expect.any(Number),
      userId: s.userId,
      assignmentId: s.assignmentId,
      versionId: s.versionId,
      signedAt: expect.any(Number),
      schemaVersion: 1,
      accountEmail: "employee@example.com",
      accountName: "employee",
      typedName: " Wanda  Exa\u0301mple ",
      sha256: SHA,
      act: "received",
      statement: "I received the example.",
      consentVersion: "v1",
      consentWording: "TEST",
      releasedAt: START + MINUTE,
      passwordCheckedAt: s.checkedAt,
      sessionId: s.sessionId,
      sessionStartedAt: session?.createdAt,
      passwordSetAt: user?.passwordSetAt,
      passwordSetFrom: "invite",
      earlierPasswordOnRecord: false,
      linkSent: { by: "command line", at: START },
      nameDiffers: true,
      nameChanged: false,
    });

    // Nor does any other table for signing hold one of these.
    const tables = (Object.keys(schema.tables) as TableNames[]).filter((name) =>
      name.startsWith("sign"),
    );
    expect(tables).toContain("signRecords");
    const rows = await s.t.run((ctx) =>
      Promise.all(tables.map((name) => ctx.db.query(name).collect())),
    );
    const secrets = [
      s.browser.token,
      session?.tokenHash,
      user?.passwordHash,
      user?.passwordSalt,
    ];
    for (const secret of secrets) {
      expect(secret).toBeTruthy();
      expect(JSON.stringify([answer, rows])).not.toContain(secret);
    }
  });

  test("signing twice gives the first record, also once finished and switched off", async () => {
    const s = await start();
    const first = await s.sign();
    const rows = await s.records();
    vi.setSystemTime(Date.now() + 50 * MINUTE);
    expect(await s.sign({ typedName: "Otto Sample" })).toEqual(first);
    await s.set(s.assignmentId, { state: "done", finishedAt: Date.now() });
    await s.set(s.settings, { signingOn: false });
    expect(await s.sign({ typedName: "" })).toEqual(first);
    expect(await s.records()).toEqual(rows);
  });

  test("the first record is only for a live session", async () => {
    const s = await start();
    await s.sign();
    await s.set(s.sessionId, { expiresAt: Date.now() });
    await expect(s.sign()).rejects.toThrow("Not signed in.");
  });

  test("someone else's signed assignment is refused just like an invented one", async () => {
    const s = await start();
    await s.sign();
    const token = s.hrToken;
    const theirs = await thrown(s.sign({ token }));
    await s.drop(s.otherAssignment);
    const invented = await thrown(
      s.sign({ token, assignmentId: s.otherAssignment }),
    );
    expect(theirs).toContain("That task is not open for you.");
    expect(theirs).toBe(invented);
  });

  test("renamed, signed, then renamed back: the record keeps both names", async () => {
    const s = await start();
    const rename = (name: string) =>
      s.t.mutation(api.people.setName, {
        token: s.hrToken,
        userId: s.userId,
        name,
      });
    await rename("Wanda Placeholder");
    await s.sign({ typedName: "wanda placeholder" });
    await rename("employee");
    expect(await s.records()).toMatchObject([
      {
        accountName: "Wanda Placeholder",
        typedName: "wanda placeholder",
        nameDiffers: false,
        nameChanged: true,
        earlierName: "employee",
      },
    ]);
  });

  test("no earlier password on record stays so after a reset", async () => {
    const s = await start();
    const first = await s.sign();
    const before = await s.records();
    expect(before).toMatchObject([{ earlierPasswordOnRecord: false }]);
    const { link } = await s.t.mutation(internal.people.prepareLink, {
      token: s.hrToken,
      userId: s.userId,
    });
    vi.setSystemTime(Date.now() + MINUTE);
    const password = "another-made-up-password";
    await s.t.mutation(api.auth.setPassword, {
      token: new URL(link).searchParams.get("token") ?? "",
      password,
    });
    const email = "employee@example.com";
    const login = await s.t.mutation(api.auth.login, { email, password });
    if (!login.token) throw new Error("no sign-in");

    const now = await s.t.run(async (ctx) => {
      const user = await ctx.db.get(s.userId);
      const session = await ctx.db
        .query("adminSessions")
        .withIndex("by_user", (q) => q.eq("userId", s.userId))
        .order("desc")
        .first();
      const assignment = await ctx.db.get(s.assignmentId);
      if (!user || !session || !assignment) throw new Error("a row is missing");
      return await signerEvidence(ctx, user, session, assignment, "");
    });
    expect(now.earlierPasswordOnRecord).toBe(true);
    expect(await s.sign({ token: login.token })).toEqual(first);
    expect(await s.records()).toEqual(before);
  });

  test("a retired task that is still open can be signed", async () => {
    const s = await start();
    await s.set(s.taskId, { active: false });
    const { recordId } = await s.sign();
    expect(await s.records()).toMatchObject([{ _id: recordId }]);
  });

  /** Signs, then gives the other assignment a correction of that record. */
  async function askedAgain() {
    const s = await start();
    const { recordId: oldRecordId } = await s.sign();
    const assignmentId = s.otherAssignment;
    const opened = { ...s.opened, assignmentId, releasedAt: START };
    const releaseId = await s.add("signOpens", opened);
    const checkedAt = Date.now();
    const checked = { ...s.checked, assignmentId, releaseId, checkedAt };
    await s.add("signChecks", checked);
    const correct = () =>
      s.add("signCorrections", {
        assignmentId,
        oldRecordId,
        reason: "TEST reason",
        askedBy: s.otherUser,
        askedAt: START,
      });
    return {
      ...s,
      oldRecordId,
      correct,
      again: () => s.sign({ assignmentId }),
    };
  }

  test("the same edition through two assignments: two records, the first unchanged", async () => {
    const s = await askedAgain();
    const [first] = await s.records();
    const { recordId } = await s.again();
    const [still, second, ...more] = await s.records();
    expect(more).toEqual([]);
    expect(still).toEqual(first);
    expect(second).toMatchObject({ _id: recordId, versionId: s.versionId });
    expect(second).not.toHaveProperty("replaces");
    expect(second).not.toHaveProperty("reason");
  });

  test("a correction is copied, also for a newer edition, and the old record stays", async () => {
    const s = await askedAgain();
    const [first] = await s.records();
    await s.correct();
    await s.set(s.oldRecordId, { versionId: s.otherVersion });
    await s.again();
    expect(await s.records()).toMatchObject([
      { ...first, versionId: s.otherVersion },
      { replaces: s.oldRecordId, reason: "TEST reason" },
    ]);
  });

  test("replaces, reason and evidence can't be passed in", async () => {
    const s = await start();
    const extra = {
      replaces: "made up",
      reason: "made up",
      nameDiffers: false,
      signedAt: 1,
      earlierPasswordOnRecord: true,
    };
    const { signedAt } = await s.sign(extra as object);
    expect(signedAt).not.toBe(extra.signedAt);
    const [record] = await s.records();
    expect(record).toMatchObject({
      nameDiffers: true,
      signedAt,
      earlierPasswordOnRecord: false,
    });
    expect(JSON.stringify(record)).not.toContain("made up");
  });

  test.each<[string, (s: Awaited<ReturnType<typeof askedAgain>>) => unknown]>([
    ["another person's", (s) => s.set(s.oldRecordId, { userId: s.otherUser })],
    ["for another task", (s) => s.set(s.otherVersion, { taskId: s.otherTask })],
  ])("a correction of a record that is %s is refused", async (_, change) => {
    const s = await askedAgain();
    await s.correct();
    await s.set(s.oldRecordId, { versionId: s.otherVersion });
    await change(s);
    await expect(s.again()).rejects.toThrow(
      "This document can't be signed here.",
    );
    await expect(s.records()).resolves.toHaveLength(1);
  });
});
