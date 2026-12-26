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
  const check = await add("signChecks", { userId, sessionId, checkedAt });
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
  },
  "Your work type isn't set yet.": {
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

test("a password check dated later than now doesn't hide a good one", async () => {
  const s = await start();
  const { userId, sessionId } = s;
  const checkedAt = Date.now() + MINUTE;
  await s.add("signChecks", { userId, sessionId, checkedAt });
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
    await s.add("signOpens", { ...s.opened, assignmentId, releasedAt: START });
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
