import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { ARGS_REFUSED } from "./lib/server";
import { requireOpened, signingIsOn } from "./lib/signing";
import { person, setup } from "./testing.setup";

// As it will be once open tasks lock the console, for everybody in this file.
vi.mock("./lib/access", async (original) => ({
  ...(await original<typeof import("./lib/access")>()),
  requireSession: async () => {
    throw new Error("Locked.");
  },
}));

const MINUTE = 60 * 1000;
const START = Date.UTC(2027, 2, 15, 16);
const TEXT = "A made-up paper. é";
const NOT_OPEN = "That task is not open for you.";
const CHANGED = "The document's file has changed. Tell the office.";
const CANT_SIGN = "This document can't be signed here.";
const TOO_MANY =
  "You have opened documents too many times. Try again in 15 minutes.";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  // The limiter's first window starts at a random moment in the last 15
  // minutes. This makes it start now, so that it can't end during a test.
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** An employee with a made-up document to sign, its file in storage. */
async function start() {
  const t = setup();
  const { id: userId, token } = await person(t, "employee");
  const bytes = await new Blob([TEXT]).arrayBuffer();
  const sha256 = await sha256Hex(bytes);
  const store = (text: string) =>
    t.run((ctx) => ctx.storage.store(new Blob([text])));
  const storageId = await store(TEXT);
  const rows = await t.run(async (ctx) => {
    const by = { createdBy: userId, title: "Example paper" };
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ ...by, kind: "sign", audience: "both", active: true },
      updatedAt: START,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...{ ...by, taskId, number: 1, bucket: "signing", createdAt: START },
      file: { key: storageId, sha256, bytes: bytes.byteLength },
    });
    const signVersionId = await ctx.db.insert("signVersions", {
      ...{ versionId, act: "received", statement: "I received the example." },
      ...{ editionLabel: "1.0", editionDate: START, pages: 3 },
    });
    const assignmentId = await ctx.db.insert("onboardingAssignments", {
      ...{ userId, taskId, versionId, kind: "sign", order: 0, state: "open" },
      ...{ assignedBy: userId, assignedAt: START },
    });
    return { taskId, versionId, signVersionId, assignmentId };
  });
  const { versionId, assignmentId } = rows;
  return {
    ...{ t, userId, token, bytes, sha256, storageId, store, ...rows },
    open: (from = token, of = assignmentId) =>
      t.action(api.papers.open, { token: from, assignmentId: of }),
    opens: () => t.run((ctx) => ctx.db.query("signOpens").collect()),
    changeFile: (file: Partial<Doc<"onboardingVersions">["file"]>) =>
      t.run(async (ctx) => {
        const version = await ctx.db.get(versionId);
        if (!version) throw new Error("no version");
        const changed = { file: { ...version.file, ...file } };
        await ctx.db.patch(versionId, changed);
      }),
    close: () =>
      t.run((ctx) => ctx.db.patch(assignmentId, { state: "waived" })),
  };
}
type Started = Awaited<ReturnType<typeof start>>;

test("a locked person gets their document with signing off, and the row holds this session", async () => {
  const { t, userId, token, open, opens, ...rest } = await start();
  const { assignmentId, versionId, bytes, sha256, storageId } = rest;
  // Signed in a second time, so there are two sessions to choose from.
  const again = await t.mutation(api.auth.login, {
    email: "employee@example.com",
    password: "a-long-enough-password",
  });
  if (!again.ok || !again.token) throw new Error("not signed in");
  const tokenHash = await sha256Hex(again.token);
  const session = await t.run((ctx) =>
    ctx.db
      .query("adminSessions")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
      .unique(),
  );
  const methods = ["debug", "error", "info", "log", "trace", "warn"] as const;
  const logs = methods.map((name) => vi.spyOn(console, name));

  vi.setSystemTime(START + MINUTE);
  expect(await t.run((ctx) => signingIsOn(ctx))).toBe(false);
  const { file, ...details } = await open(again.token);
  expect(Buffer.from(file)).toEqual(Buffer.from(bytes));
  expect(details).toEqual({
    ...{ title: "Example paper", act: "received" },
    ...{ statement: "I received the example.", editionLabel: "1.0" },
    ...{ pages: 3, sha256 },
  });
  expect(JSON.stringify(details)).not.toContain(storageId);
  for (const log of logs) expect(log).not.toHaveBeenCalled();

  const [row, ...others] = await opens();
  expect(others).toEqual([]);
  expect(row).toEqual({
    ...{ _id: expect.any(String), _creationTime: expect.any(Number) },
    ...{ userId, assignmentId, versionId },
    ...{ sessionId: session?._id, releasedAt: expect.any(Number) },
  });
  // The test backend's clock runs a few milliseconds ahead.
  const late = (row?.releasedAt ?? 0) - (START + MINUTE);
  expect(late).toBeGreaterThanOrEqual(0);
  expect(late).toBeLessThan(1000);
  // It is what the password check looks for, in that session only.
  const opened = (from: string) =>
    t.run((ctx) => requireOpened(ctx, from, assignmentId));
  expect((await opened(again.token))._id).toBe(row?._id);
  await expect(opened(token)).rejects.toThrow("Open the document first.");
});

