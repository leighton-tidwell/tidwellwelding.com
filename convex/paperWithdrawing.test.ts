import type { WithoutSystemFields } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { wordsSha256 } from "./lib/paperWords";
import { LIVE_URL, type SignPaper } from "./lib/signPapers";
import * as paperWithdrawing from "./paperWithdrawing";
import {
  argsOf,
  person,
  saveDocument,
  saveDocumentVersion,
  saveGiven,
  setup,
  type T,
} from "./testing.setup";
import { testPaper, testWords } from "./testPaper.setup";

/** The test papers that can be loaded. */
const lists = vi.hoisted(() => ({ test: [] as SignPaper[] }));
vi.mock("./lib/signPapers", async (original) => ({
  ...(await original<typeof import("./lib/signPapers")>()),
  get TEST_PAPERS() {
    return lists.test;
  },
}));

type VersionId = Id<"onboardingVersions">;
type TaskId = Id<"onboardingTasks">;

const NOW = Date.UTC(2027, 0, 11, 15);
const one = testPaper("one", 2);
const two = testPaper("two", 3);
const ONE = await sha256Hex(one.buffer);
const TWO = await sha256Hex(two.buffer);
/** A file on no list. */
const OTHER = "e".repeat(64);
const paper = async (file: typeof one, cleaned: string, digit: string) => ({
  original: digit.repeat(64),
  cleaned,
  bytes: file.byteLength,
  pages: digit === "b" ? 2 : 3,
  words: await wordsSha256(testWords(cleaned)),
});

let t: T;
let owner: { id: Id<"adminUsers">; token: string };
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  lists.test = [await paper(one, ONE, "b"), await paper(two, TWO, "c")];
  t = setup();
  // A new owner's account notice writes a log line, so the watch starts after.
  owner = await person(t, "owner");
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level);
  }
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
});
afterEach(() => {
  // No run in this file writes a log line.
  for (const level of ["log", "info", "warn", "error"] as const) {
    expect(console[level]).not.toHaveBeenCalled();
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const filesWith = (sha256: string) => ({
  bucket: "signing" as const,
  file: { key: "secret/doc", sha256, bytes: 1 },
});
/** A document's current version. */
const versionOf = (taskId: TaskId) =>
  t.run(async (ctx) => {
    const id = (await ctx.db.get(taskId))?.currentVersion;
    if (!id) throw new Error("no version");
    return id;
  });
/** A made-up document, to sign unless said otherwise, published with this file. */
async function publish(
  sha256 = ONE,
  title = "Example paper",
  kind: "sign" | "acknowledge" = "sign",
) {
  const taskId = await t.run((ctx) =>
    saveDocument(ctx, owner.id, {
      ...{ title, kind, audience: "both", files: filesWith(sha256) },
    }),
  );
  return { taskId, version: await versionOf(taskId) };
}
const addEdition = (taskId: TaskId, sha256: string) =>
  t.run((ctx) =>
    saveDocumentVersion(ctx, owner.id, taskId, {
      ...{ title: "Example paper", files: filesWith(sha256) },
    }),
  );

type Sent = { sha256?: string; version?: string; typedName?: string };
/** Runs the job a minute after the last thing that happened. */
const withdraw = async (sent: Sent = {}) => {
  vi.setSystemTime(Date.now() + 60_000);
  return await t.mutation(internal.paperWithdrawing.withdrawPaper, {
    ...{ sha256: ONE, typedName: "Wanda Example", ...sent },
  });
};
const load = async (file = one, sha256 = ONE) =>
  await t.mutation(internal.paperLoading.loadPaper, {
    ...{ file: file.buffer, sha256, typedName: "Wanda Example" },
    ...{ words: testWords(sha256), yesOn: "2027-01-10" },
  });

/** What a withdrawal may change. The tries are read apart. */
const kept = () =>
  t.run(async (ctx) => ({
    withdrawals: await ctx.db.query("signWithdrawals").collect(),
    audit: await ctx.db.query("auditLog").collect(),
    drafts: await ctx.db.query("signDrafts").collect(),
    tasks: await ctx.db.query("onboardingAssignments").collect(),
    versions: await ctx.db.query("onboardingVersions").collect(),
    signatures: await ctx.db.query("signRecords").collect(),
  }));
const bare = <R extends { _id: unknown; _creationTime: number }>(row?: R) => {
  if (!row) throw new Error("no row");
  const { _id, _creationTime, ...fields } = row;
  return fields;
};
type Try = WithoutSystemFields<Doc<"signWithdrawTries">>;
const tries = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("signWithdrawTries").collect()).map(bare),
  );
const loads = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("signLoads").collect()).map(({ reason }) => reason),
  );

