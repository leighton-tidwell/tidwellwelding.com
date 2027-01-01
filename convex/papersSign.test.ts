import {
  type FunctionArgs,
  getFunctionName,
  type WithoutSystemFields,
} from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { sha256Hex } from "./auth";
import { NO_ROLE_MESSAGE } from "./lib/permissions";
import { ARGS_REFUSED } from "./lib/server";
import { prepareSignature } from "./lib/signing";
import { sign } from "./papers";
import schema from "./schema";
import { approvedConsent, argsOf, person, setup } from "./testing.setup";

// As it will be once open tasks lock the console, for everybody in this file.
vi.mock("./lib/access", async (original) => ({
  ...(await original<typeof import("./lib/access")>()),
  requireSession: async () => {
    throw new Error("Locked.");
  },
}));

const DRAFT = "Still a draft.";
/** What the tests change in the mocks below. */
const fake = vi.hoisted(() => ({
  /** The checked wording. Nothing: it is a draft. */
  wording: undefined as string | undefined,
  /** What `checkedWording` was given, for each call. */
  given: [] as unknown[][],
  noAuditLine: false,
}));
vi.mock("./lib/consent", async (original) => {
  const real = await original<typeof import("./lib/consent")>();
  const checkedWording = async (...given: []) => {
    fake.given.push(given);
    const { wording } = fake;
    if (wording === undefined) throw new ConvexError(DRAFT);
    return { version: "v1", wording, sha256: await sha256Hex(wording) };
  };
  return { ...real, checkedWording };
});
vi.mock("./lib/audit", async (original) => {
  const real = await original<typeof import("./lib/audit")>();
  const writeAudit: typeof real.writeAudit = async (...args) => {
    if (fake.noAuditLine) throw new Error("No row in auditLog");
    return await real.writeAudit(...args);
  };
  return { ...real, writeAudit };
});

const MINUTE = 60 * 1000;
const FOUR_MIB = 4_194_304;
const START = Date.UTC(2027, 2, 15, 16);
const PASSWORD = "a-long-enough-password";
const STATEMENT = "I received the example.";
const NOT_OPEN = "That task is not open for you.";
const CHANGED = "The document's file has changed. Tell the office.";
const CANT_SIGN_HERE = "This document can't be signed here. Tell the office.";
const NOT_YOU =
  "You can't open or sign this document with this account. Tell the office.";
const APPROVE_AGAIN =
  "This document has to be approved again before it can be opened or signed. Tell the office.";
const WITHDRAWN =
  "This document was withdrawn, so it can't be opened or signed. Tell the office.";
const OTHER_WORK_TYPE =
  "This document isn't meant for your work type. The owner can close this task.";
const PASSWORD_AGAIN = "Give your password again.";
const TOO_BIG = "This document is too big to sign here. Tell the office.";
const TOO_MANY =
  "You have tried to sign too many times. Try again in 15 minutes.";
const TOO_LONG = "Keep the name to 100 characters or fewer.";
const SPACES =
  "Type your name instead of pasting it, with one ordinary space between its parts and none before or after.";
const UNPRINTABLE =
  "The name has a character that can't be printed. Type it without that, or ask the office for paper.";
const UNKNOWN =
  "Something went wrong. Open this document again to see whether it was signed.";
const doesNotFit = (label: string) =>
  `This can't be signed here, because a text doesn't fit the signature page: "${label}". Nothing was signed. Tell the office.`;