test("somebody else's task answers exactly like one that was never there", async () => {
  const { t, open, opens, assignmentId } = await start();
  const other = await person(t, "owner");
  const gone = await t.run(async (ctx) => {
    const task = await ctx.db.get(assignmentId);
    if (!task) throw new Error("no task");
    const { _id, _creationTime, ...fields } = task;
    const id = await ctx.db.insert("onboardingAssignments", fields);
    await ctx.db.delete(id);
    return id;
  });
  const refusal = (of: Id<"onboardingAssignments">) =>
    open(other.token, of).then(
      () => "opened",
      (error) => ({ message: error.message, data: error.data }),
    );
  const theirs = await refusal(assignmentId);
  expect(theirs).toMatchObject({ data: NOT_OPEN });
  expect(await refusal(gone)).toEqual(theirs);
  expect(await opens()).toEqual([]);
});

const refusals: [string, string, (s: Started) => Promise<unknown>][] = [
  ["a finished task", NOT_OPEN, (s) => set(s, { state: "done" })],
  ["a closed task", NOT_OPEN, (s) => s.close()],
  ["a video", NOT_OPEN, (s) => set(s, { kind: "video" })],
  [
    "a session that has ended",
    "Not signed in.",
    ({ t }) =>
      t.run(async (ctx) => {
        const session = await ctx.db.query("adminSessions").first();
        if (session) await ctx.db.patch(session._id, { expiresAt: START });
      }),
  ],
  [
    "another work type",
    "This document isn't meant for your work type. HR or the owner can close this task.",
    ({ t, taskId, userId }) =>
      t.run(async (ctx) => {
        await ctx.db.patch(taskId, { audience: "employee" });
        await ctx.db.patch(userId, { workType: "contractor" });
      }),
  ],
  [
    "a document nobody set up for signing",
    CANT_SIGN,
    ({ t, signVersionId }) => t.run((ctx) => ctx.db.delete(signVersionId)),
  ],
  [
    "a task that isn't one to sign",
    CANT_SIGN,
    ({ t, taskId }) =>
      t.run((ctx) => ctx.db.patch(taskId, { kind: "acknowledge" })),
  ],
  [
    // Its file is gone too, which a refusal after looking for it would say.
    "a version whose file has a key alone",
    CANT_SIGN,
    ({ t, versionId, storageId }) =>
      t.run(async (ctx) => {
        await ctx.db.patch(versionId, { file: { key: storageId } });
        await ctx.storage.delete(storageId);
      }),
  ],
  ["another SHA-256", CHANGED, (s) => s.changeFile({ sha256: "a".repeat(64) })],
  ["another size", CHANGED, (s) => s.changeFile({ bytes: 1 })],
  // At 15 MiB it gets as far as the size check, a byte more doesn't.
  ["15 MiB", CHANGED, (s) => s.changeFile({ bytes: 15 * 1024 * 1024 })],
  [
    "over 15 MiB",
    "This document is too big to open here. Tell the office.",
    (s) => s.changeFile({ bytes: 15 * 1024 * 1024 + 1 }),
  ],
  [
    "a file that is gone",
    CHANGED,
    ({ t, storageId }) => t.run((ctx) => ctx.storage.delete(storageId)),
  ],
  [
    "another file in its place",
    CHANGED,
    async (s) => s.changeFile({ key: await s.store(TEXT.toUpperCase()) }),
  ],
  [
    "a file that isn't in storage",
    CHANGED,
    (s) => s.changeFile({ key: "onboarding/example.pdf" }),
  ],
];
const set = (
  { t, assignmentId }: Started,
  fields: Partial<Doc<"onboardingAssignments">>,
) => t.run((ctx) => ctx.db.patch(assignmentId, fields));