/** A refused try: it says nothing more, changes nothing, and one record says
 * why. `leftOut` is what the record can't hold. */
async function refuses(
  reason: Try["reason"],
  sent: Sent = {},
  leftOut: (keyof Try)[] = [],
) {
  const [before, earlier] = [await kept(), await tries()];
  expect(await withdraw(sent)).toEqual({ result: "refused" });
  expect(await kept()).toEqual(before);
  const record: Try = {
    ...{ at: Date.now(), by: "command line", result: "refused", reason },
    typedName: sent.typedName ?? "Wanda Example",
    sha256: sent.sha256 ?? ONE,
  };
  if (sent.version) record.versionId = sent.version as VersionId;
  for (const field of leftOut) delete record[field];
  expect(await tries()).toEqual([...earlier, record]);
}

describe("a paper that may be withdrawn", () => {
  test("a published one: one withdrawal, one audit line and one record", async () => {
    const { version } = await publish();
    const before = await kept();
    const none = { result: "accepted", openTasks: 0, signatures: 0 };
    expect(await withdraw({ version })).toEqual(none);
    const { withdrawals, audit, ...rest } = await kept();
    const what = { sha256: ONE, versionId: version };
    const at = Date.now();
    expect(withdrawals.map(bare)).toEqual([{ ...what, ownerId: owner.id, at }]);
    // Nobody is signed in, and the owner isn't named as who did it.
    expect(audit.slice(before.audit.length).map(bare)).toEqual([
      { action: "paper.withdrawn", after: what, at },
    ]);
    expect({ withdrawals: [], audit: before.audit, ...rest }).toEqual(before);
    expect(await tries()).toEqual([
      {
        ...{ ...none, ...what, at, by: "command line", reason: "withdrawn" },
        typedName: "Wanda Example",
      },
    ]);
  });

  test("one that was never published, by its draft, and not by its place on the list", async () => {
    await load(two, TWO);
    expect(await withdraw()).toEqual({ result: "refused" });
    expect(await withdraw({ sha256: TWO })).toMatchObject({
      result: "accepted",
    });
    const { withdrawals, drafts } = await kept();
    expect(withdrawals.map(bare)).toEqual([
      { sha256: TWO, ownerId: owner.id, at: Date.now() },
    ]);
    expect(drafts).toHaveLength(1);
  });

  test.each<[string, () => Promise<string | undefined>]>([
    ["isn't set", async () => undefined],
    [
      "is a developer's",
      () =>
        t.run((ctx) =>
          ctx.db.insert("adminUsers", {
            ...{ email: "developer@example.com", role: "developer" },
            ...{ createdAt: NOW, status: "active" },
          }),
        ),
    ],
    [
      "is of an owner who isn't active",
      async () => {
        const status = "deactivated";
        await t.run((ctx) => ctx.db.patch(owner.id, { status }));
        return owner.id;
      },
    ],
  ])(
    "when ADMIN_OWNER_ID %s: withdrawn all the same, and no owner is noted",
    async (_, value) => {
      const { version } = await publish();
      vi.stubEnv("ADMIN_OWNER_ID", await value());
      expect(await withdraw({ version })).toMatchObject({ result: "accepted" });
      const { withdrawals } = await kept();
      const at = Date.now();
      expect(withdrawals.map(bare)).toEqual([
        { sha256: ONE, versionId: version, at },
      ]);
      expect((await tries()).at(-1)).toMatchObject({ reason: "withdrawn" });
    },
  );

  test("a second time changes nothing and counts again", async () => {
    const { taskId, version } = await publish();
    await withdraw({ version });
    const { withdrawals, audit } = await kept();
    await giveByHand(taskId, version);
    const answer = { result: "accepted", openTasks: 1, signatures: 0 };
    expect(await withdraw({ version, typedName: "Otto" })).toEqual(answer);
    expect(await kept()).toMatchObject({ withdrawals, audit });
    expect((await tries()).at(-1)).toEqual({
      ...{ ...answer, at: Date.now(), by: "command line", typedName: "Otto" },
      ...{ sha256: ONE, versionId: version, reason: "already withdrawn" },
    });
  });

  test("withdrawn before it was published: the version is covered too", async () => {
    await load();
    await withdraw();
    const { version } = await publish();
    expect(await withdraw({ version })).toMatchObject({ result: "accepted" });
    expect((await tries()).at(-1)).toMatchObject({
      reason: "already withdrawn",
    });
    expect((await kept()).withdrawals).toHaveLength(1);
  });
});

