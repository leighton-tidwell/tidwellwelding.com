import type { WithoutSystemFields } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import crons from "./crons";
import schema from "./schema";
import { PAGE, WRONG_COPIES } from "./signedFileCheck";
import { person, setup } from "./testing.setup";

const MINUTE = 60 * 1000;
const NOW = Date.UTC(2027, 2, 15, 10);

beforeEach(() => {
  // Planned work starts only when a test moves the clock.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const none = { checked: 0, missing: 0, changed: 0 };
const one = { ...none, checked: 1 };
const missing = { ...one, missing: 1 };
const changed = { ...one, changed: 1 };

/** One document, one signature on it from an hour ago and its finished copy,
 * each file in storage as its row says. */
async function signed() {
  const t = setup();
  const add = <N extends TableNames>(
    table: N,
    row: WithoutSystemFields<Doc<N>>,
  ) => t.run((ctx) => ctx.db.insert(table, row));
  const set = <N extends TableNames>(id: Id<N>, change: Partial<Doc<N>>) =>
    t.run((ctx) => ctx.db.patch(id, change));
  const remove = (id: Id<TableNames>) => t.run((ctx) => ctx.db.delete(id));
  const drop = (id: Id<"_storage">) => t.run((ctx) => ctx.storage.delete(id));
  /** A file in storage, and what a row says about it. */
  const store = async (text: string) => {
    const bytes = new TextEncoder().encode(text);
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([text])));
    const sha256 = Buffer.from(hash).toString("hex");
    return { storageId, sha256, bytes: bytes.byteLength };
  };

  const { id: userId } = await person(t, "employee");
  const at = NOW - 60 * MINUTE;
  const [title, createdBy] = ["Example paper", userId];
  const taskId = await add("onboardingTasks", {
    ...{ title, createdBy, kind: "sign", audience: "employee" },
    ...{ active: true, updatedAt: at },
  });
  const paper = await store("Invented paper");
  const { storageId: key, ...facts } = paper;
  const version = {
    ...{ taskId, title, createdBy, createdAt: at, number: 1 },
    ...{ bucket: "signing" as const, file: { key: key as string, ...facts } },
  };
  const versionId = await add("onboardingVersions", version);
  const assignmentId = await add("onboardingAssignments", {
    ...{ userId, taskId, versionId, kind: "sign", order: 0 },
    ...{ assignedBy: userId, assignedAt: at, state: "done" },
  });
  const session = await t.run((ctx) => ctx.db.query("adminSessions").first());
  if (!session) throw new Error("not signed in");
  const record: WithoutSystemFields<Doc<"signRecords">> = {
    ...{ userId, assignmentId, versionId, sha256: paper.sha256, signedAt: at },
    ...{ act: "agreed", statement: "I agree to the example." },
    ...{ consentVersion: "v1", consentWording: "TEST consent" },
    ...{ accountEmail: "employee@example.com", typedName: "Wanda Exámple" },
    ...{ releasedAt: at, passwordCheckedAt: at, schemaVersion: 1 },
    ...{ sessionId: session._id, sessionStartedAt: at },
    ...{ passwordSetAt: at, passwordSetFrom: null, linkSent: null },
    ...{ earlierPasswordOnRecord: false, nameDiffers: true },
    nameChanged: false,
  };
  const recordId = await add("signRecords", record);
  const copy = await store("Invented copy");
  const copyId = await add("signFiles", { recordId, ...copy, madeAt: at });

  const checks = () =>
    t.run((ctx) => ctx.db.query("signedFileChecks").collect());
  /** Lets the planned steps run, at most so many, until the newest check is
   * finished. */
  const steps = async (most = 1000) => {
    for (let i = 0; i < most; i++) {
      vi.advanceTimersByTime(1);
      await t.finishInProgressScheduledFunctions();
      if ((await checks()).at(-1)?.finishedAt) return;
    }
  };
  return {
    ...{ t, add, set, remove, drop, store, steps, checks },
    ...{ paper, version, versionId, record, recordId, copy, copyId },
    /** One whole check, and what it found. */
    check: async () => {
      await t.mutation(internal.signedFileCheck.start, {});
      await steps();
      const row = (await checks()).at(-1);
      if (!row?.finishedAt) throw new Error("not finished");
      const { documents, signatures, copies, lateCopies } = row;
      return { documents, signatures, copies, lateCopies };
    },
  };
}
type Signed = Awaited<ReturnType<typeof signed>>;

const fine = { documents: one, signatures: one, copies: one, lateCopies: 0 };

test("runs every day, an hour after the cleanup of files", () => {
  expect(crons.crons["check signed files"]).toMatchObject({
    name: "signedFileCheck:start",
    schedule: { type: "daily", hourUTC: 10, minuteUTC: 0 },
  });
});

