import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { person, setup, type T } from "../testing.setup";
import { type Attempt, endRead, putInLine, startReads } from "./fileAttempts";
import { rowOf } from "./onboardingFiles";

const NOW = 1_800_000_000_000;
const ATTEMPT_MS = 5 * 60_000;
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
    return { version, versionId, resourceId };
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
/** Starts what can start, and gives the names of those videos. */
async function started() {
  const attempts = await start();
  return await t.run(async (ctx) => {
    const versions = attempts.map(({ versionId }) => ctx.db.get(versionId));
    return (await Promise.all(versions)).map((version) => version?.title);
  });
}
const end = (attempt: Attempt, result: Parameters<typeof endRead>[2]) =>
  t.run((ctx) => endRead(ctx, attempt, result));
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

  test("again after it failed is a new run, for who asks now", async () => {
    const made = await asked("a");
    await start();
    await end(first(made), { reason: "missing" });
    await ask(other, made);
    const saved = await row("a");
    expect(saved).toMatchObject({ state: "waiting", run: 2, askedBy: other });
    expect(saved).not.toHaveProperty("reason");
    expect(await start()).toEqual([first(made, { run: 2 })]);
  });

  test("again after an attempt that nothing ended is a new run", async () => {
    const made = await asked("a");
    await start();
    vi.setSystemTime(((await row("a"))?.endsAt ?? 0) - 1);
    await ask(owner, made);
    expect(await start()).toEqual([]);
    vi.setSystemTime(Date.now() + 1);
    await ask(owner, made);
    expect(await row("a")).not.toHaveProperty("endsAt");
    expect(await start()).toEqual([first(made, { run: 2 })]);
  });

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
    expect(await start()).toEqual([first(made)]);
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
    expect(await start()).toEqual([first(made, { attempt: 2 })]);
  });

  test("goes in order of asking, not of the rows", async () => {
    const early = await asked("early");
    await start();
    await end(first(early), { reason: "timeout" });
    await asked("a");
    await asked("b", other);
    vi.setSystemTime(Date.now() + 1);
    await ask(owner, early);
    expect(await started()).toEqual(["a", "b", "early"]);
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

  test.each(["replaced", "deleted"])(
    "a file that was %s leaves the line and takes no place",
    async (how) => {
      const made = await asked("a");
      for (const name of ["b", "c"]) await asked(name);
      await t.run((ctx) =>
        how === "deleted"
          ? ctx.db.delete(made.resourceId)
          : ctx.db.patch(made.resourceId, { file: "newer" }),
      );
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
    expect(await end(first(made), FACTS)).toBe(true);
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
    expect(await end(first(made), { reason: "tooLong" })).toBe(true);
    const saved = await row("a");
    expect(saved).toMatchObject({ state: "failed", reason: "tooLong" });
    expect(saved).not.toHaveProperty("endsAt");
  });

  test("without a result, the file can be asked for again", async () => {
    const made = await asked("a");
    await start();
    expect(await end(first(made), null)).toBe(true);
    expect(await row("a")).toMatchObject({ state: "waiting" });
    expect(await start()).toEqual([]);
    await ask(owner, made);
    expect(await start()).toEqual([first(made, { run: 2 })]);
  });

  test.each<[string, Partial<Attempt>, Partial<Doc<"onboardingFiles">>]>([
    ["another run", { run: 2 }, {}],
    ["another attempt", { attempt: 2 }, {}],
    ["another part", { part: "cover" }, {}],
    ["a file that is read", {}, { state: "ready" }],
    ["a file that failed", {}, { state: "failed" }],
    ["an attempt whose time is over", {}, { endsAt: NOW }],
  ])("changes nothing for %s", async (_, attempt, change) => {
    const made = await asked("a");
    await start();
    await setRow("a", change);
    const before = await row("a");
    expect(await end(first(made, attempt), FACTS)).toBe(false);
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
