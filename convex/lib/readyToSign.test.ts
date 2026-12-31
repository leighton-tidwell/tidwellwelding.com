import type { FunctionArgs, WithoutSystemFields } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fingerprint, pageTexts } from "../../src/lib/signed-pdf/page-texts";
import { api, internal } from "../_generated/api";
import type { Doc, Id, TableNames } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { sha256Hex } from "../auth";
import schema from "../schema";
import { approvedConsent, person, setup } from "../testing.setup";
import { requireSession } from "./access";
import { ARGS_REFUSED } from "./server";
import {
  requireReadyToSign,
  saveConsent,
  saveSignature,
  signerEvidence,
} from "./signing";

// As it will be once open tasks lock the console, for everybody in this file.
vi.mock("./access", async (original) => ({
  ...(await original<typeof import("./access")>()),
  requireSession: async () => {
    throw new Error("Locked.");
  },
}));

/** What the tests change in the mocks below. */
const fake = vi.hoisted(() => ({
  /** The checked wording. Nothing: the real one, which is a draft. */
  wording: undefined as { version: string; wording: string } | undefined,
  /** What `checkedWording` was given, for each call. */
  given: [] as unknown[][],
  /** What goes wrong after the record is added. */
  fails: "" as "" | "record ID" | "time" | "audit line",
}));
vi.mock("./consent", async (original) => {
  const real = await original<typeof import("./consent")>();
  const checkedWording = async (...given: []) => {
    fake.given.push(given);
    if (!fake.wording) return await real.checkedWording(...given);
    return { ...fake.wording, sha256: await sha256Hex(fake.wording.wording) };
  };
  return { ...real, checkedWording };
});
vi.mock("./audit", async (original) => {
  const real = await original<typeof import("./audit")>();
  const writeAudit: typeof real.writeAudit = async (...args) => {
    if (fake.fails === "audit line") throw new Error("No audit line");
    return await real.writeAudit(...args);
  };
  return { ...real, writeAudit };
});
vi.mock("../../src/lib/signed-pdf/page-texts", async (original) => {
  const real =
    await original<typeof import("../../src/lib/signed-pdf/page-texts")>();
  return {
    ...real,
    isRecordId: (id: string) =>
      fake.fails !== "record ID" && real.isRecordId(id),
    isPageTime: (ms: number) => fake.fails !== "time" && real.isPageTime(ms),
  };
});

const MINUTE = 60 * 1000;
const START = Date.UTC(2027, 2, 15, 16);
const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);