test("with nothing signed and no document, the check still finishes", async () => {
  const t = setup();
  await t.mutation(internal.signedFileCheck.start, {});
  for (let i = 0; i < 3; i++) {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  }
  const rows = await t.run((ctx) => ctx.db.query("signedFileChecks").collect());
  expect(rows).toMatchObject([
    {
      ...{ startedAt: NOW, finishedAt: NOW + 3 },
      ...{ documents: none, signatures: none, copies: none, lateCopies: 0 },
    },
  ]);
});

describe("what it finds", () => {
  const cases: [
    string,
    (s: Signed) => Promise<unknown>,
    Partial<typeof fine>,
  ][] = [
    ["nothing wrong", async () => {}, {}],
    [
      "the document's file is gone",
      (s) => s.drop(s.paper.storageId),
      { documents: missing, signatures: missing },
    ],
    [
      "the document's row names no file of ours",
      (s) => {
        const file = { ...s.version.file, key: "example-key" };
        return s.set(s.versionId, { file });
      },
      { documents: missing, signatures: missing },
    ],
    [
      "the document has another size",
      (s) => {
        const file = { ...s.version.file, bytes: s.paper.bytes + 1 };
        return s.set(s.versionId, { file });
      },
      { documents: changed, signatures: changed },
    ],
    [
      "the document's row has no size and no SHA-256",
      (s) => s.set(s.versionId, { file: { key: s.paper.storageId } }),
      { documents: changed, signatures: changed },
    ],
    [
      "the document's row now names another whole file: only the signature shows it",
      async (s) => {
        const { storageId: key, ...facts } = await s.store("Another paper");
        await s.set(s.versionId, { file: { key, ...facts } });
      },
      { signatures: changed },
    ],
    [
      "the document's row is gone",
      (s) => s.remove(s.versionId),
      { documents: none, signatures: missing },
    ],
    [
      "the copy's file is gone",
      (s) => s.drop(s.copy.storageId),
      { copies: missing },
    ],
    [
      "the copy has another size",
      (s) => s.set(s.copyId, { bytes: s.copy.bytes + 1 }),
      { copies: changed },
    ],
    [
      "the copy is another file of the same size",
      async (s) => {
        const { storageId } = await s.store("Invented cop?");
        await s.set(s.copyId, { storageId });
      },
      { copies: changed },
    ],
    [
      "a signature has no copy after an hour",
      (s) => s.remove(s.copyId),
      { copies: none, lateCopies: 1 },
    ],
    [
      "a signature has no copy yet, a minute less than an hour after it",
      async (s) => {
        await s.remove(s.copyId);
        await s.set(s.recordId, { signedAt: NOW - 59 * MINUTE });
      },
      { copies: none },
    ],
    [
      "a video is no document to sign",
      async (s) => {
        const file = { key: "videos/example.mp4" };
        await s.add("onboardingVersions", {
          ...{ ...s.version, bucket: "resources", number: 2, file },
        });
      },
      {},
    ],
  ];
  test.each(cases)("%s", async (_, change, found) => {
    const s = await signed();
    await change(s);
    expect(await s.check()).toEqual({ ...fine, ...found });
  });
});

describe("a check of more than one page", () => {
  /** One row more than two pages of each kind, the last one's file missing. */
  const many = async () => {
    const s = await signed();
    const gone = await s.store("Gone");
    await s.drop(gone.storageId);
    const { storageId: key, ...facts } = gone;
    await s.t.run(async (ctx) => {
      for (let i = 1; i <= PAGE * 2; i++) {
        const last = i === PAGE * 2;
        const versionId = await ctx.db.insert("onboardingVersions", {
          ...{ ...s.version, number: i + 1 },
          ...(last ? { file: { key, ...facts } } : {}),
        });
        const recordId = await ctx.db.insert("signRecords", {
          ...{ ...s.record, versionId },
        });
        await ctx.db.insert("signFiles", {
          ...{ recordId, madeAt: NOW, ...(last ? gone : s.copy) },
        });
      }
    });
    return s;
  };
  const all = { ...none, checked: PAGE * 2 + 1, missing: 1 };

  test("looks at every row once, also at the last", async () => {
    const s = await many();
    const found = {
      documents: all,
      signatures: all,
      copies: all,
      lateCopies: 0,
    };
    expect(await s.check()).toEqual(found);
  });

  test("adds up the late copies of every page", async () => {
    const s = await many();
    await s.t.run(async (ctx) => {
      const rows = await ctx.db.query("signFiles").collect();
      for (const i of [1, 2, PAGE + 1]) {
        const row = rows[i];
        if (!row) throw new Error("no such copy");
        await ctx.db.delete(row._id);
      }
    });
    expect(await s.check()).toMatchObject({ signatures: all, lateCopies: 3 });
  });

  test("a full page of videos doesn't hide the document after it", async () => {
    const s = await signed();
    const gone = await s.store("Gone");
    await s.drop(gone.storageId);
    const { storageId: key, ...facts } = gone;
    await s.t.run(async (ctx) => {
      await ctx.db.delete(s.recordId);
      await ctx.db.delete(s.copyId);
      await ctx.db.delete(s.versionId);
      for (let number = 1; number <= PAGE; number++) {
        await ctx.db.insert("onboardingVersions", {
          ...{ ...s.version, bucket: "resources", number },
          file: { key: "videos/example.mp4" },
        });
      }
      await ctx.db.insert("onboardingVersions", {
        ...{ ...s.version, number: PAGE + 1, file: { key, ...facts } },
      });
    });
    expect(await s.check()).toMatchObject({ documents: missing });
  });

  test("has no time of finishing until every row was looked at", async () => {
    const s = await many();
    await s.t.mutation(internal.signedFileCheck.start, {});
    await s.steps(8);
    const [going] = await s.checks();
    expect(going).toMatchObject({ documents: all, signatures: all });
    expect(going?.copies.checked).toBe(PAGE * 2);
    expect(going).not.toHaveProperty("finishedAt");
    await s.steps(1);
    const [done] = await s.checks();
    expect(done).toMatchObject({ copies: all, finishedAt: Date.now() });
  });
});