/** Adds a task by hand: nobody is asked whether it may be given. */
const giveByHand = (
  taskId: TaskId,
  versionId: VersionId,
  state: Doc<"onboardingAssignments">["state"] = "open",
) =>
  t.run((ctx) =>
    ctx.db.insert("onboardingAssignments", {
      ...{ userId: owner.id, taskId, versionId, kind: "sign", order: 0, state },
      ...{ assignedBy: owner.id, assignedAt: NOW },
    }),
  );

/** Adds an open task and a signature on it by hand. */
async function signByHand(
  { taskId, version }: { taskId: TaskId; version: VersionId },
  sha256: string,
) {
  const assignmentId = await giveByHand(taskId, version);
  await t.run(async (ctx) => {
    const session = await ctx.db.query("adminSessions").first();
    if (!session) throw new Error("no session");
    const at = Date.now();
    await ctx.db.insert("signRecords", {
      ...{ userId: owner.id, versionId: version, assignmentId, sha256 },
      ...{ sessionId: session._id, sessionStartedAt: at, schemaVersion: 1 },
      ...{ signedAt: at, releasedAt: at, passwordCheckedAt: at },
      ...{ passwordSetAt: at, passwordSetFrom: null, linkSent: null },
      ...{ accountEmail: "owner@example.com", typedName: "Wanda Example" },
      ...{ act: "received", statement: "Received." },
      ...{ consentVersion: "v1", consentWording: "TEST" },
      ...{ earlierPasswordOnRecord: false, nameDiffers: true },
      nameChanged: false,
    });
  });
}

describe("the two numbers", () => {
  test("count only open tasks, in every version with the file, retired or replaced too", async () => {
    const { taskId, version } = await publish();
    const again = await publish(ONE, "Same file");
    const other = await publish(TWO, "Other file");
    const next = await addEdition(taskId, TWO);
    const last = await addEdition(taskId, ONE);
    await t.run((ctx) => ctx.db.patch(again.taskId, { active: false }));
    await giveByHand(taskId, version);
    await giveByHand(taskId, version, "done");
    await giveByHand(taskId, version, "waived");
    await giveByHand(taskId, next);
    await giveByHand(taskId, last);
    await giveByHand(again.taskId, again.version);
    await giveByHand(other.taskId, other.version);
    expect(await withdraw({ version })).toMatchObject({ openTasks: 3 });
    // The same from any of its versions.
    for (const id of [last, again.version]) {
      expect(await withdraw({ version: id })).toMatchObject({ openTasks: 3 });
    }
  });

  test("count every saved signature on the file", async () => {
    // Two papers with the same file, and one with another.
    const [first, second] = [await publish(), await publish()];
    const other = await publish(TWO);
    await signByHand(first, ONE);
    await signByHand(second, ONE);
    await signByHand(other, TWO);
    expect(await withdraw({ version: first.version })).toEqual({
      ...{ result: "accepted", openTasks: 2, signatures: 2 },
    });
    expect((await tries()).at(-1)).toMatchObject({
      ...{ openTasks: 2, signatures: 2 },
    });
  });
});