beforeEach(() => {
  // Without a timer the job for the lasting copy is planned but never starts.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(START);
  // The limiter's first window starts at a random moment in the last 15
  // minutes. This makes it start now, so that it can't end during a test.
  vi.spyOn(Math, "random").mockReturnValue(0);
  Object.assign(fake, { wording: "TEST", given: [], noAuditLine: false });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const TABLES = Object.keys(schema.tables) as TableNames[];
type Sent = FunctionArgs<typeof api.papers.sign>;

/** A contractor who opened a made-up document and gave their password for it, both
 * through the real functions. */
async function start(content: BlobPart = "A made-up paper. é") {
  const t = setup();
  const { id: userId, token } = await person(t, "employee");
  const other = await person(t, "manager");
  const { id: giver } = await person(t, "owner");
  const blob = new Blob([content]);
  const sha256 = await sha256Hex(await blob.arrayBuffer());
  const rows = await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(blob);
    for (const id of [userId, other.id]) {
      await ctx.db.patch(id, { workType: "contractor" });
    }
    const by = { createdBy: other.id, title: "Example paper" };
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ ...by, kind: "sign", audience: "both", active: true },
      updatedAt: START,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...{ ...by, taskId, number: 1, bucket: "signing", createdAt: START },
      file: { key: storageId, sha256, bytes: blob.size },
    });
    const signVersion = await ctx.db.insert("signVersions", {
      ...{ versionId, act: "received", statement: STATEMENT },
      ...{ editionLabel: "1.0", editionDate: START, pages: 3 },
      ...(await approvedConsent()),
    });
    const task = {
      ...{ taskId, versionId, order: 0, assignedBy: giver },
      kind: "sign" as const,
      state: "open" as const,
      assignedAt: START,
    };
    const assignmentId = await ctx.db.insert("onboardingAssignments", {
      ...{ ...task, userId },
    });
    const theirs = await ctx.db.insert("onboardingAssignments", {
      ...{ ...task, userId: other.id },
    });
    const gone = await ctx.db.insert("onboardingAssignments", {
      ...{ ...task, userId },
    });
    await ctx.db.delete(gone);
    const ids = { storageId, taskId, versionId, signVersion };
    return { ...ids, assignmentId, theirs, gone };
  });
  const { assignmentId, versionId } = rows;

  const browser: Sent = {
    ...{ token, assignmentId, typedName: "Wanda Example" },
    ...{ shownSha256: sha256, act: "received" },
    statementSha256: await sha256Hex(STATEMENT),
    ...{ consentVersion: "v1", consentSha256: await sha256Hex("TEST") },
  };
  const confirm = async (
    from = token,
    of = assignmentId,
    password = PASSWORD,
  ) =>
    await t.mutation(api.signing.confirmPassword, {
      ...{ token: from, assignmentId: of, password },
    });
  /** Opens the document and gives the password, in one session. */
  const ready = async (from = token, of = assignmentId) => {
    await t.action(api.papers.open, { token: from, assignmentId: of });
    vi.setSystemTime(Date.now() + 1000);
    expect(await confirm(from, of)).toEqual({ ok: true });
  };
  /** Gives the person a second document to sign, with the same file. */
  const another = () =>
    t.run(async (ctx) => {
      const copy = async <N extends TableNames>(
        name: N,
        id: Id<N>,
        change: object,
      ) => {
        const { _id, _creationTime, ...row } = (await ctx.db.get(id)) ?? {};
        const copied = { ...row, ...change } as WithoutSystemFields<Doc<N>>;
        return await ctx.db.insert(name, copied);
      };
      const taskId = await copy("onboardingTasks", rows.taskId, {});
      const newId = await copy("onboardingVersions", versionId, { taskId });
      await copy("signVersions", rows.signVersion, { versionId: newId });
      const change = { taskId, versionId: newId };
      return await copy("onboardingAssignments", assignmentId, change);
    });
  const signIn = async () => {
    const again = await t.mutation(api.auth.login, {
      ...{ email: "employee@example.com", password: PASSWORD },
    });
    if (!again.ok || !again.token) throw new Error("not signed in");
    return again.token;
  };
  const set = <N extends TableNames>(id: Id<N>, change: Partial<Doc<N>>) =>
    t.run((ctx) => ctx.db.patch(id, change));
  /** Every row there is, and the jobs that are planned. */
  const saved = () =>
    t.run(async (ctx) => ({
      jobs: await ctx.db.system.query("_scheduled_functions").collect(),
      rows: await Promise.all(
        TABLES.map((name) => ctx.db.query(name).collect()),
      ),
    }));
  await ready();
  return {
    ...{ t, userId, token, other, sha256, browser, ...rows },
    ...{ confirm, ready, another, signIn, set, saved, bytes: blob.size },
    sign: (change: Partial<Sent> = {}) =>
      t.action(api.papers.sign, { ...browser, ...change }),
    records: () => t.run((ctx) => ctx.db.query("signRecords").collect()),
    withdraw: () =>
      t.run((ctx) =>
        ctx.db.insert("signWithdrawals", {
          ...{ sha256, versionId, ownerId: other.id, at: Date.now() },
        }),
      ),
    changeFile: (file: Partial<Doc<"onboardingVersions">["file"]>) =>
      t.run(async (ctx) => {
        const version = await ctx.db.get(versionId);
        if (!version) throw new Error("no version");
        await ctx.db.patch(versionId, { file: { ...version.file, ...file } });
      }),
  };
}
type Started = Awaited<ReturnType<typeof start>>;