describe("which copies it found wrong", () => {
  const AGAIN = NOW - 30 * MINUTE;
  /** One more signature, so many minutes after the first, with its finished copy and
   * its job. */
  const another = async (s: Signed, minutes: number, wrongFileAt?: number) => {
    const signedAt = s.record.signedAt + minutes * MINUTE;
    const recordId = await s.add("signRecords", { ...s.record, signedAt });
    const copy = await s.store(`Invented copy ${minutes}`);
    const row = { recordId, ...copy, madeAt: signedAt };
    const copyId = await s.add("signFiles", row);
    await s.add("signCopyJobs", {
      ...{ recordId, queuedAt: signedAt, tries: 1, doneAt: signedAt },
      wrongFileAt,
    });
    return { copyId, drop: () => s.drop(copy.storageId) };
  };
  const ask = async (s: Signed) => {
    const { token } = await person(s.t, "owner");
    return () => s.t.query(api.signedCopyOpens.foundWrong, { token });
  };

  test("a missing, a changed and a marked one, each once, with the person and the document", async () => {
    const s = await signed();
    const found = await ask(s);
    expect(await found()).toBeNull();
    const gone = await another(s, 1);
    await gone.drop();
    const other = await another(s, 2);
    await s.set(other.copyId, { bytes: 1 });
    await another(s, 3, AGAIN);
    const both = await another(s, 4, AGAIN);
    await both.drop();
    expect((await s.check()).copies).toEqual({
      ...{ checked: 5, missing: 2, changed: 1, marked: 1 },
    });
    const { taskId } = s.version;
    const row = (minutes: number, problem: string) => ({
      ...{ person: "employee", paper: "Example paper", taskId, problem },
      signedAt: s.record.signedAt + minutes * MINUTE,
    });
    expect(await found()).toEqual({
      checkedAt: Date.now(),
      rows: [
        ...[row(1, "missing"), row(2, "changed")],
        ...[row(3, "marked"), row(4, "missing")],
      ],
      more: false,
    });
  });

  test("the next check names none that is right again, and until it ends the last one counts", async () => {
    const s = await signed();
    const found = await ask(s);
    await s.set(s.copyId, { bytes: 1 });
    await s.check();
    const first = await found();
    expect(first?.rows).toHaveLength(1);
    await s.set(s.copyId, { bytes: s.copy.bytes });
    await s.t.mutation(internal.signedFileCheck.start, {});
    expect(await found()).toEqual(first);
    await s.steps();
    const checkedAt = Date.now();
    expect(await found()).toEqual({ checkedAt, rows: [], more: false });
  });

  test("it names the first 100 and counts them all", async () => {
    const s = await signed();
    const found = await ask(s);
    await s.drop(s.copy.storageId);
    const more = (count: number) =>
      s.t.run(async (ctx) => {
        for (let i = 0; i < count; i++) {
          const recordId = await ctx.db.insert("signRecords", s.record);
          const row = { recordId, ...s.copy, madeAt: NOW };
          await ctx.db.insert("signFiles", row);
        }
      });
    await more(WRONG_COPIES - 1);
    await s.check();
    const full = await found();
    expect(full?.rows).toHaveLength(WRONG_COPIES);
    expect(full?.more).toBe(false);
    await more(1);
    expect((await s.check()).copies.missing).toBe(WRONG_COPIES + 1);
    expect(await found()).toMatchObject({ rows: full?.rows, more: true });
  });

  test("a right copy with a job isn't marked", async () => {
    const s = await signed();
    const found = await ask(s);
    await another(s, 1);
    expect((await s.check()).copies).toEqual({ ...none, checked: 2 });
    expect(await found()).toMatchObject({ rows: [], more: false });
  });

  test("more counts the marked ones", async () => {
    const s = await signed();
    const found = await ask(s);
    await s.t.run(async (ctx) => {
      for (let i = 0; i <= WRONG_COPIES; i++) {
        const recordId = await ctx.db.insert("signRecords", s.record);
        await ctx.db.insert("signFiles", { recordId, ...s.copy, madeAt: NOW });
        await ctx.db.insert("signCopyJobs", {
          ...{ recordId, queuedAt: NOW, tries: 1, doneAt: NOW },
          wrongFileAt: NOW,
        });
      }
    });
    expect((await s.check()).copies.marked).toBe(WRONG_COPIES + 1);
    const all = await found();
    expect(all?.rows).toHaveLength(WRONG_COPIES);
    expect(all?.more).toBe(true);
  });
});