describe("refused", () => {
  test("a version and a SHA-256 that don't belong together", async () => {
    const { taskId, version } = await publish();
    const next = await addEdition(taskId, TWO);
    await refuses("other file", { version, sha256: TWO });
    await refuses("other file", { version: next });
    await refuses("other file", { version, sha256: OTHER });
  });

  test("a version whose file has a key alone", async () => {
    const { version } = await publish();
    await t.run((ctx) => ctx.db.patch(version, { file: { key: ONE } }));
    await refuses("other file", { version });
  });

  test("no version, but there is one with this file", async () => {
    const { taskId } = await publish();
    await addEdition(taskId, TWO);
    await refuses("version needed");
    // Also once it is withdrawn.
    await withdraw({ version: await versionOf(taskId), sha256: TWO });
    await refuses("version needed", { sha256: TWO });
  });

  test("no version, and a file that isn't known here", async () => {
    // A test paper that nobody loaded.
    await refuses("not known");
    await refuses("not known", { sha256: OTHER });
    // The original's isn't the cleaned file's.
    await refuses("not known", { sha256: "b".repeat(64) });
  });

  test("a version that isn't one to sign, or isn't there", async () => {
    const { taskId, version } = await publish();
    const gone = await publish();
    await t.run((ctx) => ctx.db.delete(gone.version));
    const noId = ["versionId"] as const;
    for (const id of ["", "1", taskId, gone.version, ` ${version}`]) {
      await refuses("bad version", { version: id }, [...noId]);
    }
    await t.run((ctx) => ctx.db.patch(taskId, { kind: "acknowledge" }));
    await refuses("bad version", { version });
    await t.run((ctx) => ctx.db.delete(taskId));
    await refuses("bad version", { version });
  });

  test.each([
    ["empty", ""],
    ["short", "a".repeat(63)],
    ["in capitals", ONE.toUpperCase()],
    ["with a line break", `${ONE}\n`],
  ])("a SHA-256 that is %s isn't kept", async (_, sha256) => {
    const { version } = await publish();
    await refuses("bad SHA-256", { sha256, version }, ["sha256"]);
  });

  test.each([
    ["is empty", ""],
    ["is too long", "Z".repeat(101)],
    ["has a line break", "Wanda\nExample"],
  ])("a typed name that %s isn't kept", async (_, typedName) => {
    const { version } = await publish();
    await refuses("bad name", { typedName, version }, ["typedName"]);
  });

  test("on a site with no list, and by the other site's list", async () => {
    const { version } = await publish(OTHER);
    for (const url of [undefined, "https://example-name-123.convex.cloud"]) {
      vi.stubEnv("CONVEX_CLOUD_URL", url);
      await refuses("unknown site", { version, sha256: OTHER });
    }
    // The live site has no list, and can withdraw what was published there.
    vi.stubEnv("CONVEX_CLOUD_URL", LIVE_URL);
    await refuses("not known", { sha256: TWO });
    expect(await withdraw({ version, sha256: OTHER })).toMatchObject({
      result: "accepted",
    });
  });
});

describe("a withdrawn file isn't loaded", () => {
  test("not for the first time, and not again when its file is lost", async () => {
    await load();
    await load(two, TWO);
    await withdraw();
    await withdraw({ sha256: TWO });
    await t.run(async (ctx) => {
      const [, never] = await ctx.db.query("signDrafts").collect();
      if (!never) throw new Error("no draft");
      await ctx.db.delete(never._id);
      await ctx.storage.delete(never.storageId);
    });
    const before = await kept();
    expect(await load()).toBe("refused");
    expect(await load(two, TWO)).toBe("refused");
    const [draft] = before.drafts;
    if (!draft) throw new Error("no draft");
    await t.run((ctx) => ctx.storage.delete(draft.storageId));
    expect(
      await t.mutation(internal.paperLoading.loadPaper, {
        ...{ file: one.buffer, sha256: ONE, typedName: "Wanda Example" },
        storeLostFileAgain: true,
      }),
    ).toBe("refused");
    expect(await loads()).toEqual([
      ...["stored", "stored"],
      ...Array<string>(3).fill("withdrawn"),
    ]);
    expect(await kept()).toEqual(before);
    const files = await t.run((ctx) =>
      ctx.db.system.query("_storage").collect(),
    );
    expect(files).toEqual([]);
  });

  test("another paper still is", async () => {
    await load();
    await withdraw();
    expect(await load(two, TWO)).toBe("accepted");
  });

  test("loaded and withdrawn at once: withdrawn, whichever goes first", async () => {
    const [loaded] = await Promise.all([load(), withdraw()]);
    await load(two, TWO);
    const [, late] = await Promise.all([
      withdraw({ sha256: TWO }),
      load(two, TWO),
    ]);
    expect([loaded, late]).toEqual(["accepted", "refused"]);
    const { withdrawals } = await kept();
    expect(withdrawals.map((row) => row.sha256)).toEqual([ONE, TWO]);
    // The one that was stored first is blocked from now on too.
    expect(await load()).toBe("refused");
  });
});