/** Watches the file being read, and does something just before the first time. */
function reading(before: () => Promise<unknown> = async () => {}) {
  const read = Blob.prototype.arrayBuffer;
  return vi
    .spyOn(Blob.prototype, "arrayBuffer")
    .mockImplementationOnce(async function (this: Blob) {
      await before();
      return await read.call(this);
    });
}

/** Signs, and does something after each of its mutations. Gives their names to
 * `calls`, also of one that is refused. */
async function signAfter(
  s: Started,
  then: (answer: object) => Promise<unknown>,
  calls: string[] = [],
) {
  const { _handler } = sign as unknown as {
    _handler: (ctx: ActionCtx, args: Sent) => Promise<unknown>;
  };
  return await s.t.action(async (ctx) => {
    const runMutation = async (...call: [never, never]) => {
      calls.push(getFunctionName(call[0]));
      const answer: object = await ctx.runMutation(...call);
      await then(answer);
      return answer;
    };
    return await _handler({ ...ctx, runMutation } as ActionCtx, s.browser);
  });
}

/** Refused with exactly this sentence, and nothing is saved. */
async function refused(s: Started, sentence: string, change?: Partial<Sent>) {
  const before = await s.saved();
  await expect(s.sign(change)).rejects.toMatchObject({ data: sentence });
  expect(await s.saved()).toEqual(before);
}

test("one that nobody new can get can still be signed, and shows that", async () => {
  const s = await start();
  await s.t.run((ctx) => ctx.db.delete(s.theirs));
  await s.set(s.taskId, { currentVersion: s.versionId });
  const hr = await person(s.t, "hr");
  const asked = { token: hr.token, taskId: s.taskId };
  await s.t.mutation(api.onboarding.retireTask, asked);
  const shown = () => s.t.query(api.paperState.document, asked);
  expect(await shown()).toMatchObject({
    active: false,
    holder: { state: "toDo", problem: null },
  });
  const { signedAt } = await s.sign();
  expect(await shown()).toMatchObject({
    active: false,
    holder: { state: "signed", signedAt },
  });
});