beforeEach(() => {
  // Without a timer the job for the lasting copy is planned but never starts.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(START);
  Object.assign(fake, {
    wording: { version: "v1", wording: "TEST" },
    given: [],
    fails: "",
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const TABLES = Object.keys(schema.tables) as TableNames[];
const STATEMENT = "I received the example.";
type Sent = FunctionArgs<typeof internal.signing.recordSignature>;

/** A contractor with everything in place to sign one made-up document. The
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
  await set(userId, { workType: "contractor" });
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
    audience: "contractor" as const,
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
    statement: STATEMENT,
    editionLabel: "1.0",
    editionDate: START,
    pages: 3,
    ...(await approvedConsent()),
  });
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
    typedName: " Wanda Exa\u0301mple ",
    shownSha256: SHA,
    act: "received",
    statementSha256: await sha256Hex(STATEMENT),
    consentVersion: "v1",
    consentSha256: await sha256Hex("TEST"),
  };
  const server = { storedSha256: SHA };

  /** What it gives, with all it saved undone. */
  const undone = async <R>(work: (ctx: MutationCtx) => Promise<R>) => {
    const done: R[] = [];
    const undo = new Error("undo");
    await t
      .run(async (ctx) => {
        done.push(await work(ctx));
        throw undo;
      })
      .catch((error) => {
        if (error !== undo) throw error;
      });
    return done[0] as R;
  };
  const read = async (ctx: MutationCtx, change: Partial<typeof browser>) => {
    const { version, wording } = fake.wording ?? { version: "", wording: "" };
    return await requireReadyToSign(
      ctx,
      { ...browser, ...change },
      { ...server, currentConsentId: await saveConsent(ctx, version, wording) },
    );
  };
  /** The fingerprint of the page's texts, as our server code works it out from
   * the rows before it calls the mutation. */
  const texts = (change: Partial<typeof browser> = {}) =>
    undone(async (ctx) => {
      const now = await read(ctx, change);
      const correction = await ctx.db
        .query("signCorrections")
        .withIndex("by_assignment", (q) =>
          q.eq("assignmentId", now.assignment._id),
        )
        .unique();
      const old = correction && (await ctx.db.get(correction.oldRecordId));
      return await fingerprint(
        pageTexts({
          recordId: "stand-in",
          signedAt: START,
          title: now.version.title,
          editionLabel: now.signVersion.editionLabel,
          editionDate: now.signVersion.editionDate,
          sha256: SHA,
          act: now.signVersion.act,
          statement: now.signVersion.statement,
          consentWording: now.consent.wording,
          consentVersion: now.consent.version,
          typedName: now.typedName,
          accountName: now.person.name,
          accountEmail: now.person.email,
          releasedAt: now.release.releasedAt,
          passwordCheckedAt: now.passwordCheckedAt,
          replaces: old
            ? { recordId: old._id, signedAt: old.signedAt }
            : undefined,
        }),
      );
    });
  const send = (sent: Partial<Sent> = {}) =>
    t.mutation(internal.signing.recordSignature, {
      ...{ ...browser, ...server, textsSha256: OTHER },
      ...sent,
    });
  return {
    t,
    add,
    set,
    drop,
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
    ready: () => undone((ctx) => read(ctx, {})),
    texts,
    send,
    /** Where there is nothing to sign, any fingerprint has to do. */
    sign: async (change: Partial<typeof browser> = {}) =>
      await send({
        ...change,
        textsSha256: await texts(change).catch(() => OTHER),
      }),
    /** Every row of every table. */
    rows: () =>
      t.run(async (ctx) =>
        Object.fromEntries(
          await Promise.all(
            TABLES.map(async (name) => [
              name,
              await ctx.db.query(name).collect(),
            ]),
          ),
        ),
      ),
    records: () => t.run((ctx) => ctx.db.query("signRecords").collect()),
    /** The work that was planned, for any time. */
    planned: () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).map(
          ({ name, args }) => ({ name, args }),
        ),
      ),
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
  const { t, browser, ready } = s;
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
    consent: expect.objectContaining({ version: "v1", wording: "TEST" }),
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
    "work type changed": (s) => s.set(s.userId, { workType: "employee" }),
    "no mark for whom it is": (s) => s.set(s.taskId, { audience: undefined }),
  },
  "You can't open or sign this document with this account. Tell the office.": {
    "no work type": (s) => s.set(s.userId, { workType: undefined }),
    "an employee, for a document for both": async (s) => {
      await s.set(s.userId, { workType: "employee" });
      await s.set(s.taskId, { audience: "both" });
    },
    "an owner by now": (s) => s.set(s.userId, { role: "owner" }),
    "a developer by now": (s) => s.set(s.userId, { role: "developer" }),
    "the account in the owner's setting": (s) =>
      vi.stubEnv("ADMIN_OWNER_ID", s.userId),
    "the account in the second setting": (s) =>
      vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", s.userId),
    "given by themselves": (s) =>
      s.set(s.assignmentId, { assignedBy: s.userId }),
  },
  "This document can't be signed here. Tell the office.": {
    "only another version has its signVersions row": (s) =>
      s.set(s.signVersion, { versionId: s.otherVersion }),
    "the version belongs to another task": (s) =>
      s.set(s.versionId, { taskId: s.otherTask }),
    "the task isn't one to sign": (s) =>
      s.set(s.taskId, { kind: "acknowledge" }),
    "the version is a video's": (s) =>
      s.set(s.taskId, { kind: "video", audience: undefined }),
  },
  "The document's file has changed.": {
    "other SHA-256 in storage": (s) => {
      s.server.storedSha256 = OTHER;
    },
    "other SHA-256 on the version": (s) =>
      s.set(s.versionId, { file: { ...s.file, sha256: OTHER } }),
  },
  "That isn't the document you have to sign. Open it again.": {
    "other SHA-256 shown": (s) => {
      s.browser.shownSha256 = OTHER;
    },
  },
  "The statement has changed.": {
    "other statement shown": (s) => {
      s.browser.statementSha256 = OTHER;
    },
    "other statement by now": (s) =>
      s.set(s.signVersion, { statement: `${STATEMENT} ` }),
    'agreed shown, not "received"': (s) => {
      s.browser.act = "agreed";
    },
    'agreed by now, not "received"': (s) =>
      s.set(s.signVersion, { act: "agreed" }),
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
    "document opened twice in the same millisecond": (s) =>
      s.add("signOpens", { ...s.opened, releasedAt: START + MINUTE }),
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
  "This document has to be approved again before it can be opened or signed.": {
    "approved with another version of the consent wording": (s) =>
      s.set(s.signVersion, { consentVersion: "0" }),
    "approved with other words under the same version": (s) =>
      s.set(s.signVersion, { consentSha256: OTHER }),
  },
  "The consent wording has changed.": {
    "agreed to an older wording": () => {
      fake.wording = { version: "v2", wording: "TEST" };
    },
    "other wording shown for this version": (s) => {
      s.browser.consentSha256 = OTHER;
    },
    'agreed to "v1 ", not "v1"': (s) => {
      s.browser.consentVersion = "v1 ";
    },
    'agreed to "v1", not "v1 "': () => {
      fake.wording = { version: "v1 ", wording: "TEST" };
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
  // As if it went wrong between our server code's own check and the mutation.
  const textsSha256 = await s.texts();
  await change(s);
  await expect(s.ready()).rejects.toThrow(refusal);
  const before = await s.rows();
  await expect(s.send({ ...s.browser, textsSha256 })).rejects.toThrow(refusal);
  expect(await s.rows()).toEqual(before);
});

test("a version whose file has a key alone: refused, and no signature is saved", async () => {
  const s = await start();
  await expect(s.ready()).resolves.toBeTruthy();
  await s.set(s.versionId, { file: { key: s.file.key } });
  // The whole wording: the next check would refuse it too, in other words.
  const refusal = {
    data: "This document can't be signed here. Tell the office.",
  };
  await expect(s.ready()).rejects.toMatchObject(refusal);
  await expect(s.sign()).rejects.toMatchObject(refusal);
  expect(await s.records()).toEqual([]);
});

test("no work type: nothing can be signed, whatever the role, until contractor is saved", async () => {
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
  await expect(s.ready()).rejects.toThrow("with this account");
  await expect(s.sign()).rejects.toThrow("with this account");
  expect(await s.records()).toEqual([]);
  await s.set(s.userId, { workType: "contractor" });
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
    const textsSha256 = await s.texts();
    const answer = await s.sign();
    const [record, ...more] = await s.records();
    expect(more).toEqual([]);
    expect(answer).toEqual({
      recordId: record?._id,
      signedAt: record?.signedAt,
      created: true,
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
      layoutVersion: 1,
      textsSha256,
      accountEmail: "employee@example.com",
      accountName: "employee",
      typedName: " Wanda Exa\u0301mple ",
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
    const tables = TABLES.filter((name) => name.startsWith("sign"));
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
    const again = { ...first, created: false };
    await s.set(s.settings, { signingOn: false });
    const rows = await s.rows();
    vi.setSystemTime(Date.now() + 50 * MINUTE);
    expect(await s.sign({ typedName: "Otto Sample" })).toEqual(again);
    expect(await s.sign({ typedName: "" })).toEqual(again);
    fake.wording = undefined;
    expect(await s.sign()).toEqual(again);
    expect(await s.rows()).toEqual(rows);
  });

  test("the record, the finished task and one audit line come together, also for two presses at once", async () => {
    const s = await start();
    const before = await s.rows();
    const textsSha256 = await s.texts();
    const answers = await Promise.all([
      s.send({ textsSha256 }),
      s.send({ textsSha256 }),
    ]);
    expect(answers.map(({ created }) => created).sort()).toEqual([false, true]);
    expect(new Set(answers.map(({ recordId }) => recordId)).size).toBe(1);
    const after = await s.rows();
    const {
      signRecords,
      signConsents,
      auditLog,
      onboardingAssignments,
      signCopyJobs,
      ...rest
    } = after;
    expect(before).toMatchObject(rest);
    expect(signRecords).toHaveLength(1);
    // The second press adds no job, and plans none.
    expect(signCopyJobs).toEqual([
      {
        _id: expect.any(String),
        _creationTime: expect.any(Number),
        recordId: signRecords?.[0]?._id,
        queuedAt: signRecords?.[0]?.signedAt,
        tries: 0,
      },
    ]);
    expect(await s.planned()).toEqual([
      {
        name: "signedCopies:start",
        args: [{ jobId: signCopyJobs?.[0]?._id, tries: 0 }],
      },
    ]);
    expect(signConsents).toMatchObject([
      { version: "v1", wording: "TEST", sha256: s.browser.consentSha256 },
    ]);
    const [mine, other] = before.onboardingAssignments ?? [];
    expect(onboardingAssignments).toEqual([
      { ...mine, state: "done", finishedAt: expect.any(Number) },
      other,
    ]);
    expect(auditLog?.slice(0, -1)).toEqual(before.auditLog);
    expect(auditLog?.at(-1)).toMatchObject({
      actorId: s.userId,
      action: "onboarding.finished",
      targetId: s.userId,
      after: {
        assignmentId: s.assignmentId,
        taskId: s.taskId,
        versionId: s.versionId,
      },
    });
  });

  test.each(["record ID", "time", "audit line"] as const)(
    "when the %s goes wrong, nothing is kept",
    async (what) => {
      const s = await start();
      const textsSha256 = await s.texts();
      const before = await s.rows();
      fake.fails = what;
      await expect(s.send({ textsSha256 })).rejects.toThrow(
        what === "audit line"
          ? "No audit line"
          : "The record's ID or time doesn't fit the page",
      );
      expect(await s.rows()).toEqual(before);
      fake.fails = "";
      expect(await s.send({ textsSha256 })).toMatchObject({ created: true });
    },
  );

  test("when the job for the lasting copy can't be planned, nothing is kept", async () => {
    const s = await start();
    const textsSha256 = await s.texts();
    const before = await s.rows();
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(() => {
      throw new Error("Not planned");
    });
    await expect(s.send({ textsSha256 })).rejects.toThrow("Not planned");
    expect(await s.rows()).toEqual(before);
    timer.mockRestore();
    expect(await s.send({ textsSha256 })).toMatchObject({ created: true });
  });

  test("the consent wording is asked for with no arguments, and a draft is refused", async () => {
    const s = await start();
    const textsSha256 = await s.texts();
    const before = await s.rows();
    fake.wording = undefined;
    await expect(s.send({ textsSha256 })).rejects.toThrow(
      "The wording to agree to before signing is still a draft.",
    );
    expect(await s.rows()).toEqual(before);
    expect(fake.given).toEqual([[]]);
  });

  test("other wording saved for the current version: refused, and nothing is saved", async () => {
    const s = await start();
    const textsSha256 = await s.texts();
    const wording = "TEST, changed";
    const saved = { version: "v1", wording, sha256: await sha256Hex(wording) };
    await s.add("signConsents", saved);
    const before = await s.rows();
    await expect(s.send({ textsSha256 })).rejects.toThrow(
      "the consent wording isn't the one saved for its version",
    );
    expect(await s.rows()).toEqual(before);
  });

  test.each<[string, (s: Start) => unknown]>([
    ["title", (s) => s.set(s.versionId, { title: "Other paper" })],
    ["edition", (s) => s.set(s.signVersion, { editionLabel: "1.1" })],
    ["edition's date", (s) => s.set(s.signVersion, { editionDate: 0 })],
    ["account's name", (s) => s.set(s.userId, { name: "Otto Sample" })],
    ["account's email", (s) => s.set(s.userId, { email: "o@example.com" })],
    [
      "typed name",
      (s) => {
        s.browser.typedName = "Otto Sample";
      },
    ],
  ])(
    "another %s than on the page that was checked: refused, and nothing is saved",
    async (_, change) => {
      const s = await start();
      const textsSha256 = await s.texts();
      await change(s);
      const before = await s.rows();
      const { typedName } = s.browser;
      await expect(s.send({ typedName, textsSha256 })).rejects.toThrow(
        "Something changed just now. Try again.",
      );
      expect(await s.rows()).toEqual(before);
      expect(await s.sign()).toMatchObject({ created: true });
    },
  );

  const unprintable = (label: string) =>
    `This can't be signed here, because a text doesn't fit the signature page: "${label}". Nothing was signed. Tell the office.`;
  const OTHER_NAME =
    "The name has a character that can't be printed. Type it without that, or ask the office for paper.";
  const SPACES =
    "Type your name instead of pasting it, with one ordinary space between its parts and none before or after.";
  test.each<[string, string, (s: Start) => unknown]>([
    [
      "typed name",
      OTHER_NAME,
      (s) => {
        s.browser.typedName = "Wanda 😀";
      },
    ],
    [
      "typed name's spaces",
      SPACES,
      (s) => {
        s.browser.typedName = "Wanda  Example";
      },
    ],
    [
      "typed name's no-break space",
      SPACES,
      (s) => {
        s.browser.typedName = "Wanda\u00a0Example";
      },
    ],
    [
      "typed name's two spaces before it",
      SPACES,
      (s) => {
        s.browser.typedName = "  Wanda Example";
      },
    ],
    [
      "typed name's no-break space after it",
      SPACES,
      (s) => {
        s.browser.typedName = "Wanda Example\u00a0";
      },
    ],
    [
      "account's name",
      unprintable("Name on the account"),
      (s) => s.set(s.userId, { name: "Wanda 😀" }),
    ],
    [
      "account's email, too long",
      unprintable("Email of the account"),
      (s) => s.set(s.userId, { email: "a".repeat(100_001) }),
    ],
    [
      "title",
      unprintable("Document"),
      (s) => s.set(s.versionId, { title: "Paper 😀" }),
    ],
    [
      "edition",
      unprintable("Edition"),
      (s) => s.set(s.signVersion, { editionLabel: "1 😀" }),
    ],
    [
      "statement",
      unprintable("Statement"),
      async (s) => {
        const statement = "I agree 😀";
        await s.set(s.signVersion, { statement });
        s.browser.statementSha256 = await sha256Hex(statement);
      },
    ],
    [
      "consent wording",
      unprintable("Consent to sign electronically"),
      async (s) => {
        fake.wording = { version: "v1", wording: "TEST 😀" };
        s.browser.consentSha256 = await sha256Hex(fake.wording.wording);
      },
    ],
    [
      "consent version",
      unprintable("Version of the consent"),
      (s) => {
        s.browser.consentVersion = "1 😀";
        fake.wording = { version: "1 😀", wording: "TEST" };
      },
    ],
  ])(
    "%s that can't be printed: refused without repeating it, and nothing is saved",
    async (_, refusal, change) => {
      const s = await start();
      await change(s);
      const before = await s.rows();
      const textsSha256 = await s.texts();
      await expect(s.send({ ...s.browser, textsSha256 })).rejects.toMatchObject(
        { data: refusal },
      );
      expect(await s.rows()).toEqual(before);
    },
  );

  test("100 pages can be signed, and 101 can't", async () => {
    const s = await start();
    const signWith = async (lines: number) => {
      const wording = "a\n".repeat(lines - 1).concat("a");
      const version = `${lines}`;
      fake.wording = { version, wording };
      return await s.sign({
        consentVersion: version,
        consentSha256: await sha256Hex(wording),
      });
    };
    const most = 4677; // The next line starts page 101.
    const before = await s.rows();
    await expect(signWith(most + 1)).rejects.toMatchObject({
      data: "This can't be signed here, because the signed copy would be too long. Nothing was signed. Tell the office.",
    });
    expect(await s.rows()).toEqual(before);
    expect(await signWith(most)).toMatchObject({ created: true });
  });

  test("a typed name that is too long is refused before anything else is done with it", async () => {
    const s = await start();
    const normalize = vi.spyOn(String.prototype, "normalize");
    const normalized = () => normalize.mock.contexts.map(String);
    const long = "a".repeat(401);
    const before = await s.rows();
    await expect(s.sign({ typedName: long })).rejects.toThrow(
      "Keep the name to 100 characters or fewer.",
    );
    expect(await s.rows()).toEqual(before);
    expect(normalized()).not.toContain(long);
    await s.sign({ typedName: "a".repeat(100) });
    expect(normalized()).toContain("a".repeat(100));
  });

  test("only what it asks for can be passed in, and an ID only as it is", async () => {
    const s = await start();
    const { assignmentId, userId } = s;
    const before = await s.rows();
    const wrongArgs = {
      currentConsentId: "a",
      wording: "TEST",
      checked: true,
      signedAt: 1,
      recordId: "a",
      replaces: "a",
      layoutVersion: 1,
    };
    for (const [name, value] of Object.entries(wrongArgs)) {
      const sent = s.send({ [name]: value });
      await expect(sent, name).rejects.toThrow(ARGS_REFUSED);
    }
    for (const id of [`${assignmentId} `, assignmentId.toUpperCase(), userId]) {
      const sent = s.send({ assignmentId: id as typeof assignmentId });
      await expect(sent, id).rejects.toThrow(ARGS_REFUSED);
    }
    expect(await s.rows()).toEqual(before);
  });

  test("an agreed document, by an account without a name: the record has none", async () => {
    const s = await start();
    const act = "agreed";
    await s.set(s.signVersion, { act });
    await s.set(s.userId, { name: "no name" });
    const textsSha256 = await s.texts({ act });
    await s.set(s.userId, { name: undefined });
    // The page prints the same for both.
    await s.send({ act, textsSha256 });
    const [record] = await s.records();
    expect(record).toMatchObject({ act });
    expect(record).not.toHaveProperty("accountName");
  });

  test('an account named "no name" keeps that name in the record', async () => {
    const s = await start();
    await s.set(s.userId, { name: "no name" });
    await s.sign();
    expect(await s.records()).toMatchObject([{ accountName: "no name" }]);
  });

  test("a task with a refusal on record can still be signed, and keeps it", async () => {
    const s = await start();
    const refusal = {
      by: s.otherUser,
      at: START,
      givenOn: START,
      how: "screen" as const,
      witness: { name: "Otto Sample" },
    };
    await s.set(s.assignmentId, { refusal });
    await s.sign();
    const row = await s.t.run((ctx) => ctx.db.get(s.assignmentId));
    expect(row).toMatchObject({ state: "done", refusal });
  });

  test("the title and edition are the version's own, also after a newer one", async () => {
    const s = await start();
    const textsSha256 = await s.texts();
    await s.set(s.taskId, { title: "Newer title" });
    await s.set(s.otherVersion, { title: "Newer title" });
    await s.add("signVersions", {
      versionId: s.otherVersion,
      act: "agreed",
      statement: "I agree.",
      editionLabel: "2.0",
      editionDate: START + MINUTE,
      pages: 1,
      ...(await approvedConsent()),
    });
    // The page is still the one that was checked, title and edition included.
    await s.send({ textsSha256 });
    expect(await s.records()).toMatchObject([
      { versionId: s.versionId, act: "received", statement: STATEMENT },
    ]);
  });

  test("the first record is only for a live session", async () => {
    const s = await start();
    const first = await s.sign();
    await s.set(s.userId, { status: "deactivated" });
    await expect(s.sign()).rejects.toThrow("Not signed in.");
    await s.set(s.userId, { status: "active" });
    expect(await s.sign()).toEqual({ ...first, created: false });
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

  test("a reset sent in the middle stops nothing until its link is used", async () => {
    const s = await start();
    const sent = await s.t.mutation(internal.people.prepareLink, {
      token: s.hrToken,
      userId: s.userId,
    });
    if (!("link" in sent)) throw new Error("no link");
    expect(await s.ready()).toBeTruthy();
    await s.t.mutation(api.auth.setPassword, {
      token: new URL(sent.link).searchParams.get("token") ?? "",
      password: "another-made-up-password",
    });
    expect(await thrown(s.sign())).toContain("Not signed in.");
    expect(await s.records()).toEqual([]);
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
    const sent = await s.t.mutation(internal.people.prepareLink, {
      token: s.hrToken,
      userId: s.userId,
    });
    if (!("link" in sent)) throw new Error("no link");
    const { link } = sent;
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
    expect(await s.sign({ token: login.token })).toEqual({
      ...first,
      created: false,
    });
    expect(await s.records()).toEqual(before);
  });

  test("a retired task that is still open can be signed", async () => {
    const s = await start();
    await s.set(s.taskId, { active: false });
    const { recordId } = await s.sign();
    expect(await s.records()).toMatchObject([{ _id: recordId }]);
  });

  /** Signs, then gets the other assignment ready to sign. `correct()` makes that
   * one a correction of the record. */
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
      assignmentId,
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
    const [old, second, ...more] = await s.records();
    expect(more).toEqual([]);
    expect(old).toEqual({ ...first, versionId: s.otherVersion });
    expect(second).toMatchObject({
      replaces: s.oldRecordId,
      reason: "TEST reason",
    });
  });

  test("the job for the copy reads the texts that were signed, also of a correction", async () => {
    const s = await askedAgain();
    await s.correct();
    await s.again();
    const jobs = (await s.rows()).signCopyJobs ?? [];
    expect(jobs).toHaveLength(2);
    for (const { _id: jobId } of jobs) {
      const read = await s.t.query(internal.signedCopies.load, {
        jobId: jobId as Id<"signCopyJobs">,
      });
      if (!read) throw new Error("nothing read");
      expect(await fingerprint(pageTexts(read.facts))).toBe(
        read.facts.textsSha256,
      );
    }
  });

  test("a correction asked for after the page was checked: refused, and nothing is saved", async () => {
    const s = await askedAgain();
    const { assignmentId } = s;
    const textsSha256 = await s.texts({ assignmentId });
    await s.correct();
    const before = await s.rows();
    await expect(s.send({ assignmentId, textsSha256 })).rejects.toThrow(
      "Something changed just now. Try again.",
    );
    expect(await s.rows()).toEqual(before);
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
    const textsSha256 = await s.texts();
    const { signedAt } = await s.t.run(async (ctx) =>
      saveSignature(
        ctx,
        { ...s.browser, ...(extra as object) },
        { ...s.server, textsSha256, ...(extra as object) },
      ),
    );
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
      "This document can't be signed here. Tell the office.",
    );
    await expect(s.records()).resolves.toHaveLength(1);
  });
});
