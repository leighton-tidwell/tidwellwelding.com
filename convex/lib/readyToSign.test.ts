import type { WithoutSystemFields } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Doc, Id, TableNames } from "../_generated/dataModel";
import { sha256Hex } from "../auth";
import { person, setup } from "../testing.setup";
import { requireSession } from "./access";
import { requireReadyToSign } from "./signing";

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
  const { id: otherUser } = await person(t, "hr");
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
  const taskId = await add("onboardingTasks", {
    title,
    createdBy,
    kind: "sign",
    audience: "employee",
    active: true,
    updatedAt: START,
  });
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
    ready: () => t.run((ctx) => requireReadyToSign(ctx, browser, server)),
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
  },
  "Give your password again.": {
    "password never checked": (s) => s.drop(s.check),
    "password checked in another session": (s) =>
      s.set(s.check, { sessionId: s.otherSession }),
    "password checked over 10 minutes ago": (s) =>
      vi.setSystemTime(s.checkedAt + 10 * MINUTE + 1),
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
});