test("the next day's check starts at zero and leaves the first one's row alone", async () => {
  const s = await signed();
  await s.check();
  const [first] = await s.checks();
  await s.drop(s.copy.storageId);
  expect(await s.check()).toEqual({ ...fine, copies: missing });
  const rows = await s.checks();
  expect(rows).toHaveLength(2);
  expect(rows[0]).toEqual(first);
});

test("a step that comes again after the end counts nothing twice", async () => {
  const s = await signed();
  await s.check();
  const [done] = await s.checks();
  if (!done) throw new Error("no check");
  for (const part of ["documents", "signatures", "copies"] as const) {
    await s.t.mutation(internal.signedFileCheck.step, {
      ...{ checkId: done._id, part, cursor: null },
    });
  }
  expect(await s.checks()).toEqual([done]);
});

describe("a check that isn't finished when the next one starts", () => {
  /** The first check after two of its three parts, and the next day. */
  const halfway = async () => {
    const s = await signed();
    await s.t.mutation(internal.signedFileCheck.start, {});
    await s.steps(2);
    const [first] = await s.checks();
    expect(first).toMatchObject({ signatures: one, copies: none });
    expect(first).not.toHaveProperty("finishedAt");
    return { s, first };
  };
  const planned = (s: Signed) =>
    s.t.run(async (ctx) => {
      const jobs = await ctx.db.system.query("_scheduled_functions").collect();
      return jobs.filter(({ state }) => state.kind === "pending");
    });

  test("one that stopped blocks nothing and never counts as finished", async () => {
    const { s, first } = await halfway();
    const [job, ...others] = await planned(s);
    if (!job) throw new Error("nothing planned");
    expect(others).toEqual([]);
    await s.t.run((ctx) => ctx.scheduler.cancel(job._id));
    vi.setSystemTime(NOW + 24 * 60 * MINUTE);
    expect(await s.check()).toEqual(fine);
    expect((await s.checks())[0]).toEqual(first);
  });

  test("one that is still going stops there, and only the new one goes on", async () => {
    const { s, first } = await halfway();
    expect(await s.check()).toEqual(fine);
    const [old, , ...more] = await s.checks();
    expect(old).toEqual(first);
    expect(more).toEqual([]);
    expect(await planned(s)).toEqual([]);
  });
});

test("it changes no other row and no file", async () => {
  const s = await signed();
  await s.drop(s.copy.storageId);
  const everything = () =>
    s.t.run(async (ctx) => {
      const tables = Object.keys(schema.tables) as TableNames[];
      const rows = await Promise.all(
        tables
          .filter((table) => table !== "signedFileChecks")
          .map((table) => ctx.db.query(table).collect()),
      );
      return [rows, await ctx.db.system.query("_storage").collect()];
    });
  const before = await everything();
  await s.check();
  expect(await everything()).toEqual(before);
});

test("its row holds only times, numbers and which copies are wrong", () => {
  const { fields } = schema.tables.signedFileChecks.validator;
  const { documents, signatures, copies, wrongCopies, ...rest } = fields;
  expect(Object.keys(rest).sort()).toEqual([
    "finishedAt",
    "lateCopies",
    "startedAt",
  ]);
  const inner = [documents, signatures, copies].flatMap((count) =>
    Object.values(count.fields),
  );
  const kinds = [...Object.values(rest), ...inner].map(({ kind }) => kind);
  expect(new Set(kinds)).toEqual(new Set(["float64"]));
  const { copyId, state, ...others } = wrongCopies.element.fields;
  expect(others).toEqual({});
  expect(copyId.tableName).toBe("signFiles");
  expect(state.members.map(({ value }) => value)).toEqual([
    "missing",
    "changed",
    "marked",
  ]);
});
