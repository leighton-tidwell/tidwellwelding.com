import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { person, setup, type T } from "../testing.setup";
import {
  type Attempt,
  endLate,
  endRead,
  putInLine,
  rowOf,
  startReads,
} from "./fileAttempts";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ATTEMPT_MS = 5 * MINUTE;
const FACTS = { etag: "e1", size: 100, lengthMs: 120_000 };

type Part = Attempt["part"];

let t: T;
let owner: Id<"adminUsers">;
let other: Id<"adminUsers">;

beforeEach(async () => {
  // The test database counts on by itself after two writes at one moment.
  vi.useFakeTimers({ now: NOW - 10_000, toFake: ["Date"] });
  t = setup();
  owner = (await person(t, "owner")).id;
  other = (await person(t, "developer")).id;
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

/** A video in Resources with its version. Its video's key is its name. */
const video = (name: string) =>
  t.run(async (ctx) => {
    const base = { createdBy: owner, updatedAt: NOW };
    const keys = { file: name, captions: `${name}-vtt`, cover: `${name}-jpg` };
    const resourceId = await ctx.db.insert("resources", {
      ...{ kind: "video", name, topic: "Other", roles: [], people: [] },
      ...keys,
      ...base,
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ kind: "video", title: name, resourceId, active: true },
      ...base,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...{ taskId, number: 1, title: name, bucket: "resources", resourceId },
      file: { key: keys.file },
      captions: { key: keys.captions },
      cover: { key: keys.cover },
      createdBy: owner,
      createdAt: NOW,
    });
    const version = await ctx.db.get(versionId);
    if (!version) throw new Error("No version");
    return { version, versionId, resourceId, taskId };
  });
type Video = Awaited<ReturnType<typeof video>>;

const ask = (askedBy: Id<"adminUsers">, of: Video, part: Part = "file") =>
  t.run((ctx) => putInLine(ctx, askedBy, of.version, part));
/** A new video somebody asks to read, a millisecond after the last. */
async function asked(name: string, by = owner) {
  vi.setSystemTime(Date.now() + 1);
  const made = await video(name);
  await ask(by, made);
  return made;
}
const start = () => t.run((ctx) => startReads(ctx));
/** A moment later, so that the test database's own clock is behind again. */
function later() {
  const now = Date.now() + 100;
  vi.setSystemTime(now);
  return now;
}
/** The attempts it starts, without their end times. */
const attempts = async () =>
  (await start()).map(({ endsAt: _, ...attempt }) => attempt);
/** Starts what can start, and gives the names of those videos. */
async function started() {
  const all = await start();
  return await t.run(async (ctx) => {
    const versions = all.map(({ versionId }) => ctx.db.get(versionId));
    return (await Promise.all(versions)).map((version) => version?.title);
  });
}
const end = (attempt: Attempt, result: Parameters<typeof endRead>[2]) =>
  t.run((ctx) => endRead(ctx, attempt, result));
const late = () => t.run((ctx) => endLate(ctx));
const row = (key: string) => t.run((ctx) => rowOf(ctx, key));
const setRow = (key: string, change: Partial<Doc<"onboardingFiles">>) =>
  t.run(async (ctx) => {
    const found = await rowOf(ctx, key);
    if (found) await ctx.db.patch(found._id, change);
  });
const first = ({ versionId }: Video, more: Partial<Attempt> = {}): Attempt => ({
  ...{ versionId, part: "file", run: 1, attempt: 1 },
  ...more,
});

/** From now on the video's file may not be read. */
async function gone(
  made: Video,
  how: "retired" | "deleted" | "replaced" | "withdrawn",
): Promise<Video> {
  return await t.run(async (ctx) => {
    if (how === "retired") await ctx.db.patch(made.taskId, { active: false });
    if (how === "deleted") await ctx.db.delete(made.resourceId);
    if (how === "replaced") {
      await ctx.db.patch(made.resourceId, { file: "newer" });
    }
    if (how === "withdrawn") {
      const { key } = made.version.file;
      const file = { key, sha256: "0a", bytes: 100 };
      await ctx.db.patch(made.versionId, { file });
      await ctx.db.insert("signWithdrawals", {
        ...{ sha256: "0a", ownerId: owner, at: NOW },
      });
    }
    const version = await ctx.db.get(made.versionId);
    return { ...made, version: version ?? made.version };
  });
}

describe("asking for a read", () => {
  test("puts the file in line, without a place", async () => {
    const { versionId } = await asked("a");
    const saved = await row("a");
    expect(saved).toMatchObject({
      ...{ state: "waiting", askedBy: owner, versionId, part: "file" },
      ...{ run: 1, inLineSince: NOW + 1 },
    });
    expect(saved).not.toHaveProperty("endsAt");
    expect(saved).not.toHaveProperty("attempt");
  });

  test("again changes nothing while it is in line, read or being read", async () => {
    const made = await asked("a");
    const expectSame = async () => {
      const before = await row("a");
      vi.setSystemTime(Date.now() + 1);
      await ask(other, made);
      expect(await row("a")).toEqual(before);
    };
    await expectSame();
    await start();
    await expectSame();
    await end(first(made), FACTS);
    await expectSame();
  });

  test.each(["missing", "notSetUp"] as const)(
    "an hour after it failed is a new run, for who asks now: %s",
    async (reason) => {
      const made = await asked("a");
      await start();
      await setRow("a", { attempt: 3 });
      const failedAt = later();
      await end(first(made, { attempt: 3 }), { reason });
      // As after an earlier version with the same file.
      await setRow("a", { versionId: (await video("b")).versionId });
      const failed = await row("a");
      expect(failed).toMatchObject({ state: "failed", reason, failedAt });

      vi.setSystemTime(failedAt + HOUR - 1);
      expect(await ask(other, made)).toBeNull();
      expect(await row("a")).toEqual(failed);
      vi.setSystemTime(failedAt + HOUR);
      expect(await ask(other, made)).toBe(failedAt + HOUR);
      const saved = await row("a");
      expect(saved).toMatchObject({ state: "waiting", run: 2, askedBy: other });
      expect(saved).not.toHaveProperty("reason");
      expect(saved).not.toHaveProperty("failedAt");
      expect(await attempts()).toEqual([first(made, { run: 2 })]);
    },
  );

  test("three runs at most", async () => {
    const made = await asked("a");
    const failed = { state: "failed", reason: "timeout" } as const;
    const out = { inLineSince: undefined, failedAt: NOW - HOUR };
    await setRow("a", { ...failed, ...out, run: 3 });
    expect(await ask(owner, made)).toBeNull();
    await setRow("a", { run: 2 });
    expect(await ask(owner, made)).not.toBeNull();
  });

  test("a run that left the line before its first try doesn't count", async () => {
    const made = await asked("a");
    const active = (is: boolean) =>
      t.run((ctx) => ctx.db.patch(made.taskId, { active: is }));
    for (let i = 0; i < 4; i++) {
      later();
      await active(false);
      expect(await start()).toEqual([]);
      await active(true);
      expect(await ask(owner, made)).not.toBeNull();
    }
    expect(await attempts()).toEqual([first(made)]);
  });

  test("never again for a fault in the file itself", async () => {
    const made = await asked("a");
    await start();
    await end(first(made), { reason: "tooLong" });
    vi.setSystemTime(NOW + 100 * HOUR);
    expect(await ask(owner, made)).toBeNull();
    expect(await row("a")).toMatchObject({ state: "failed", run: 1 });
  });

  test("not while an attempt nobody ended is still to be ended", async () => {
    const made = await asked("a");
    await start();
    vi.setSystemTime(NOW + HOUR);
    const before = await row("a");
    expect(await ask(owner, made)).toBeNull();
    expect(await row("a")).toEqual(before);
  });

  test.each(["retired", "deleted", "replaced", "withdrawn"] as const)(
    "does nothing for a file that is %s",
    async (how) => {
      const made = await video("a");
      expect(await ask(owner, await gone(made, how))).toBeNull();
      expect(await row("a")).toBeNull();
    },
  );

  test("does nothing for a part the version doesn't have", async () => {
    const made = await video("a");
    const version = { ...made.version, cover: undefined };
    await ask(owner, { ...made, version }, "cover");
    const saved = await t.run((ctx) =>
      ctx.db.query("onboardingFiles").collect(),
    );
    expect(saved).toEqual([]);
  });
});

describe("starting reads", () => {
  test("gives each an attempt of five minutes", async () => {
    const made = await asked("a");
    vi.setSystemTime(NOW + 1000);
    expect(await attempts()).toEqual([first(made)]);
    const saved = await row("a");
    expect(saved).toMatchObject({
      attempt: 1,
      endsAt: NOW + 1000 + ATTEMPT_MS,
    });
    expect(saved).not.toHaveProperty("inLineSince");
    expect(await start()).toEqual([]);
  });

  test("counts the attempts of a run that is in line again", async () => {
    const made = await asked("a");
    await start();
    await end(first(made), null);
    await setRow("a", { inLineSince: Date.now() });
    expect(await attempts()).toEqual([first(made, { attempt: 2 })]);
  });

  test("goes in order of the places, not of the rows", async () => {
    for (const name of ["early", "a"]) await asked(name);
    await asked("b", other);
    await setRow("early", { inLineSince: NOW + 9 });
    vi.setSystemTime(NOW + 9);
    expect(await started()).toEqual(["a", "b", "early"]);
  });

  test("not before a file is due", async () => {
    await asked("a");
    await setRow("a", { inLineSince: NOW + MINUTE });
    vi.setSystemTime(NOW + MINUTE - 1);
    expect(await started()).toEqual([]);
    vi.setSystemTime(NOW + MINUTE);
    expect(await started()).toEqual(["a"]);
  });

  test("two for a person, and those behind them don't wait", async () => {
    for (const name of ["a", "b", "c", "d"]) await asked(name);
    await asked("e", other);
    expect(await started()).toEqual(["a", "b", "e"]);
    expect(await started()).toEqual([]);
    expect(await row("c")).toHaveProperty("inLineSince");
  });

  test("four in all", async () => {
    const third = (await person(t, "manager")).id;
    for (const [i, by] of [owner, owner, other, other].entries()) {
      await asked(`v${i}`, by);
    }
    await asked("last", third);
    expect(await started()).toHaveLength(4);
    expect(await started()).toEqual([]);
  });

  test("many at the same moment stay within it", async () => {
    for (const name of ["a", "b", "c", "d"]) await asked(name);
    const all = await Promise.all([start(), start(), start()]);
    expect(all.flat()).toHaveLength(2);
  });

  test("a read that ends makes room for the next in line", async () => {
    const made = await asked("a");
    for (const name of ["b", "c", "d"]) await asked(name);
    await start();
    await end(first(made), FACTS);
    expect(await started()).toEqual(["c"]);
  });

  test("so does one whose end time passes, and not before", async () => {
    for (const name of ["a", "b", "c"]) await asked(name);
    await start();
    const endsAt = (await row("a"))?.endsAt ?? 0;
    vi.setSystemTime(endsAt - 1);
    expect(await started()).toEqual([]);
    vi.setSystemTime(endsAt);
    expect(await started()).toEqual(["c"]);
  });

  test.each(["retired", "deleted", "replaced", "withdrawn"] as const)(
    "a file that is %s leaves the line and takes no place",
    async (how) => {
      const made = await asked("a");
      for (const name of ["b", "c"]) await asked(name);
      await gone(made, how);
      expect(await started()).toEqual(["b", "c"]);
      expect(await row("a")).not.toHaveProperty("inLineSince");
    },
  );
});

describe("ending a read", () => {
  test("saves what was found", async () => {
    const made = await asked("a");
    await start();
    vi.setSystemTime(NOW + 1000);
    expect(await end(first(made), FACTS)).toEqual([NOW + 1000]);
    const saved = await row("a");
    expect(saved).toMatchObject({
      state: "ready",
      ...FACTS,
      readAt: NOW + 1000,
    });
    expect(saved).not.toHaveProperty("endsAt");
  });

  test("saves why it failed", async () => {
    const made = await asked("a");
    await start();
    const now = later();
    expect(await end(first(made), { reason: "tooLong" })).toEqual([now]);
    const saved = await row("a");
    expect(saved).toMatchObject({ state: "failed", reason: "tooLong" });
    expect(saved).not.toHaveProperty("endsAt");
  });

  test.each([
    "missing",
    "timeout",
    "badAnswer",
    "changedWhileReading",
  ] as const)(
    "one that isn't the file's fault is tried again after 1 and 10 minutes: %s",
    async (reason) => {
      const made = await asked("a");
      for (const [i, pause] of [MINUTE, 10 * MINUTE].entries()) {
        const attempt = first(made, { attempt: i + 1 });
        expect(await attempts()).toEqual([attempt]);
        const now = later();
        const times = await end(attempt, { reason });
        expect(times).toEqual([now, now + pause]);
        const saved = await row("a");
        expect(saved).toMatchObject({ state: "waiting", run: 1 });
        expect(saved).not.toHaveProperty("reason");
        vi.setSystemTime(now + pause - 1);
        expect(await start()).toEqual([]);
        vi.setSystemTime(now + pause);
      }
      const last = first(made, { attempt: 3 });
      expect(await attempts()).toEqual([last]);
      const failedAt = later();
      expect(await end(last, { reason })).toEqual([failedAt]);
      expect(await row("a")).toMatchObject({
        ...{ state: "failed", reason, failedAt },
      });
    },
  );

  test("an attempt that nothing ended is tried again too, and says so", async () => {
    await asked("a");
    await start();
    const endsAt = (await row("a"))?.endsAt ?? 0;
    vi.setSystemTime(endsAt - 1);
    expect(await late()).toEqual([]);
    vi.setSystemTime(endsAt);
    expect(await late()).toEqual([endsAt + MINUTE]);
    expect(await row("a")).toMatchObject({ inLineSince: endsAt + MINUTE });
    expect(await late()).toEqual([]);

    await setRow("a", { inLineSince: undefined, attempt: 3, endsAt });
    const failedAt = later();
    expect(await late()).toEqual([]);
    expect(await row("a")).toMatchObject({
      ...{ state: "failed", reason: "noResult", failedAt },
    });
  });

  test("without a result, the file can be asked for again", async () => {
    const made = await asked("a");
    await start();
    const now = later();
    expect(await end(first(made), null)).toEqual([now]);
    expect(await row("a")).toMatchObject({ state: "waiting" });
    expect(await start()).toEqual([]);
    await ask(owner, made);
    expect(await attempts()).toEqual([first(made, { run: 2 })]);
  });

  test.each<[string, Partial<Attempt>, Partial<Doc<"onboardingFiles">>]>([
    ["another run", { run: 2 }, {}],
    ["another attempt", { attempt: 2 }, {}],
    ["another part", { part: "cover" }, {}],
    ["a row for another part", {}, { part: "cover" }],
    ["a row for no version", {}, { versionId: undefined }],
    ["a file that is read", {}, { state: "ready" }],
    ["a file that failed", {}, { state: "failed" }],
    ["an attempt whose time is over", {}, { endsAt: NOW }],
  ])("changes nothing for %s", async (_, attempt, change) => {
    const made = await asked("a");
    await start();
    await setRow("a", change);
    const before = await row("a");
    expect(await end(first(made, attempt), FACTS)).toEqual([]);
    expect(await row("a")).toEqual(before);
  });

  test.each([
    ["facts", FACTS],
    ["a reason", { reason: "timeout" as const }],
    ["nothing", null],
  ])("deletes its tickets, and no others: %s", async (_, result) => {
    const made = await asked("a");
    const next = await asked("b");
    await start();
    await t.run(async (ctx) => {
      for (const [hash, { versionId }, part] of [
        ["1", made, "file"],
        ["2", made, "file"],
        ["3", made, "captions"],
        ["4", next, "file"],
      ] as const) {
        await ctx.db.insert("fileReadTickets", {
          ...{ hash, versionId, part, first: 0, last: 0 },
          ...{ run: 1, attempt: 1, endsAt: NOW + 60_000, askedBy: owner },
        });
      }
    });
    await end(first(made), result);
    const left = await t.run((ctx) =>
      ctx.db.query("fileReadTickets").collect(),
    );
    expect(left.map(({ hash }) => hash)).toEqual(["3", "4"]);
  });
});

describe("how many can be asked for", () => {
  type Place = Awaited<ReturnType<typeof putInLine>>;
  /** One person asks for this many new files, all in one mutation. */
  async function fill(by: Id<"adminUsers">, count: number, name: string) {
    const made: Video[] = [];
    for (let i = 0; i < count; i++) made.push(await video(`${name}${i}`));
    const now = later();
    const places = await t.run(async (ctx) => {
      const all: Place[] = [];
      for (const { version } of made) {
        all.push(await putInLine(ctx, by, version, "file"));
      }
      return all;
    });
    // How long after asking, in minutes, to the nearest half.
    return places.map((at) =>
      typeof at === "number" ? Math.round((at - now) / 30_000) / 2 : at,
    );
  }
  const now = (places: Place[]) => places.filter((wait) => wait === 0).length;

  test("30 now for one person, 120 more a minute apart, then none", async () => {
    const places = await fill(owner, 151, "a");
    expect(now(places)).toBe(30);
    expect(places.slice(30)).toEqual([
      ...Array.from({ length: 120 }, (_, i) => i + 1),
      "full",
    ]);
    expect(await row("a150")).toBeNull();
    // The one without a place used up nothing in the limit for all, 300 at most.
    const second = await fill(other, 100, "b");
    expect(second.filter(Number.isFinite)).toHaveLength(100);
    const third = (await person(t, "manager")).id;
    const rest = await fill(third, 52, "c");
    expect(rest.indexOf("full")).toBe(50);
    expect(rest[49]).toBe(120);
  });

  test("60 now in all, more half a minute apart", async () => {
    for (const by of [owner, other]) await fill(by, 30, by);
    const third = (await person(t, "manager")).id;
    expect(await fill(third, 6, "c")).toEqual([0.5, 1, 1.5, 2, 2.5, 3]);
  });

  test("a file the limit for all refuses uses up nothing of the person's", async () => {
    const third = (await person(t, "manager")).id;
    await fill(owner, 150, "a");
    await fill(other, 150, "b");
    expect(await fill(third, 40, "c")).toEqual(Array(40).fill("full"));
    vi.setSystemTime(NOW + 3 * HOUR);
    expect(now(await fill(third, 31, "d"))).toBe(30);
  });

  test("a failed file without a place stays failed", async () => {
    const made = await asked("a");
    await start();
    await setRow("a", { attempt: 3 });
    await end(first(made, { attempt: 3 }), { reason: "timeout" });
    const failed = await row("a");
    vi.setSystemTime(NOW + 2 * HOUR);
    await fill(owner, 150, "b");
    expect(await ask(owner, made)).toBe("full");
    expect(await row("a")).toEqual(failed);
  });
});