describe("a withdrawn file isn't given", () => {
  const WITHDRAWN = "Example paper was withdrawn. Untick it.";
  let worker: Id<"adminUsers">;
  beforeEach(async () => {
    worker = (await person(t, "employee")).id;
  });
  /** One that is given in a list, with the same file as one to sign: only that
   * one can be withdrawn. paperGiving.test.ts gives one to sign. */
  const publishPage = (sha256 = ONE, title = "Example paper") =>
    publish(sha256, title, "acknowledge");
  const give = (...taskIds: TaskId[]) =>
    t.mutation(api.onboarding.assign, {
      ...{ token: owner.token, userId: worker, taskIds },
    });
  const refusesToGive = async (...taskIds: TaskId[]) => {
    const before = await kept();
    await expect(give(...taskIds)).rejects.toMatchObject({ data: WITHDRAWN });
    expect(await kept()).toEqual(before);
  };

  test("nothing else in that list is given either", async () => {
    const { taskId } = await publishPage();
    const { version } = await publish();
    const good = await publishPage(TWO, "Other file");
    await withdraw({ version });
    await refusesToGive(taskId);
    await refusesToGive(good.taskId, taskId);
    await refusesToGive(taskId, good.taskId);
    await give(good.taskId);
    expect((await kept()).tasks).toHaveLength(1);
  });

  test("retired and not brought back, in use all the same, or in another version: still not", async () => {
    const { taskId } = await publishPage();
    const { version } = await publish();
    await withdraw({ version });
    const sent = { token: owner.token, taskId };
    await t.mutation(api.onboarding.retireTask, sent);
    await expect(t.mutation(api.onboarding.unretireTask, sent)).rejects.toThrow(
      "was withdrawn, so it can't be brought back.",
    );
    await t.run((ctx) => ctx.db.patch(taskId, { active: true }));
    await refusesToGive(taskId);
    await addEdition(taskId, ONE);
    await refusesToGive(taskId);
    await refusesToGive((await publishPage()).taskId);
    // An edition with another file can be given.
    await addEdition(taskId, TWO);
    await give(taskId);
    expect((await kept()).tasks).toHaveLength(1);
  });

  test("an open task with it can still be closed", async () => {
    const { taskId, version } = await publish();
    await t.run((ctx) => saveGiven(ctx, owner.id, worker, taskId));
    await withdraw({ version });
    const [task] = (await kept()).tasks;
    if (!task) throw new Error("no task");
    await t.mutation(api.onboarding.closeTask, {
      ...{ token: owner.token, assignmentId: task._id },
      reason: "The paper was withdrawn",
    });
    expect((await kept()).tasks).toMatchObject([{ state: "waived" }]);
  });
});

describe("who can start it", () => {
  test("it is the module's only function, and no browser can call it", () => {
    expect(Object.keys(paperWithdrawing)).toEqual(["withdrawPaper"]);
    const { isInternal, isPublic } = paperWithdrawing.withdrawPaper as {
      isInternal?: boolean;
      isPublic?: boolean;
    };
    expect(isInternal).toBe(true);
    expect(isPublic).toBeUndefined();
    // No bytes, and no account.
    const args = argsOf(paperWithdrawing.withdrawPaper as never);
    expect(Object.keys(JSON.parse(args).value).sort()).toEqual([
      ...["sha256", "typedName", "version"],
    ]);
  });

  test("no workflow and no package script names it", () => {
    const files = import.meta.glob<string>(
      ["../.github/workflows/*.{yml,yaml}", "../package.json"],
      { query: "?raw", import: "default", eager: true },
    );
    expect(Object.keys(files)).toContain("../package.json");
    expect(Object.keys(files)).toContain("../.github/workflows/ci.yml");
    for (const [name, text] of Object.entries(files)) {
      expect(text, name).not.toMatch(/withdraw-?(sign-?)?paper|paper-?withd/i);
    }
  });
});
