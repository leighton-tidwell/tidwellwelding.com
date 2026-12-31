// @vitest-environment node
import type { WithoutSystemFields } from "convex/server";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fingerprint, pageTexts } from "../src/lib/signed-pdf/page-texts";
import { drawnText, readPdf, readRows } from "../src/lib/signed-pdf/read-back";
import { api, internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import crons from "./crons";
import { TURN_LASTS, takeTurnNow } from "./paperTurn";
import {
  isCopyLate,
  isCopyStopped,
  MAX_TRIES,
  RETRY_AFTER,
  TRIES_AGAIN,
} from "./signedCopies";
// Loaded here because its first load never ends once the clock below is fake.
import "./signedCopyPdf";
import { approvedConsent, person, setup } from "./testing.setup";

/** How Convex's own `ctx.storage` reaches the files, here in convex-test. */
declare const Convex: { readonly jsSyscall: object };

/** What the tests change in the mock below. */
const fake = vi.hoisted(() => ({
  /** Runs instead of making the PDF, or before it when it gives nothing. */
  finish: undefined as
    | (() => Promise<Uint8Array<ArrayBuffer> | undefined>)
    | undefined,
  /** Runs before each hash the job works out: of the original it read, the copy
   * it made and the copy it read back. */
  hash: undefined as ((call: number) => string | undefined) | undefined,
  hashes: 0,
}));
vi.mock("../src/lib/signed-pdf/finish-signed-pdf", async (original) => {
  const real =
    await original<typeof import("../src/lib/signed-pdf/finish-signed-pdf")>();
  const finishSignedPdf: typeof real.finishSignedPdf = async (...args) =>
    (await fake.finish?.()) ?? (await real.finishSignedPdf(...args));
  const sha256Hex: typeof real.sha256Hex = async (bytes) => {
    fake.hashes += 1;
    return fake.hash?.(fake.hashes) ?? (await real.sha256Hex(bytes));
  };
  return { ...real, finishSignedPdf, sha256Hex };
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
/** The biggest file `papers.open` gives. */
const MAX_COPY_BYTES = 15 * 1024 * 1024;
const SIGNED = Date.UTC(2027, 2, 15, 16);

const LEVELS = ["error", "warn", "log", "info", "debug"] as const;
/** Everything the code logged, with how. */
const logged = () =>
  LEVELS.flatMap((level) =>
    vi.mocked(console[level]).mock.calls.map((call) => [level, ...call]),
  );

beforeEach(() => {
  // Planned work starts only when a test moves the clock.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(SIGNED);
  for (const level of LEVELS) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  Object.assign(fake, { finish: undefined, hash: undefined, hashes: 0 });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");

async function makeOriginal() {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([300, 400]).drawText("Invented page", { font });
  return new Uint8Array(await pdf.save());
}

/** One saved signature with its document in storage and its job, as
 * `recordSignature` leaves them. Signing is off: there is no switch at all. */
async function signed(change: Partial<Doc<"signRecords">> = {}) {
  const t = setup();
  const add = <N extends TableNames>(
    table: N,
    row: WithoutSystemFields<Doc<N>>,
  ) => t.run((ctx) => ctx.db.insert(table, row));
  const set = <N extends TableNames>(id: Id<N>, change: Partial<Doc<N>>) =>
    t.run((ctx) => ctx.db.patch(id, change));
  const all = <N extends TableNames>(table: N) =>
    t.run((ctx) => ctx.db.query(table).collect());

  const { id: userId } = await person(t, "employee");
  const original = await makeOriginal();
  const store = (bytes: Uint8Array<ArrayBuffer>) =>
    t.run((ctx) => ctx.storage.store(new Blob([bytes])));
  const key = await store(original);
  const sha = await sha256(original);
  const [title, createdBy, createdAt] = ["Example paper", userId, SIGNED];
  const taskId = await add("onboardingTasks", {
    ...{ title, createdBy, kind: "sign", audience: "employee" },
    ...{ active: true, updatedAt: SIGNED },
  });
  const file = { key, sha256: sha, bytes: original.byteLength };
  const versionId = await add("onboardingVersions", {
    ...{ taskId, title, createdBy, createdAt, number: 1 },
    ...{ bucket: "signing", file },
  });
  const assignmentId = await add("onboardingAssignments", {
    ...{ userId, taskId, versionId, kind: "sign", order: 0 },
    ...{ assignedBy: userId, assignedAt: SIGNED, state: "done" },
  });
  const signVersion = {
    editionLabel: "1.0",
    editionDate: Date.UTC(2027, 0, 2),
    act: "agreed" as const,
    statement: "I agree to the example.",
  };
  const signVersionId = await add("signVersions", {
    ...{ versionId, ...signVersion, pages: 1 },
    ...(await approvedConsent()),
  });
  const [session] = await all("adminSessions");
  if (!session) throw new Error("not signed in");
  const record = {
    ...{ userId, assignmentId, versionId, sha256: sha, signedAt: SIGNED },
    ...{ act: signVersion.act, statement: signVersion.statement },
    ...{ consentVersion: "v1", consentWording: "TEST consent" },
    accountEmail: "employee@example.com",
    accountName: "Wanda Old Name",
    typedName: "Wanda Exámple",
    releasedAt: SIGNED - 2 * MINUTE,
    passwordCheckedAt: SIGNED - MINUTE,
    ...{ schemaVersion: 1 as const, layoutVersion: 1 },
    ...{ sessionId: session._id, sessionStartedAt: SIGNED },
    ...{ passwordSetAt: SIGNED, passwordSetFrom: null, linkSent: null },
    ...{ earlierPasswordOnRecord: false, nameDiffers: true },
    nameChanged: false,
    ...change,
  };
  const old = record.replaces;
  const textsSha256 = await fingerprint(
    pageTexts({
      ...{ ...record, title, recordId: "stand-in" },
      editionLabel: signVersion.editionLabel,
      editionDate: signVersion.editionDate,
      replaces: old && { recordId: old, signedAt: SIGNED },
    }),
  );
  const recordId = await add("signRecords", {
    ...{ ...record, textsSha256 },
    ...("textsSha256" in change ? { textsSha256: change.textsSha256 } : {}),
  });
  const jobId = await add("signCopyJobs", {
    ...{ recordId, queuedAt: SIGNED, tries: 0 },
  });

  const fileAt = async (id: Id<"_storage">) => {
    const { file, type } = await t.run(async (ctx) => {
      const blob = await ctx.storage.get(id);
      if (!blob) throw new Error("no file");
      return { file: await blob.arrayBuffer(), type: blob.type };
    });
    return { bytes: new Uint8Array(file), type };
  };
  /** Moves the clock, then lets everything that is due by then finish. Work
   * planned for "at once" is due a few milliseconds later in convex-test. */
  const pass = async (ms = 0) => {
    vi.advanceTimersByTime(ms);
    for (let i = 0; i < 4; i++) {
      await t.finishInProgressScheduledFunctions();
      vi.advanceTimersByTime(20);
    }
    await t.finishInProgressScheduledFunctions();
  };
  return {
    ...{ t, add, set, all, store, fileAt, pass, original, key },
    ...{ userId, taskId, versionId, assignmentId, signVersionId, file },
    ...{ recordId, jobId },
    /** The first try, or the one after `tries` others. */
    start: async (tries = 0) => {
      await t.mutation(internal.signedCopies.start, { jobId, tries });
      await pass();
    },
    job: () => t.run((ctx) => ctx.db.get(jobId)),
    /** Takes the turn, whoever has it. */
    newTurn: () =>
      t.run(async (ctx) => {
        for (const { _id } of await ctx.db.query("paperTurns").collect()) {
          await ctx.db.delete(_id);
        }
        const taken = { turn: 1, takenUntil: Date.now() + TURN_LASTS };
        await ctx.db.insert("paperTurns", taken);
        return taken.turn;
      }),
    /** The IDs of every file in storage but the original. */
    stored: () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query("_storage").collect())
          .map(({ _id }) => _id)
          .filter((id) => id !== key),
      ),
    /** The finished file, checked against its row. */
    copy: async () => {
      const rows = await all("signFiles");
      expect(rows).toHaveLength(1);
      const [row] = rows;
      if (!row) throw new Error("no row");
      const { bytes, type } = await fileAt(row.storageId);
      expect(row).toMatchObject({ recordId, bytes: bytes.byteLength });
      expect(row.sha256).toBe(await sha256(bytes));
      return { row, bytes, type };
    },
    /** That the job isn't done, no row names a copy, and why. A file without a
     * row may be left. */
    none: async (problem: Doc<"signCopyJobs">["problem"]) => {
      const job = await t.run((ctx) => ctx.db.get(jobId));
      expect(job).toMatchObject({ problem });
      expect(job).not.toHaveProperty("doneAt");
      expect(await all("signFiles")).toEqual([]);
    },
  };
}
type Signed = Awaited<ReturnType<typeof signed>>;

/** What a row of the signature pages says, its lines as one text. */
const said = async (bytes: Uint8Array, label: string) => {
  const rows = await readRows(bytes, 1);
  return rows
    .find(([first]) => first === label)
    ?.slice(1)
    .join(" ");
};

describe("the lasting copy", () => {
  test("is the original with the signature pages after it, and has one row", async () => {
    const s = await signed();
    await s.start();
    const { row, bytes, type } = await s.copy();
    expect(type).toBe("application/pdf");
    expect(bytes.slice(0, s.original.length)).toEqual(s.original);
    const [, page] = (await readPdf(bytes)).getPages();
    const texts = page && drawnText(page).map(({ text }) => text);
    expect(texts?.join(" ")).toContain(s.recordId);
    expect(await said(bytes, "Document")).toBe("Example paper");
    expect(await said(bytes, "Statement")).toBe("I agree to the example.");
    expect(await said(bytes, "Signed")).toContain("March 15, 2027");
    expect(await s.stored()).toEqual([row.storageId]);
    expect(await s.job()).toMatchObject({ tries: 1, doneAt: row.madeAt });
    expect(await s.job()).not.toHaveProperty("problem");
    expect(logged()).toEqual([]);
  });

  test.each([
    "Łucja Żółć-Ångström",
    "Nguyễn Thị Ánh Tuyết",
    "Ελένη Παπαδοπούλου",
    "Юлія Ґалаґан",
  ])("holds the name %s as it was typed", async (typedName) => {
    const s = await signed({ typedName });
    await s.start();
    const { bytes } = await s.copy();
    expect(await said(bytes, "Signed electronically by")).toBe(typedName);
  });

  test("of a correction names the older record, and never says the reason", async () => {
    const s = await signed();
    const [first] = await s.all("signRecords");
    if (!first) throw new Error("no record");
    const { _id: replaces, _creationTime, ...again } = first;
    const texts = pageTexts({
      ...{ ...again, recordId: "stand-in", title: "Example paper" },
      ...{ editionLabel: "1.0", editionDate: Date.UTC(2027, 0, 2) },
      replaces: { recordId: replaces, signedAt: SIGNED },
    });
    const recordId = await s.add("signRecords", {
      ...{ ...again, replaces, reason: "TEST reason" },
      textsSha256: await fingerprint(texts),
    });
    const job = { recordId, queuedAt: SIGNED, tries: 0 };
    const jobId = await s.add("signCopyJobs", job);
    await s.t.mutation(internal.signedCopies.start, { jobId, tries: 0 });
    await s.pass();
    const [row] = await s.all("signFiles");
    if (!row) throw new Error("no row");
    expect(row.recordId).toBe(recordId);
    const { bytes } = await s.fileAt(row.storageId);
    const text = (await readRows(bytes, 1)).flat().join(" ");
    expect(text).toContain(replaces);
    expect(text).not.toContain("reason");

    // Without the older record there is nothing to name, so no copy.
    const next = await s.add("signRecords", { ...again, replaces });
    const nextJob = await s.add("signCopyJobs", { ...job, recordId: next });
    await s.t.run((ctx) => ctx.db.delete(replaces));
    await s.t.mutation(internal.signedCopies.start, {
      ...{ jobId: nextJob, tries: 0 },
    });
    await s.pass();
    const failed = await s.t.run((ctx) => ctx.db.get(nextJob));
    expect(failed).toMatchObject({ problem: "rows missing" });
    expect(await s.all("signFiles")).toEqual([row]);
  });

  test("says what was signed, also when the account and the consent changed since", async () => {
    const s = await signed();
    await s.set(s.userId, { name: "Wanda New Name", email: "new@example.com" });
    await s.add("signConsents", {
      ...{ version: "v1", wording: "Other", sha256: "c".repeat(64) },
    });
    await s.start();
    const { bytes } = await s.copy();
    const text = (await readRows(bytes, 1)).flat().join(" ");
    expect(text).toContain("Wanda Old Name");
    expect(text).toContain("employee@example.com");
    expect(text).toContain("TEST consent");
    expect(text).not.toMatch(/New Name|new@|Other/);
  });

  test("is made for a locked or deactivated person, a withdrawn paper, and with signing off", async () => {
    const s = await signed();
    await s.set(s.userId, { status: "deactivated" });
    await s.set(s.taskId, { active: false });
    await s.add("signWithdrawals", {
      ...{ sha256: s.file.sha256, versionId: s.versionId },
      ...{ ownerId: s.userId, at: SIGNED },
    });
    const { _id, _creationTime, ...open } = (
      await s.all("onboardingAssignments")
    )[0] as Doc<"onboardingAssignments">;
    await s.add("onboardingAssignments", { ...open, state: "open" });
    await s.add("signSettings", {
      ...{ signingOn: false, updatedBy: s.userId, updatedAt: SIGNED },
    });
    await s.start();
    await s.copy();
  });
});

describe("no copy, and the job says why", () => {
  const cases: [
    string,
    Doc<"signCopyJobs">["problem"],
    (s: Signed) => Promise<unknown>,
  ][] = [
    [
      "the original is gone",
      "original missing",
      (s) => s.t.run((ctx) => ctx.storage.delete(s.key)),
    ],
    [
      "the version names no file of ours",
      "original missing",
      (s) => s.set(s.versionId, { file: { ...s.file, key: "example-key" } }),
    ],
    [
      "one byte of the original changed",
      "original changed",
      async (s) => {
        const bytes = s.original.slice();
        bytes[bytes.length - 1] = 0;
        const file = { ...s.file, key: await s.store(bytes) };
        await s.set(s.versionId, { file });
      },
    ],
    [
      "the original has another size",
      "original changed",
      async (s) => {
        const file = { ...s.file, bytes: s.file.bytes + 1 };
        await s.set(s.versionId, { file });
      },
    ],
    [
      "the version now names another file, whole and of the right size",
      "original changed",
      async (s) => {
        const bytes = s.original.slice();
        bytes[bytes.length - 1] = 0;
        const file = { key: await s.store(bytes), sha256: await sha256(bytes) };
        await s.set(s.versionId, { file: { ...s.file, ...file } });
      },
    ],
    [
      "the version has another title",
      "texts changed",
      (s) => s.set(s.versionId, { title: "Other paper" }),
    ],
    [
      "the version has another edition",
      "texts changed",
      (s) => s.set(s.signVersionId, { editionLabel: "2.0" }),
    ],
    [
      "the version has another date",
      "texts changed",
      (s) => s.set(s.signVersionId, { editionDate: SIGNED }),
    ],
    [
      "the record has another name",
      "texts changed",
      (s) => s.set(s.recordId, { typedName: "Otto Sample" }),
    ],
    [
      "the record has no fingerprint",
      "texts changed",
      (s) => s.set(s.recordId, { textsSha256: undefined }),
    ],
    [
      "the record was signed with a layout there is no code for",
      "texts changed",
      async (s) => {
        const { jobId } = s;
        const row = await s.t.query(internal.signedCopies.load, { jobId });
        if (!row) throw new Error("no row");
        const { fields } = pageTexts(row.facts);
        const textsSha256 = await fingerprint({ layoutVersion: 2, fields });
        await s.set(s.recordId, { layoutVersion: 2, textsSha256 });
      },
    ],
    [
      "only the record's layout is one there is no code for",
      "not made",
      (s) => s.set(s.recordId, { layoutVersion: 2 }),
    ],
    [
      "a row of the version is gone",
      "rows missing",
      (s) => s.t.run((ctx) => ctx.db.delete(s.signVersionId)),
    ],
  ];
  test.each(cases)("%s", async (_, problem, change) => {
    const s = await signed();
    await change(s);
    const before = await s.stored();
    await s.start();
    await s.none(problem);
    expect(await s.stored()).toEqual(before);
    expect(logged()).toEqual([["error", "No signed copy", s.jobId, problem]]);
  });

  test("the copy is over what can be opened, and nothing is stored", async () => {
    const s = await signed();
    fake.finish = async () => new Uint8Array(MAX_COPY_BYTES + 1);
    await s.start();
    await s.none("too big");
    expect(await s.stored()).toEqual([]);
    fake.finish = async () => new Uint8Array(MAX_COPY_BYTES);
    await s.pass(MINUTE);
    expect((await s.copy()).bytes).toHaveLength(MAX_COPY_BYTES);
  });

  test("what was stored isn't what was made", async () => {
    const s = await signed();
    fake.hash = (call) => (call === 3 ? "d".repeat(64) : undefined);
    await s.start();
    await s.none("not stored");

    // Nor when nothing is there to read back.
    const gone = await signed();
    const real = Object.getOwnPropertyDescriptor(Convex, "jsSyscall")?.get;
    vi.spyOn(Convex, "jsSyscall", "get").mockImplementation(
      () => async (op: string, args: { storageId?: string }) =>
        op === "storage/getBlob" && args.storageId !== gone.key
          ? null
          : await real?.()(op, args),
    );
    fake.hash = undefined;
    await gone.start();
    await gone.none("not stored");
    expect(await gone.stored()).toHaveLength(1);
  });

  test("an error's own words are neither saved nor logged", async () => {
    const s = await signed();
    fake.finish = async () => {
      throw new Error("Wanda Exámple");
    };
    await s.start();
    await s.none("not made");
    expect(logged()).toEqual([
      ["error", "No signed copy", s.jobId, "not made"],
    ]);
  });
});

describe("tries", () => {
  const tries = async (s: Signed) => (await s.job())?.tries;

  test("at once, then after 1, 5 and 15 minutes, and then no more on its own", async () => {
    const s = await signed();
    await s.t.run((ctx) => ctx.storage.delete(s.key));
    await s.start();
    expect(await tries(s)).toBe(1);
    for (const [i, minutes] of [1, 5, 15].entries()) {
      await s.pass(minutes * MINUTE - SECOND);
      expect(await tries(s)).toBe(i + 1);
      await s.pass(SECOND);
      expect(await tries(s)).toBe(i + 2);
    }
    await s.pass(DAY);
    expect(await tries(s)).toBe(4);
  });

  test("a new try clears why the last one failed, before it has an answer of its own", async () => {
    const s = await signed();
    await s.t.run((ctx) => ctx.storage.delete(s.key));
    await s.start();
    await s.none("original missing");
    await s.t.mutation(internal.signedCopies.start, {
      ...{ jobId: s.jobId, tries: 1 },
    });
    expect(await tries(s)).toBe(2);
    expect(await s.job()).not.toHaveProperty("problem");
    await s.pass();
    await s.none("original missing");
  });

  test("a crash before the file is stored: the next try waits until its turn is freed, and makes the copy", async () => {
    const s = await signed();
    // It never ends, as when the machine it runs on is gone.
    fake.finish = () => new Promise(() => {});
    await s.t.mutation(internal.signedCopies.start, {
      ...{ jobId: s.jobId, tries: 0 },
    });
    vi.advanceTimersByTime(20);
    await vi.waitFor(() => expect(fake.hashes).toBe(1));
    fake.finish = undefined;
    vi.advanceTimersByTime(MINUTE);
    await vi.waitFor(async () => expect(await s.job()).toHaveProperty("waits"));
    expect(await tries(s)).toBe(1);
    vi.advanceTimersByTime(TURN_LASTS - MINUTE - SECOND);
    expect(await s.job()).not.toHaveProperty("doneAt");
    await vi.waitFor(async () => {
      vi.advanceTimersByTime(SECOND);
      expect(await s.job()).toHaveProperty("doneAt");
    });
    expect(await tries(s)).toBe(2);
    expect(await s.job()).not.toHaveProperty("waits");
    await s.copy();
    expect(await s.stored()).toHaveLength(1);
  });

  test("a crash between the file and its row: the next try adds the one row, and the cleanup takes the other file", async () => {
    const s = await signed();
    fake.hash = (call) => {
      if (call === 3) throw new Error("gone");
      return undefined;
    };
    await s.start();
    await s.none("not made");
    const [left] = await s.stored();
    expect(left).toBeTruthy();
    await s.pass(MINUTE);
    const { row } = await s.copy();
    expect(row.storageId).not.toBe(left);
    expect(await s.stored()).toHaveLength(2);
    await s.pass(2 * DAY);
    await s.t.mutation(internal.uploads.deleteAbandoned, {});
    expect(await s.stored()).toEqual([row.storageId]);
    await s.copy();
  });

  test("two that overlap after all: one row, and both made the same bytes", async () => {
    const s = await signed();
    const make = async () => {
      const turn = await s.newTurn();
      await s.t.action(internal.signedCopyPdf.make, { jobId: s.jobId, turn });
    };
    fake.finish = async () => {
      fake.finish = undefined;
      await make();
      return undefined;
    };
    await make();
    const files = await s.stored();
    expect(files).toHaveLength(2);
    const { row, bytes } = await s.copy();
    const other = files.find((id) => id !== row.storageId);
    if (!other) throw new Error("no other file");
    expect((await s.fileAt(other)).bytes).toEqual(bytes);
  });

  test("a second start of the same try does nothing, nor does any once there is a copy", async () => {
    const s = await signed();
    await s.t.run((ctx) => ctx.storage.delete(s.key));
    const planned = () =>
      s.t.run(async (ctx) => {
        const rows = ctx.db.system.query("_scheduled_functions");
        return (await rows.collect()).map(({ name }) => name).sort();
      });
    await s.start();
    const once = await planned();
    expect(once).toEqual([
      // One end is planned when it is taken, one when the run begins.
      ...["paperTurn:expire", "paperTurn:expire"],
      ...["signedCopies:start", "signedCopyPdf:make"],
    ]);
    await s.start();
    expect(await planned()).toEqual(once);
    expect(await tries(s)).toBe(1);

    const done = await signed();
    await done.start();
    const before = await done.job();
    await done.pass(MINUTE);
    await done.start(1);
    expect(await done.job()).toEqual(before);
  });

  test("a late answer of an older try doesn't touch a finished job", async () => {
    const s = await signed();
    await s.start();
    const before = await s.job();
    const late = { jobId: s.jobId, problem: "not made" as const };
    const turn = await s.newTurn();
    await s.t.mutation(internal.signedCopies.note, { ...late, turn });
    expect(await s.job()).toEqual(before);
  });
});

describe("taking turns", () => {
  /** Another signature of the same paper, with its job. */
  async function another(s: Signed, change: Partial<Doc<"signCopyJobs">> = {}) {
    const [first] = await s.all("signRecords");
    if (!first) throw new Error("no record");
    const { _id, _creationTime, ...again } = first;
    const recordId = await s.add("signRecords", again);
    const row = { recordId, queuedAt: SIGNED, tries: 0, ...change };
    return await s.add("signCopyJobs", row);
  }

  test("copies started at the same moment are made one after the other, each once", async () => {
    const s = await signed();
    const jobs = [s.jobId, await another(s), await another(s)];
    const runs = { now: 0, most: 0, all: 0 };
    fake.finish = async () => {
      runs.now += 1;
      runs.all += 1;
      runs.most = Math.max(runs.most, runs.now);
      // Long enough for another run to begin, if one could.
      await new Promise((resolve) => setImmediate(resolve));
      runs.now -= 1;
      return undefined;
    };
    await Promise.all(
      jobs.map((jobId) =>
        s.t.mutation(internal.signedCopies.start, { jobId, tries: 0 }),
      ),
    );
    for (let i = 0; i < jobs.length; i++) await s.pass();
    expect(await s.all("signFiles")).toHaveLength(3);
    expect(runs).toEqual({ now: 0, most: 1, all: 3 });
  });

  test("one that takes longer than its next try is planned for is made once, and nothing waits after it", async () => {
    const s = await signed();
    fake.finish = async () => {
      vi.setSystemTime(Date.now() + 2 * MINUTE);
      const next = { jobId: s.jobId, tries: 1 };
      await s.t.mutation(internal.signedCopies.start, next);
      expect(await s.job()).toMatchObject({ waits: true });
      return undefined;
    };
    await s.start();
    await s.copy();
    expect(await s.job()).toMatchObject({ tries: 1 });
    expect(await s.job()).not.toHaveProperty("waits");
    // A look or publishing can have the turn now.
    await s.t.run((ctx) => takeTurnNow(ctx));
  });

  test("a start that isn't first starts the one that is, also when nothing was planned for it", async () => {
    const s = await signed();
    await s.set(s.jobId, { waits: true });
    const later = { tries: 4, startedAt: SIGNED - DAY };
    const jobId = await another(s, later);
    await s.t.mutation(internal.signedCopies.start, { jobId, tries: 4 });
    for (let i = 0; i < 2; i++) await s.pass();
    expect(await s.all("signFiles")).toHaveLength(2);
  });
});

describe("the hourly sweep", () => {
  const sweep = async (s: Signed) => {
    await s.t.mutation(internal.signedCopies.sweep, {});
    const planned = await s.t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect(),
    );
    return planned
      .filter(({ state }) => state.kind === "pending")
      .map(({ args }) => args[0]?.jobId);
  };
  /** Jobs whose last try began so many minutes ago. */
  const jobs = async (s: Signed, ...ago: (number | undefined)[]) => {
    const ids: Id<"signCopyJobs">[] = [];
    for (const minutes of ago) {
      ids.push(
        await s.add("signCopyJobs", {
          ...{ recordId: s.recordId, queuedAt: SIGNED - DAY },
          ...(minutes === undefined
            ? { tries: 0 }
            : { tries: 4, startedAt: SIGNED - minutes * MINUTE }),
        }),
      );
    }
    return ids;
  };

  test("runs every hour", () => {
    expect(crons.crons["make missing signed copies"]).toMatchObject({
      name: "signedCopies:sweep",
      schedule: { type: "hourly", minuteUTC: 30 },
    });
  });

  test("starts the untried first, then the longest ago, and leaves the finished and the recent alone", async () => {
    const s = await signed();
    await s.set(s.jobId, { doneAt: SIGNED });
    const [, hour, day, untried] = await jobs(s, 29, 60, 24 * 60, undefined);
    expect(await sweep(s)).toEqual([untried, day, hour]);
  });

  test("starts one whose last try began 30 minutes ago, and not a millisecond less", async () => {
    const s = await signed();
    await s.set(s.jobId, { doneAt: SIGNED });
    const [due] = await jobs(s, 29, 29 - 1 / MINUTE);
    vi.setSystemTime(SIGNED + MINUTE);
    expect(await sweep(s)).toEqual([due]);
  });

  test("starts 25, and those it didn't reach are next", async () => {
    const s = await signed();
    await s.t.run((ctx) => ctx.db.delete(s.jobId));
    const ago = Array.from({ length: 27 }, (_, i) => 200 - i);
    const ids = await jobs(s, ...ago);
    expect(await sweep(s)).toEqual(ids.slice(0, 25));
    await s.t.run((ctx) => ctx.storage.delete(s.key));
    // One at a time, each started by the one before it.
    await vi.waitFor(async () => {
      await s.pass();
      const [last] = await s.t.run((ctx) =>
        Promise.all([ids[24]].map((id) => id && ctx.db.get(id))),
      );
      expect(last).toMatchObject({ tries: 5, problem: "original missing" });
    });
    const again = await sweep(s);
    expect(again.filter((id) => ids.slice(25).includes(id))).toEqual(
      ids.slice(25),
    );
  });

  test.each([
    ["stopped", { tries: MAX_TRIES }],
    ["waiting", { waits: true }],
  ] as const)(
    "reaches one that is due behind 25 %s ones",
    async (_, change) => {
      const s = await signed();
      await s.set(s.jobId, { doneAt: SIGNED });
      const others = await jobs(s, ...Array.from({ length: 25 }, () => 120));
      for (const id of others) await s.set(id, change);
      const [due] = await jobs(s, 60);
      // Of those that wait, the first is started too, in case nobody did.
      const first = "waits" in change ? others.slice(0, 1) : [];
      expect(await sweep(s)).toEqual([due, ...first]);
    },
  );

  test("a broken job doesn't keep the next one from its copy", async () => {
    const s = await signed();
    await s.t.run(async (ctx) => {
      const record = await ctx.db.get(s.recordId);
      if (!record) throw new Error("no record");
      const { _id, _creationTime, ...row } = record;
      const recordId = await ctx.db.insert("signRecords", row);
      await ctx.db.insert("signCopyJobs", {
        ...{ recordId, queuedAt: SIGNED, tries: 4, startedAt: 1 },
      });
      await ctx.db.delete(recordId);
    });
    await s.set(s.jobId, { tries: 4, startedAt: SIGNED - DAY });
    await sweep(s);
    await vi.waitFor(async () => {
      await s.pass();
      await s.copy();
    });
    const [, broken] = await s.all("signCopyJobs");
    expect(broken).toMatchObject({ tries: 5, problem: "rows missing" });
  });
});

describe("a copy that stopped", () => {
  const LAST = { tries: MAX_TRIES - 1, startedAt: SIGNED - DAY };
  const sweep = async (s: Signed) => {
    await s.t.mutation(internal.signedCopies.sweep, {});
    await s.pass();
  };
  /** What the log got about copies. */
  const copyLog = () =>
    logged().filter(([, text]) => /signed copy/i.test(String(text)));
  /** Fails its last try, because the document's file is gone. Gives how the office
   * starts it again. */
  async function stopped() {
    const s = await signed();
    await s.t.run((ctx) => ctx.storage.delete(s.key));
    await s.set(s.jobId, LAST);
    await s.start(LAST.tries);
    const { id, token } = await person(s.t, "hr");
    const again = () =>
      s.t.mutation(api.signedCopyOpens.startAgain, { token, jobId: s.jobId });
    const lines = async () =>
      (await s.all("auditLog")).filter(({ action }) =>
        action.endsWith("StartedAgain"),
      );
    return { ...s, hr: id, again, lines };
  }

  test("had the first try, the quick ones and a day of hourly ones, and gets no more", async () => {
    expect(MAX_TRIES).toBe(1 + RETRY_AFTER.length + 24);
    const s = await stopped();
    expect(await s.job()).toMatchObject({
      ...{ tries: MAX_TRIES, problem: "original missing" },
    });
    for (let i = 0; i < 3; i++) {
      await s.pass(60 * MINUTE);
      await sweep(s);
      await s.start(MAX_TRIES);
    }
    expect(await s.job()).toMatchObject({ tries: MAX_TRIES });
    expect(await s.job()).not.toHaveProperty("waits");
  });

  test("is one without tries left whose last one failed, or began 30 minutes ago", () => {
    const job = { tries: MAX_TRIES, startedAt: SIGNED };
    const cut = SIGNED + TURN_LASTS;
    expect(isCopyStopped(job, cut - 1)).toBe(false);
    expect(isCopyStopped(job, cut)).toBe(true);
    const failed = { ...job, problem: "not made" } as const;
    expect(isCopyStopped(failed, SIGNED)).toBe(true);
    const more = { ...failed, tries: MAX_TRIES - 1 };
    expect(isCopyStopped(more, cut)).toBe(false);
    expect(isCopyStopped({ ...failed, doneAt: SIGNED }, cut)).toBe(false);
  });

  test("the log says once that it stopped, half an hour after its last try began", async () => {
    const s = await stopped();
    const failed = ["error", "No signed copy", s.jobId, "original missing"];
    await s.pass(TURN_LASTS - SECOND);
    expect(copyLog()).toEqual([failed]);
    await s.pass(SECOND);
    const stop = ["error", "Signed copy stopped", s.jobId];
    expect(copyLog()).toEqual([failed, stop]);
    await s.pass(DAY);
    await sweep(s);
    expect(copyLog()).toEqual([failed, stop]);
  });

  test("the last try can still make it, as late as its own turn lasts, and nobody starts another meanwhile", async () => {
    const s = await signed();
    const { token } = await person(s.t, "hr");
    await s.set(s.jobId, LAST);
    fake.finish = async () => {
      vi.setSystemTime(Date.now() + TURN_LASTS - MINUTE);
      const row = await s.job();
      expect(row).toMatchObject({ tries: MAX_TRIES });
      expect(row && isCopyStopped(row, Date.now())).toBe(false);
      const { startAgain } = api.signedCopyOpens;
      const asked = { token, jobId: s.jobId };
      expect(await s.t.mutation(startAgain, asked)).toEqual({ started: false });
      return undefined;
    };
    await s.start(LAST.tries);
    await s.copy();
    await s.pass(DAY);
    const row = await s.job();
    expect(row).toMatchObject({ tries: MAX_TRIES });
    expect(row).toHaveProperty("doneAt");
    expect(row && isCopyStopped(row, Date.now())).toBe(false);
    expect(copyLog()).toEqual([]);
  });

  test("started again while the turn is taken, it waits, and is made later without a second click", async () => {
    const s = await stopped();
    // The document's file is there again.
    const key = await s.store(s.original);
    await s.set(s.versionId, { file: { ...s.file, key } });
    const record = await s.all("signRecords");
    const turn = await s.t.run((ctx) => takeTurnNow(ctx));
    expect(await s.again()).toEqual({ started: true });
    await s.pass();
    expect(await s.job()).toMatchObject({
      ...{ tries: MAX_TRIES - TRIES_AGAIN, waits: true },
    });
    expect(await s.job()).not.toHaveProperty("problem");
    await s.t.mutation(internal.paperTurn.end, { turn });
    await s.pass();
    await s.copy();
    expect(await s.all("signRecords")).toEqual(record);
    // Whoever clicks now changes nothing.
    const done = await s.job();
    expect(await s.again()).toEqual({ started: false });
    expect(await s.job()).toEqual(done);
    expect(await s.lines()).toEqual([
      expect.objectContaining({
        ...{ actorId: s.hr, targetId: s.userId },
        ...{ action: "onboarding.signedCopyStartedAgain" },
        after: { recordId: s.recordId },
      }),
    ]);
  });

  test("two clicks count once, and it gets exactly 3 more tries", async () => {
    const s = await stopped();
    const record = await s.all("signRecords");
    const answers = await Promise.all([s.again(), s.again()]);
    expect(answers.filter(({ started }) => started)).toHaveLength(1);
    expect(await s.lines()).toHaveLength(1);
    await s.pass();
    const first = MAX_TRIES - TRIES_AGAIN + 1;
    for (const tries of [first, first + 1, MAX_TRIES, MAX_TRIES]) {
      expect(await s.job()).toMatchObject({ tries });
      const has = tries === MAX_TRIES;
      const row = await s.job();
      expect(row && isCopyStopped(row, Date.now())).toBe(has);
      if (!has) expect(await s.again()).toEqual({ started: false });
      await s.pass(60 * MINUTE);
      await sweep(s);
    }
    expect(TRIES_AGAIN).toBe(3);
    expect(await s.lines()).toHaveLength(1);
    expect(await s.all("signRecords")).toEqual(record);
  });
});

test("a start of a copy that is there takes it out of the waiting ones", async () => {
  const s = await signed();
  await s.start();
  await s.copy();
  for (const tries of [0, 1]) {
    await s.set(s.jobId, { waits: true });
    await s.start(tries);
    expect(await s.job()).not.toHaveProperty("waits");
  }
  // A look or publishing can have the turn now.
  await s.t.run((ctx) => takeTurnNow(ctx));
});

test("the log says when a late file is dropped, and why", async () => {
  const s = await signed();
  await s.start();
  const { row } = await s.copy();
  const { storageId, sha256, bytes } = row;
  const late = { jobId: s.jobId, storageId, sha256, bytes };
  await s.t.mutation(internal.signedCopies.keep, { ...late, turn: 1 });
  const turn = await s.newTurn();
  await s.t.mutation(internal.signedCopies.keep, { ...late, turn });
  expect(logged()).toEqual([
    ["error", "Signed copy dropped", s.jobId, "turn over"],
    ["error", "Signed copy dropped", s.jobId, "not needed"],
  ]);
});

test("a copy is late an hour after signing, unless it is there", () => {
  const job = { queuedAt: SIGNED, doneAt: undefined };
  expect(isCopyLate(job, SIGNED + 60 * MINUTE - 1)).toBe(false);
  expect(isCopyLate(job, SIGNED + 60 * MINUTE)).toBe(true);
  expect(isCopyLate({ ...job, doneAt: SIGNED + DAY }, SIGNED + 2 * DAY)).toBe(
    false,
  );
});