test.each(refusals)("refused, with no row: %s", async (_, data, change) => {
  const started = await start();
  await change(started);
  await expect(started.open()).rejects.toMatchObject({ data });
  expect(await started.opens()).toEqual([]);
});

test("arguments that don't fit are refused like everywhere else", async () => {
  const { t, token, open, opens, taskId } = await start();
  const wrong = taskId as string as Id<"onboardingAssignments">;
  await expect(open(token, wrong)).rejects.toMatchObject({
    data: ARGS_REFUSED,
  });
  const more = { token, assignmentId: wrong, storageId: "a" };
  await expect(t.action(api.papers.open, more)).rejects.toMatchObject({
    data: ARGS_REFUSED,
  });
  expect(await opens()).toEqual([]);
});

test("a task closed while the file is read gives no file and no row", async () => {
  const { open, opens, close } = await start();
  const read = Blob.prototype.arrayBuffer;
  const during = vi
    .spyOn(Blob.prototype, "arrayBuffer")
    .mockImplementationOnce(async function (this: Blob) {
      await close();
      return await read.call(this);
    });
  await expect(open()).rejects.toMatchObject({ data: NOT_OPEN });
  expect(during).toHaveBeenCalledOnce();
  expect(await opens()).toEqual([]);
});

test("30 opens in 15 minutes for each person, and a refused task uses none", async () => {
  const { t, userId, open, opens, assignmentId } = await start();
  const other = await person(t, "owner");
  const theirs = await t.run(async (ctx) => {
    const task = await ctx.db.get(assignmentId);
    if (!task) throw new Error("no task");
    const { _id, _creationTime, ...fields } = task;
    const mine = { ...fields, userId: other.id };
    return await ctx.db.insert("onboardingAssignments", mine);
  });
  await expect(open(undefined, theirs)).rejects.toMatchObject({
    data: NOT_OPEN,
  });
  for (let i = 0; i < 30; i++) await open();
  await expect(open()).rejects.toMatchObject({ data: TOO_MANY });
  // Signing in again gives no new tries.
  const again = await t.mutation(api.auth.login, {
    email: "employee@example.com",
    password: "a-long-enough-password",
  });
  if (!again.ok || !again.token) throw new Error("not signed in");
  await expect(open(again.token)).rejects.toMatchObject({ data: TOO_MANY });
  expect(await opens()).toHaveLength(30);
  await open(other.token, theirs);
  vi.setSystemTime(START + 14 * MINUTE);
  await expect(open()).rejects.toMatchObject({ data: TOO_MANY });
  // A second over, because the test backend's clock runs a little ahead.
  vi.setSystemTime(START + 15 * MINUTE + 1000);
  await open();
  const mine = (await opens()).filter((row) => row.userId === userId);
  expect(mine).toHaveLength(31);
});

const sources = import.meta.glob<string>(
  ["./**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}", "!./**/*.test.{ts,tsx}"],
  { query: "?raw", import: "default", eager: true },
);

test("only the quote form's files get a link, and only `open` is public", async () => {
  const linking = Object.keys(sources).filter((file) =>
    /getUrl/.test(sources[file] ?? ""),
  );
  expect(linking.sort()).toEqual(["./adminQuotes.ts", "./quotes.ts"]);
  const papers = sources["./papers.ts"] ?? "";
  expect(papers).toContain("ctx.storage.get(storageId)");
  expect(papers).not.toMatch(/console|storage\[/);
  const made = await import("./papers");
  const open = Object.entries(made).filter(([, fn]) => "isPublic" in fn);
  expect(open.map(([name]) => name)).toEqual(["open"]);
});

test("only papers.ts calls the two steps of `open`, and it only adds a row", () => {
  const calling = Object.keys(sources).filter((file) =>
    /\bpapers\b\W+(find|release)\b|\binternal\b\W+papers\b/.test(
      sources[file] ?? "",
    ),
  );
  expect(calling).toEqual(["./papers.ts"]);
  const papers = sources["./papers.ts"] ?? "";
  const rest = papers.replace('ctx.db.insert("signOpens", ', "");
  expect(rest).not.toMatch(/\b(insert|patch|replace|delete)\b/);
  // The test backend knows no second spelling of a file's ID, so only this
  // holds that another one is refused.
  expect(papers).toContain("if (storageId !== key) throw");
});