test("a locked person signs once, and signing again gives the first time", async () => {
  const s = await start();
  const methods = ["debug", "error", "info", "log", "trace", "warn"] as const;
  const logs = methods.map((name) => vi.spyOn(console, name));
  const answer = await s.sign();
  const [record, ...others] = await s.records();
  expect(others).toEqual([]);
  expect(answer).toEqual({ signedAt: record?.signedAt });
  expect(Number.isInteger(answer.signedAt)).toBe(true);
  expect(record).toMatchObject({
    ...{ userId: s.userId, assignmentId: s.assignmentId, sha256: s.sha256 },
    ...{ typedName: "Wanda Example", accountName: "employee" },
    ...{ consentWording: "TEST", statement: STATEMENT },
  });
  const task = await s.t.run((ctx) => ctx.db.get(s.assignmentId));
  expect(task?.state).toBe("done");
  const after = await s.saved();
  expect(after.jobs).toHaveLength(1);

  // Also with a draft wording and other texts. It counts nothing and reads no
  // file, so more than 20 times is fine.
  fake.wording = undefined;
  vi.setSystemTime(Date.now() + 60 * MINUTE);
  const before = await s.saved();
  const read = reading();
  for (let i = 0; i < 21; i++) {
    expect(await s.sign({ typedName: "", act: "agreed" })).toEqual(answer);
  }
  expect(read).not.toHaveBeenCalled();
  expect(await s.saved()).toEqual(before);
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

test("a signature from before the file was withdrawn stays, and signing again gives it, while nobody else can open it", async () => {
  const s = await start();
  const answer = await s.sign();
  await s.withdraw();
  const before = await s.saved();
  expect(await s.sign()).toEqual(answer);
  const theirs = { token: s.other.token, assignmentId: s.theirs };
  await expect(s.t.action(api.papers.open, theirs)).rejects.toMatchObject({
    data: WITHDRAWN,
  });
  expect(await s.saved()).toEqual(before);
});

test("a signature from before the consent wording changed stays, and signing again gives it", async () => {
  const s = await start();
  const answer = await s.sign();
  await s.set(s.signVersion, { consentVersion: "0" });
  const before = await s.saved();
  expect(await s.sign()).toEqual(answer);
  expect(await s.saved()).toEqual(before);
  // Nobody else can open that document now.
  const theirs = { token: s.other.token, assignmentId: s.theirs };
  await expect(s.t.action(api.papers.open, theirs)).rejects.toMatchObject({
    data: APPROVE_AGAIN,
  });
});

test("two at the same time make one signature", async () => {
  const s = await start();
  const second: { signedAt: number }[] = [];
  reading(async () => {
    second.push(await s.sign());
  });
  const first = await s.sign();
  expect(second).toEqual([first]);
  expect(await s.records()).toHaveLength(1);
  // One job for the lasting copy too, and one planned try.
  const copies = await s.t.run((ctx) => ctx.db.query("signCopyJobs").collect());
  expect(copies).toHaveLength(1);
  expect((await s.saved()).jobs).toHaveLength(1);
});

test("after the session has expired, a signature gives no time either", async () => {
  const s = await start();
  await s.sign();
  vi.setSystemTime(START + 13 * 60 * MINUTE);
  await refused(s, "Not signed in.");
});

test("a name of 100 characters and an email of 200 can sign", async () => {
  const s = await start();
  const name = "a".repeat(100);
  const email = `${"b".repeat(188)}@example.com`;
  await s.set(s.userId, { name, email });
  await s.sign({ typedName: name });
  expect(await s.records()).toMatchObject([
    { typedName: name, accountName: name, accountEmail: email },
  ]);
});

test("the wording comes only from `checkedWording`, without arguments", async () => {
  const s = await start();
  await s.sign();
  expect(fake.given).toEqual([[], []]);
  const draft = await start();
  fake.wording = undefined;
  const read = reading();
  await refused(draft, DRAFT);
  expect(read).not.toHaveBeenCalled();
});

test("an account without a name can sign, and the record says it has none", async () => {
  const s = await start();
  await s.set(s.userId, { name: undefined });
  await s.sign();
  const [record] = await s.records();
  expect(record).toMatchObject({ nameDiffers: true });
  expect(record).not.toHaveProperty("accountName");
});

test("an open task with a refusal on record can still be signed, and keeps it", async () => {
  const s = await start();
  const refusal = {
    ...{ by: s.other.id, at: START, givenOn: START, how: "screen" as const },
    witness: { name: "Otto Sample" },
  };
  await s.set(s.assignmentId, { refusal });
  await s.sign();
  const task = await s.t.run((ctx) => ctx.db.get(s.assignmentId));
  expect(task).toMatchObject({ state: "done", refusal });
});

test("an account that may no longer have a document can't sign, and keeps what it signed", async () => {
  const s = await start();
  await s.set(s.userId, { workType: "employee" });
  await expect(s.sign()).rejects.toMatchObject({ data: NOT_YOU });
  expect(await s.records()).toEqual([]);
  await s.set(s.userId, { workType: "contractor" });
  const signed = await s.sign();
  await s.set(s.userId, { workType: "employee" });
  expect(await s.sign()).toEqual(signed);
  expect(await s.records()).toHaveLength(1);
});

test.each(["owner", "developer"] as const)(
  "somebody who became %s with it open can still sign it, and the same document of somebody else stays open",
  async (role) => {
    const s = await start();
    const theirs = () => s.t.run((ctx) => ctx.db.get(s.theirs));
    const before = await theirs();
    await s.set(s.userId, { role });
    await s.sign();
    expect(await s.records()).toHaveLength(1);
    expect(await theirs()).toEqual(before);
    await s.ready(s.other.token, s.theirs);
    await s.sign({ token: s.other.token, assignmentId: s.theirs });
    expect(await s.records()).toHaveLength(2);
  },
);

test("made a developer while the file is read: signed, but not by an account whose role is gone, before or meanwhile", async () => {
  const s = await start();
  const withRole = (role?: "employee" | "developer") =>
    s.set(s.userId, { role });
  await withRole(undefined);
  const read = reading();
  // More than 20 times: none of them counts.
  for (let i = 0; i < 21; i++) await refused(s, NO_ROLE_MESSAGE);
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();

  await withRole("employee");
  const after: unknown[] = [];
  const meanwhile = reading(async () => {
    await withRole(undefined);
    after.push(await s.saved());
  });
  await expect(s.sign()).rejects.toMatchObject({ data: NO_ROLE_MESSAGE });
  expect(meanwhile).toHaveBeenCalledOnce();
  expect([await s.saved()]).toEqual(after);
  meanwhile.mockRestore();

  await withRole("employee");
  reading(() => withRole("developer"));
  await s.sign();
  expect(await s.records()).toHaveLength(1);
});

test("somebody else's task, signed or not, sounds like one that isn't there", async () => {
  const s = await start();
  const refusal = (assignmentId: string) =>
    s.sign({ assignmentId: assignmentId as Id<"onboardingAssignments"> }).then(
      () => "signed",
      (error) => ({ message: error.message, data: error.data }),
    );
  const missing = await refusal(s.gone);
  expect(missing).toMatchObject({ data: NOT_OPEN });
  const wrong = [s.theirs, s.taskId, s.gone.toUpperCase(), "", "x".repeat(99)];
  const before = await s.saved();
  for (const id of wrong) expect(await refusal(id), id).toEqual(missing);
  expect(await s.saved()).toEqual(before);
  await s.ready(s.other.token, s.theirs);
  await s.sign({ token: s.other.token, assignmentId: s.theirs });
  expect(await refusal(s.theirs)).toEqual(missing);
  // Without a session it says nothing about any task.
  for (const assignmentId of [s.assignmentId, s.gone, s.theirs]) {
    await expect(s.sign({ token: "none", assignmentId })).rejects.toMatchObject(
      {
        data: "Not signed in.",
      },
    );
  }
});

test("an ID that is too long is refused before it is looked up", async () => {
  const s = await start();
  await s.t.run(async (ctx) => {
    const looked: string[] = [];
    const normalizeId: typeof ctx.db.normalizeId = (table, id) => {
      looked.push(id);
      return ctx.db.normalizeId(table, id);
    };
    const db = { ...ctx.db, normalizeId };
    for (const length of [64, 65, 1000]) {
      const asked = { ...s.browser, assignmentId: "x".repeat(length) };
      await expect(prepareSignature({ db }, asked)).rejects.toMatchObject({
        data: NOT_OPEN,
      });
    }
    expect(looked).toEqual(["x".repeat(64)]);
  });
});

test.each<[string, string, (s: Started) => unknown, Partial<Sent>?]>([
  ["a file withdrawn since it was opened", WITHDRAWN, (s) => s.withdraw()],
  [
    "a document set up for signing twice",
    CANT_SIGN_HERE,
    (s) =>
      s.t.run(async (ctx) => {
        const row = await ctx.db.get(s.signVersion);
        if (!row) throw new Error("no row");
        const { _id, _creationTime, ...fields } = row;
        await ctx.db.insert("signVersions", fields);
      }),
  ],
  [
    "an employee by now",
    NOT_YOU,
    (s) => s.set(s.userId, { workType: "employee" }),
  ],
  [
    "a task they gave themselves",
    NOT_YOU,
    (s) => s.set(s.assignmentId, { assignedBy: s.userId }),
  ],
  [
    "an ended task",
    NOT_OPEN,
    (s) => s.set(s.assignmentId, { state: "waived" }),
  ],
  [
    "another work type",
    OTHER_WORK_TYPE,
    (s) => s.set(s.taskId, { audience: "employee" }),
  ],
  [
    "another file than the one shown",
    "That isn't the document you have to sign. Open it again.",
    () => {},
    { shownSha256: "b".repeat(64) },
  ],
  [
    "another statement",
    "The statement has changed. Read it again.",
    (s) => s.set(s.signVersion, { statement: "I agree to the example." }),
  ],
  [
    "another act",
    "The statement has changed. Read it again.",
    () => {},
    { act: "agreed" },
  ],
  [
    "another wording",
    "The consent wording has changed. Read it again.",
    () => {
      fake.wording = "NEWER";
    },
  ],
  [
    "a consent version that was saved with other wording",
    "This can't be signed here, because the consent wording isn't the one saved for its version. Nothing was signed. Tell the office.",
    (s) =>
      s.t.run((ctx) =>
        ctx.db.insert("signConsents", {
          ...{ version: "v1", wording: "OTHER", sha256: "c".repeat(64) },
        }),
      ),
  ],
  [
    "a password given too long ago",
    PASSWORD_AGAIN,
    () => vi.setSystemTime(Date.now() + 11 * MINUTE),
  ],
  ["a file over 4 MiB", TOO_BIG, (s) => s.changeFile({ bytes: FOUR_MIB + 1 })],
  [
    "a stored file of another size",
    CHANGED,
    async (s) => {
      // Only its size is wrong.
      const blob = new Blob(["Another made-up paper, a longer one"]);
      const sha256 = await sha256Hex(await blob.arrayBuffer());
      const key = await s.t.run((ctx) => ctx.storage.store(blob));
      await s.changeFile({ key, sha256 });
      s.browser.shownSha256 = sha256;
    },
  ],
  [
    "a stored file that is gone",
    CHANGED,
    (s) => s.t.run((ctx) => ctx.storage.delete(s.storageId)),
  ],
  [
    "a file that isn't one of ours",
    CHANGED,
    (s) => s.changeFile({ key: "example-key" }),
  ],
  ["no name", "Type your name.", () => {}, { typedName: "" }],
  ["a blank name", "Type your name.", () => {}, { typedName: "  " }],
  ["101 letters", TOO_LONG, () => {}, { typedName: "a".repeat(101) }],
  [
    "an account's name over the limit",
    doesNotFit("Name on the account"),
    (s) => s.set(s.userId, { name: "a".repeat(101) }),
  ],
  [
    "an account's email over the limit",
    doesNotFit("Email of the account"),
    (s) => s.set(s.userId, { email: "a".repeat(201) }),
  ],
])("%s: refused before the file is read, and not counted", async (...row) => {
  const [, sentence, change, sent] = row;
  const s = await start();
  await change(s);
  const read = reading();
  for (let i = 0; i < 21; i++) await refused(s, sentence, sent);
  expect(read).not.toHaveBeenCalled();
});

test.each<[string, string, string]>([
  ["no-break space", SPACES, "Wanda\u00a0Example"],
  ["two spaces in a row", SPACES, "Wanda  Example"],
  ["letter that can't be printed", UNPRINTABLE, "Wanda 😀"],
])(
  "a typed name with a %s: a sentence that doesn't repeat it",
  async (...row) => {
    const [, sentence, typedName] = row;
    const s = await start();
    await refused(s, sentence, { typedName });
    await s.sign();
  },
);

test("another text that can't be printed: says which one", async () => {
  const s = await start();
  await s.set(s.versionId, { title: "Paper 😀" });
  await refused(s, doesNotFit("Document"));
});

test("a wrong password sounds different from one given too long ago", async () => {
  const s = await start();
  vi.setSystemTime(Date.now() + 11 * MINUTE);
  const answer = await s.confirm(s.token, s.assignmentId, "not-this-one");
  expect(answer).toEqual({ ok: false, error: "That password is incorrect." });
  await refused(s, PASSWORD_AGAIN);
});

test("a name that is far too long is never normalized", async () => {
  const s = await start();
  const long = "a\u0301".repeat(201);
  const normalize = vi.spyOn(String.prototype, "normalize");
  const normalized = () => normalize.mock.contexts.map(String);
  await refused(s, TOO_LONG, { typedName: long });
  expect(normalized()).not.toContain(long);
  // Nor an account's, from before there was a limit.
  await s.set(s.userId, { name: long });
  await refused(s, doesNotFit("Name on the account"));
  for (const text of normalized()) expect(text).not.toContain(long);
  await s.set(s.userId, { name: "Wanda" });
  await s.sign();
  expect(normalized()).toContain("Wanda Example");
});

test("20 tries in 15 minutes for each person, in all sessions and papers together", async () => {
  const s = await start();
  const second = await s.signIn();
  await s.ready(second);
  await s.ready(s.other.token, s.theirs);
  const paper = { token: await s.signIn(), assignmentId: await s.another() };
  await s.ready(paper.token, paper.assignmentId);
  const bad = { typedName: "Wanda 😀" };
  for (let i = 0; i < 10; i++) {
    await refused(s, UNPRINTABLE, bad);
    await refused(s, UNPRINTABLE, { ...bad, token: second });
  }
  const read = reading();
  for (const token of [s.token, second]) {
    await refused(s, TOO_MANY, { token });
    await refused(s, TOO_MANY, { ...bad, token });
  }
  await refused(s, TOO_MANY, paper);
  expect(read).not.toHaveBeenCalled();
  // Nobody else's tries, and none of the tries to open or give the password.
  await s.sign({ token: s.other.token, assignmentId: s.theirs });
  vi.setSystemTime(START + 14 * MINUTE);
  await s.ready();
  await s.ready(paper.token, paper.assignmentId);
  await refused(s, TOO_MANY);
  // Past the end, with room for the clock of the test backend.
  vi.setSystemTime(START + 15 * MINUTE + 30_000);
  await s.sign();
  await s.sign(paper);
});

test("the 20th try can sign", async () => {
  const s = await start();
  for (let i = 0; i < 19; i++) {
    await refused(s, UNPRINTABLE, { typedName: "Wanda 😀" });
  }
  await s.sign();
});

test("a file of exactly 4 MiB can be signed", async () => {
  const s = await start(new Uint8Array(FOUR_MIB));
  await s.sign();
  expect(await s.records()).toHaveLength(1);
});

test("refused when the stored file has the right size but holds something else", async () => {
  const s = await start("A made-up paper.");
  const key = await s.t.run((ctx) =>
    ctx.storage.store(new Blob(["Another example."])),
  );
  await s.changeFile({ key });
  const read = reading();
  await refused(s, CHANGED);
  expect(read).toHaveBeenCalledOnce();
});

test("refused when the stored file is gone just before it is read", async () => {
  const s = await start();
  const remove = () => s.t.run((ctx) => ctx.storage.delete(s.storageId));
  await expect(
    signAfter(s, async (answer) => {
      if ("storageId" in answer) await remove();
    }),
  ).rejects.toMatchObject({ data: CHANGED });
  expect(await s.records()).toEqual([]);
});

test.each<[string, string, (s: Started) => unknown]>([
  [
    "other text of the same size",
    CHANGED,
    async (s) => {
      const key = await s.t.run((ctx) =>
        ctx.storage.store(new Blob(["x".repeat(s.bytes)])),
      );
      await s.changeFile({ key });
    },
  ],
  [
    "a title that can't be printed",
    doesNotFit("Document"),
    (s) => s.set(s.versionId, { title: "Paper 😀" }),
  ],
])("%s: refused without calling the mutation that saves", async (...row) => {
  const [, sentence, change] = row;
  const s = await start();
  const calls: string[] = [];
  await change(s);
  await expect(signAfter(s, async () => {}, calls)).rejects.toMatchObject({
    data: sentence,
  });
  expect(calls).toEqual(["papers:prepare"]);
});

test.each<
  [string, string, (s: Started) => unknown, ((s: Started) => unknown)?]
>([
  [
    "document meant for another work type",
    OTHER_WORK_TYPE,
    async (s) => {
      await s.set(s.taskId, { audience: "employee" });
    },
  ],
  [
    "person's work type changed",
    OTHER_WORK_TYPE,
    (s) => s.set(s.userId, { workType: "employee" }),
    (s) => s.set(s.taskId, { audience: "contractor" }),
  ],
  [
    "11 minutes gone by",
    PASSWORD_AGAIN,
    () => vi.setSystemTime(Date.now() + 11 * MINUTE),
  ],
  [
    "paper opened again",
    PASSWORD_AGAIN,
    ({ t, token, assignmentId, sha256, bytes }) =>
      t.mutation(internal.papers.release, {
        ...{ token, assignmentId, sha256, bytes },
      }),
  ],
  ["task closed", NOT_OPEN, (s) => s.set(s.assignmentId, { state: "waived" })],
  ["file withdrawn", WITHDRAWN, (s) => s.withdraw()],
  [
    "paper withdrawn from signing here",
    CANT_SIGN_HERE,
    (s) => s.t.run((ctx) => ctx.db.delete(s.signVersion)),
  ],
  [
    "account's name changed",
    "Something changed just now. Try again.",
    (s) => s.set(s.userId, { name: "Wanda Sample" }),
  ],
  [
    "consent wording changed",
    "The consent wording has changed. Read it again.",
    () => {
      fake.wording = "NEWER";
    },
  ],
])(
  "%s while the file is read: nothing is saved",
  async (_, sentence, change, before = () => {}) => {
    const s = await start();
    await before(s);
    const after: unknown[] = [];
    const read = reading(async () => {
      await change(s);
      after.push(await s.saved());
    });
    await expect(s.sign()).rejects.toMatchObject({ data: sentence });
    expect(read).toHaveBeenCalledOnce();
    expect([await s.saved()]).toEqual(after);
  },
);

test("an error at the last step leaves nothing, and its own text stays here", async () => {
  const s = await start();
  fake.noAuditLine = true;
  await refused(s, UNKNOWN);
  fake.noAuditLine = false;
  await s.sign();
});

test("when the lasting copy can't be planned, there is no signature", async () => {
  const s = await start();
  const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(() => {
    throw new Error("Not planned");
  });
  await refused(s, UNKNOWN);
  timer.mockRestore();
  await s.sign();
  expect(await s.records()).toHaveLength(1);
});

test("an error after the signature was saved doesn't say that nothing was signed", async () => {
  const s = await start();
  await expect(
    signAfter(s, async (answer) => {
      if ("recordId" in answer) throw new Error("Lost");
    }),
  ).rejects.toMatchObject({ data: UNKNOWN });
  expect(await s.records()).toHaveLength(1);
});

const lose = (answer: object, change: object) => {
  if ("storageId" in answer) Object.assign(answer, change);
};
test.each<[string, string, (answer: object, typedName: string) => void]>([
  [
    "prepare",
    "TypeError",
    (answer, typedName) => {
      if ("storageId" in answer) throw new TypeError(`Lost for ${typedName}`);
    },
  ],
  ["read the file", "Error", (answer) => lose(answer, { storageId: null })],
  [
    "check the page's texts",
    "TypeError",
    (answer) => lose(answer, { texts: null }),
  ],
  [
    "save",
    "TypeError",
    (answer, typedName) => {
      if ("recordId" in answer) throw new TypeError(`Lost for ${typedName}`);
    },
  ],
])(
  "an unknown error at %s: the log gets its kind and the step, nothing else, and nothing of our own refusals",
  async (step, kind, fail) => {
    const s = await start();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(s.sign({ typedName: "" })).rejects.toThrow();
    expect(log).not.toHaveBeenCalled();
    const failed = signAfter(s, async (answer) =>
      fail(answer, s.browser.typedName),
    );
    await expect(failed).rejects.toMatchObject({ data: UNKNOWN });
    expect(log.mock.calls).toEqual([["[papers.sign] failed at:", step, kind]]);
  },
);

test("the browser sends only these, and gets only the time", async () => {
  const fn = sign as unknown as {
    exportArgs: () => string;
    exportReturns: () => string;
  };
  const { value } = JSON.parse(argsOf(fn));
  expect(Object.keys(value).sort()).toEqual([
    ...["act", "assignmentId", "consentSha256", "consentVersion"],
    ...["shownSha256", "statementSha256", "token", "typedName"],
  ]);
  const { value: answer } = JSON.parse(fn.exportReturns());
  expect(Object.keys(answer)).toEqual(["signedAt"]);
  const s = await start();
  const extra = { storedSha256: s.sha256 } as Partial<Sent>;
  await refused(s, ARGS_REFUSED, extra);
});
