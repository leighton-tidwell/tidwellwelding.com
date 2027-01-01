import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import crons from "./crons";
import * as fileJobs from "./fileJobs";
import { filesAreRead } from "./lib/filesAreRead";
import { mp4 } from "./lib/mp4.setup";
import { askToReadFiles } from "./lib/onboardingFiles";
import {
  answerWith,
  asked,
  NOW,
  owner,
  rowOf,
  setRow,
  setUpSite,
  soon,
  status,
  store,
  t,
} from "./lib/readFile.setup";
import { limitFileRead } from "./rateLimits";
import { person } from "./testing.setup";

vi.mock("./lib/filesAreRead", () => ({ filesAreRead: vi.fn() }));
vi.mock(import("./rateLimits"), async (original) => {
  const real = await original();
  return { ...real, limitFileRead: vi.fn(real.limitFileRead) };
});

setUpSite();
beforeEach(() => {
  vi.mocked(filesAreRead).mockReturnValue(true);
});
afterEach(() => {
  vi.mocked(filesAreRead).mockReset();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let videos = 0;
/** A video in the made-up bucket and saved, with captions and a cover unless `alone`. */
async function video(alone = false) {
  const name = `video-${++videos}`;
  const keys = { file: name, captions: `${name}-vtt`, cover: `${name}-jpg` };
  store(keys.file, mp4());
  store(keys.captions, new Uint8Array(50));
  store(keys.cover, new Uint8Array(60));
  const version = await t.run(async (ctx) => {
    const base = { createdBy: owner, updatedAt: NOW };
    const resourceId = await ctx.db.insert("resources", {
      ...{ kind: "video", name, topic: "Other", roles: [], people: [] },
      ...{ ...keys, ...base },
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ kind: "video", title: name, resourceId, active: true },
      ...base,
    });
    const id = await ctx.db.insert("onboardingVersions", {
      ...{ taskId, number: 1, title: name, bucket: "resources", resourceId },
      file: { key: keys.file },
      ...(!alone && {
        captions: { key: keys.captions },
        cover: { key: keys.cover },
      }),
      ...{ createdBy: owner, createdAt: NOW },
    });
    await ctx.db.patch(taskId, { currentVersion: id });
    return await ctx.db.get(id);
  });
  if (!version) throw new Error("No version");
  return { version, ...keys };
}
type Version = Doc<"onboardingVersions">;

/** Asks as a save or a give does, which only plans `lineUp`. */
const planAll = (versions: Version[], by: Id<"adminUsers"> = owner) =>
  t.run((ctx) => askToReadFiles(ctx, versions, by));
const plan = (version: Version, by?: Id<"adminUsers">) =>
  planAll([version], by);
/** Asks, and what that plans is done. */
const ask = (...versions: Version[]) =>
  t.mutation(internal.fileJobs.lineUp, {
    versionIds: versions.map(({ _id }) => _id),
    askedBy: owner,
  });
const startNext = () => t.mutation(internal.fileJobs.startNext, {});
/** What was planned and hasn't run yet, by function. */
const planned = (name: string) =>
  t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    return jobs
      .filter((job) => job.name === `fileJobs:${name}` && !job.completedTime)
      .map((job) => job.scheduledTime);
  });
/** Lets all that is due now run to its end. */
async function settle() {
  for (let quiet = 0; quiet < 5; ) {
    await new Promise<void>((resolve) => soon(resolve, 5));
    const due = await t.run(async (ctx) => {
      const jobs = await ctx.db.system.query("_scheduled_functions").collect();
      return jobs.some(
        ({ state, scheduledTime }) =>
          state.kind === "inProgress" ||
          (state.kind === "pending" && scheduledTime <= Date.now()),
      );
    });
    quiet = due ? 0 : quiet + 1;
    if (due) await vi.advanceTimersByTimeAsync(1);
  }
}
async function pass(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

describe("a video that is asked for", () => {
  test("is read, with its captions and cover", async () => {
    const { version, ...keys } = await video();
    await plan(version);
    await settle();
    expect(await rowOf(keys.file)).toMatchObject({
      ...{ state: "ready", etag: `etag-${keys.file}`, lengthMs: 120_000 },
    });
    expect(await rowOf(keys.captions)).toMatchObject({
      ...{ state: "ready", size: 50 },
    });
    expect(await rowOf(keys.cover)).toMatchObject({
      ...{ state: "ready", size: 60 },
    });
  });

  test("gets its places in a job of its own, which knows who asked", async () => {
    const other = (await person(t, "developer")).id;
    const { version, file } = await video();
    await plan(version, other);
    expect(await rowOf(file)).toBeNull();
    expect(await planned("startNext")).toEqual([]);
    expect(await planned("lineUp")).toHaveLength(1);
    await settle();
    expect(await rowOf(file)).toMatchObject({ state: "ready", askedBy: other });
  });

  test("and is gone when the job runs: nothing is put in line", async () => {
    const { version } = await video();
    await t.run((ctx) => ctx.db.delete(version._id));
    await ask(version);
    expect(await planned("startNext")).toEqual([]);
  });

  test("plans one start for all files due at the same moment", async () => {
    const { version } = await video();
    await ask(version);
    expect(await planned("startNext")).toHaveLength(1);
  });

  test("with later places: a start for each of their moments", async () => {
    for (let i = 0; i < 28; i++) await ask((await video(true)).version);
    const before = await planned("startNext");
    await ask((await video()).version);
    const more = (await planned("startNext")).slice(before.length);
    expect(more).toHaveLength(2);
    expect((more[1] ?? 0) - (more[0] ?? 0)).toBeGreaterThan(MINUTE / 2);
  });
});

describe("several videos that are asked for together", () => {
  test("get one job for all of them, and one start", async () => {
    const all = [await video(), await video(), await video()];
    await planAll(all.map(({ version }) => version));
    expect(await planned("lineUp")).toHaveLength(1);
    await ask(...all.map(({ version }) => version));
    expect(await planned("startNext")).toHaveLength(1);
    for (const { file, captions, cover } of all) {
      for (const key of [file, captions, cover]) {
        expect(await rowOf(key)).toMatchObject({
          ...{ run: 1, inLineSince: expect.any(Number) },
        });
      }
    }
  });

  test("one is gone when the job runs: the others are put in line", async () => {
    const [gone, alone, kept] = [
      await video(),
      await video(true),
      await video(),
    ];
    await t.run((ctx) => ctx.db.delete(gone.version._id));
    await ask(gone.version, alone.version, kept.version);
    expect(await rowOf(gone.file)).toBeNull();
    expect(await rowOf(kept.cover)).toHaveProperty("inLineSince");
  });

  test("the job goes on after a file that is read, and stops when the limit is full", async () => {
    const [half, next, last] = [await video(), await video(), await video()];
    await t.run(async (ctx) => {
      const read = { state: "ready" as const, etag: "etag", size: 9 };
      await ctx.db.insert("onboardingFiles", { key: half.file, ...read });
      // One person has 150 places. Two are left.
      for (let i = 0; i < 148; i++) await limitFileRead(ctx, owner);
    });
    vi.mocked(limitFileRead).mockClear();
    await ask(half.version, next.version, last.version);
    for (const key of [half.captions, half.cover]) {
      expect(await rowOf(key)).toHaveProperty("inLineSince");
    }
    expect(await rowOf(next.file)).toBeNull();
    expect(limitFileRead).toHaveBeenCalledTimes(3);
    expect(await planned("startNext")).toHaveLength(2);
  });

  test("the job gets each one with a file to put in line once, whichever file it is", async () => {
    const all = [await video(), await video(), await video(), await video()];
    const [inLine, , captionsLeft, coverLeft] = all;
    await ask(...all.map(({ version }) => version));
    const leave = [captionsLeft?.captions, coverLeft?.cover];
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("onboardingFiles").collect()) {
        if (leave.includes(row.key)) await ctx.db.delete(row._id);
      }
    });
    const fresh = await video();
    await planAll([...all, fresh].map(({ version }) => version));
    const jobs = await t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect(),
    );
    const lineUps = jobs.filter(({ name }) => name === "fileJobs:lineUp");
    expect(lineUps.flatMap(({ args }) => args)).toEqual([
      {
        versionIds: [captionsLeft, coverLeft, fresh].map(
          (one) => one?.version._id,
        ),
        askedBy: owner,
      },
    ]);
    expect(await rowOf(inLine?.file ?? "")).toMatchObject({ run: 1 });
  });

  test("asked for again with nothing to put in line, or none at all: nothing is planned", async () => {
    const all = [(await video()).version, (await video(true)).version];
    await planAll([]);
    expect(await planned("lineUp")).toEqual([]);
    await ask(...all);
    await planAll(all);
    expect(await planned("lineUp")).toEqual([]);
    await settle();
    await planAll(all);
    expect(await planned("lineUp")).toEqual([]);
  });
});

describe("a read that gives no facts", () => {
  test("is tried again after 1 and 10 minutes, then has failed", async () => {
    answerWith(status(500));
    const { version, file } = await video(true);
    await ask(version);
    await settle();
    expect(await rowOf(file)).toMatchObject({ state: "waiting", attempt: 1 });
    await pass(MINUTE);
    expect(await rowOf(file)).toMatchObject({ state: "waiting", attempt: 2 });
    await pass(9 * MINUTE);
    expect(await rowOf(file)).toMatchObject({ state: "waiting", attempt: 2 });
    await pass(MINUTE + 1000);
    expect(await rowOf(file)).toMatchObject({
      ...{ state: "failed", attempt: 3, reason: "badAnswer" },
    });
  });

  test("and never ended gives its place away at its end time", async () => {
    const { version, file } = await video(true);
    // As after a job that broke off: its attempt goes on, and nobody ends it.
    await ask(version);
    await t.run(async (ctx) => {
      const row = await ctx.db.query("onboardingFiles").first();
      if (!row) throw new Error("No row");
      const endsAt = NOW + 5 * MINUTE;
      const going = { attempt: 1, endsAt, inLineSince: undefined };
      await ctx.db.patch(row._id, going);
    });
    vi.setSystemTime(NOW + 5 * MINUTE);
    await startNext();
    const row = await rowOf(file);
    expect(row).toMatchObject({ state: "waiting", attempt: 1 });
    expect(row).not.toHaveProperty("endsAt");
    expect(await planned("startNext")).toContain(row?.inLineSince);
  });
});

describe("planning", () => {
  test("reads that start plan one start, for their end time", async () => {
    const { version, file } = await video();
    await ask(version);
    // Three at the same moment, as from three places in the code.
    await Promise.all([startNext(), startNext(), startNext()]);
    expect(await planned("read")).toHaveLength(2);
    const endsAt = (await rowOf(file))?.endsAt;
    const at = (await planned("startNext")).filter((time) => time === endsAt);
    expect(at).toHaveLength(1);
  });

  test("a start with nothing to do plans nothing", async () => {
    await startNext();
    expect(await planned("startNext")).toEqual([]);
    expect(await planned("read")).toEqual([]);
  });

  test("runs every hour, and all of it is internal", () => {
    expect(crons.crons["start waiting file reads"]).toMatchObject({
      name: "fileJobs:startNext",
      schedule: { type: "hourly", minuteUTC: 5 },
    });
    for (const fn of Object.values(fileJobs)) {
      expect(fn).toHaveProperty("isInternal", true);
    }
  });
});

describe("one file read by hand, while reading is switched off", () => {
  beforeEach(() => {
    vi.mocked(filesAreRead).mockReturnValue(false);
  });

  type Part = "file" | "captions" | "cover";
  const tryOne = (
    { version }: { version: Version },
    part: Part = "file",
  ): Promise<string> => {
    const { resourceId } = version;
    if (!resourceId) throw new Error("No resource");
    return t.mutation(internal.fileJobs.tryOne, { resourceId, part });
  };
  /** All that a refusal could change. */
  const saved = () =>
    t.run(async (ctx) => ({
      files: await ctx.db.query("onboardingFiles").collect(),
      tickets: await ctx.db.query("fileReadTickets").collect(),
      jobs: await ctx.db.system.query("_scheduled_functions").collect(),
    }));
  /** Refused with these words, and nothing changed. */
  async function refuses(why: string, tried: () => Promise<string>) {
    const before = await saved();
    expect(await tried()).toBe(`Not started: ${why}`);
    expect(await saved()).toEqual(before);
  }

  test("is ready afterwards, and no other file is started, also not one in line", async () => {
    const [waiting, one] = [await video(true), await video()];
    vi.mocked(filesAreRead).mockReturnValue(true);
    await ask(waiting.version);
    vi.mocked(filesAreRead).mockReturnValue(false);
    const inLine = await rowOf(waiting.file);
    expect(inLine).toHaveProperty("inLineSince");

    // 5 minutes after NOW.
    expect(await tryOne(one)).toMatch(
      /^Started\. It ends by 2027-01-15T08:05:00\.\d+Z\.$/,
    );
    expect(await planned("read")).toHaveLength(1);
    await settle();
    await pass(HOUR);
    expect(await rowOf(one.file)).toMatchObject({
      ...{ state: "ready", lengthMs: 120_000, run: 1, attempt: 1 },
    });
    expect(await rowOf(one.captions)).toBeNull();
    expect(await rowOf(one.cover)).toBeNull();
    expect(await rowOf(waiting.file)).toEqual(inLine);
    expect(new Set(asked.map(({ piece }) => piece?.key))).toEqual(
      new Set([one.file]),
    );
  });

  test("counts for the person who added the video, whoever saved it last", async () => {
    const one = await video();
    const other = (await person(t, "developer")).id;
    await t.run((ctx) => ctx.db.patch(one.version._id, { createdBy: other }));
    expect(await tryOne(one, "cover")).toMatch(/^Started/);
    await settle();
    expect(await rowOf(one.cover)).toMatchObject({
      ...{ state: "ready", size: 60, askedBy: owner },
    });
  });

  test("is refused when reading is switched on", async () => {
    const one = await video();
    vi.mocked(filesAreRead).mockReturnValue(true);
    await refuses("reading is switched on.", () => tryOne(one));
  });

  test("is refused when it isn't a video with a task and that file", async () => {
    const { version } = await video(true);
    await refuses("the video doesn't have that file.", () =>
      tryOne({ version }, "captions"),
    );
    const { resourceId = "" as Id<"resources">, taskId } = version;
    await t.run((ctx) => ctx.db.patch(taskId, { active: false }));
    await refuses("it may not be read.", () => tryOne({ version }));
    await t.run((ctx) => ctx.db.delete(taskId));
    await refuses("the video has no task.", () => tryOne({ version }));
    await t.run((ctx) => ctx.db.patch(resourceId, { kind: "pdf" }));
    await refuses("that is no video.", () => tryOne({ version }));
    await t.run((ctx) => ctx.db.delete(resourceId));
    await refuses("that is no video.", () => tryOne({ version }));
  });

  test("is refused while it is being read, and once it is read", async () => {
    const one = await video();
    await tryOne(one);
    await refuses("the file is being read.", () => tryOne(one));
    await settle();
    await refuses("the file is already read.", () => tryOne(one));
  });

  test("is refused when its person has two reads going on, or no place left", async () => {
    const [first, second, third] = [
      await video(),
      await video(),
      await video(),
    ];
    await tryOne(first);
    await tryOne(second);
    await refuses(
      "too many files are being read. Run this again in a few minutes.",
      () => tryOne(third),
    );
    await settle();
    vi.mocked(limitFileRead).mockResolvedValueOnce(null);
    await refuses("the reading limit is full. Try again later.", () =>
      tryOne(third),
    );
  });

  test("with a later place is put in line, and a run from then on starts it", async () => {
    const one = await video();
    vi.mocked(limitFileRead).mockResolvedValueOnce(MINUTE);
    const from = new Date(NOW + MINUTE).toISOString();
    const notYet = `the next try can start from ${from}. Run this again then.`;
    expect(await tryOne(one)).toBe(`Not started: ${notYet}`);
    await refuses(notYet, () => tryOne(one));
    vi.setSystemTime(NOW + MINUTE);
    expect(await tryOne(one)).toMatch(/^Started/);
  });

  test("after a failed try starts only by hand, once its pause is over", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    answerWith(status(500));
    const one = await video();
    await tryOne(one);
    await settle();
    expect(warn.mock.calls).toEqual([["A file wasn't read: badAnswer"]]);
    warn.mockRestore();
    const row = await rowOf(one.file);
    expect(row).toMatchObject({ state: "waiting", attempt: 1 });
    const from = new Date(row?.inLineSince ?? 0).toISOString();
    await refuses(
      `the next try can start from ${from}. Run this again then.`,
      () => tryOne(one),
    );
    answerWith();
    await pass(HOUR);
    expect(await rowOf(one.file)).toEqual(row);
    expect(await tryOne(one)).toMatch(/^Started/);
    await settle();
    expect(await rowOf(one.file)).toMatchObject({
      ...{ state: "ready", run: 1, attempt: 2 },
    });
  });

  test("after its last failed try is a new run, an hour later", async () => {
    const one = await video();
    const { _id: versionId } = one.version;
    await setRow(one.file, {
      ...{ state: "failed", reason: "badAnswer", failedAt: NOW },
      ...{ part: "file", versionId, run: 1, attempt: 3 },
    });
    await refuses(
      "it failed (badAnswer) and can't be asked for again now.",
      () => tryOne(one),
    );
    vi.setSystemTime(NOW + HOUR);
    expect(await tryOne(one)).toMatch(/^Started/);
    await settle();
    expect(await rowOf(one.file)).toMatchObject({
      ...{ state: "ready", run: 2, attempt: 1 },
    });
  });

  test("after a try that never ended starts again, and ends no other", async () => {
    const [one, other] = [await video(), await video()];
    for (const { file, version } of [one, other]) {
      await setRow(file, {
        ...{ part: "file", versionId: version._id, run: 1, attempt: 1 },
        endsAt: NOW + 5 * MINUTE,
      });
    }
    const left = await rowOf(other.file);
    // The pause counts from the end time, not from the run by hand.
    vi.setSystemTime(NOW + 5.5 * MINUTE);
    const from = new Date(NOW + 6 * MINUTE).toISOString();
    expect(await tryOne(one)).toBe(
      `Not started: the next try can start from ${from}. Run this again then.`,
    );
    vi.setSystemTime(NOW + 6 * MINUTE);
    expect(await tryOne(one)).toMatch(/^Started/);
    await settle();
    expect(await rowOf(one.file)).toMatchObject({
      ...{ state: "ready", run: 1, attempt: 2 },
    });
    expect(await rowOf(other.file)).toEqual(left);
  });

  test("after a last try that never ended is a new run, an hour after its end", async () => {
    const one = await video();
    const endsAt = NOW + 5 * MINUTE;
    await setRow(one.file, {
      ...{ part: "file", versionId: one.version._id, run: 1, attempt: 3 },
      endsAt,
    });
    vi.setSystemTime(endsAt + 30 * MINUTE);
    await tryOne(one);
    expect(await rowOf(one.file)).toMatchObject({
      ...{ state: "failed", reason: "noResult", failedAt: endsAt },
    });
    vi.setSystemTime(endsAt + HOUR);
    expect(await tryOne(one)).toMatch(/^Started/);
    expect(await rowOf(one.file)).toMatchObject({ run: 2, attempt: 1 });
  });

  test("and refused on the way is logged, and a new run once it may be read", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    const one = await video();
    const setActive = (active: boolean) =>
      t.run((ctx) => ctx.db.patch(one.version.taskId, { active }));
    await tryOne(one);
    await setActive(false);
    await settle();
    expect(warn.mock.calls).toEqual([["A file wasn't read: refused"]]);
    warn.mockRestore();
    expect(await rowOf(one.file)).not.toHaveProperty("inLineSince");
    await setActive(true);
    expect(await tryOne(one)).toMatch(/^Started/);
    await settle();
    expect(await rowOf(one.file)).toMatchObject({ state: "ready", run: 2 });
  });

  test("and in line for somebody else uses that person's places", async () => {
    const other = (await person(t, "developer")).id;
    const one = await video();
    await setRow(one.file, {
      ...{ part: "file", versionId: one.version._id, run: 1 },
      ...{ askedBy: other, inLineSince: NOW },
    });
    await tryOne(await video());
    await tryOne(await video());
    expect(await tryOne(one)).toMatch(/^Started/);
    expect(await rowOf(one.file)).toMatchObject({ attempt: 1, askedBy: other });
  });
});

describe("the list of tasks says about a video", () => {
  let token: string;
  beforeEach(async () => {
    token = (await person(t, "developer")).token;
  });
  const says = async () =>
    (await t.query(api.onboarding.tasks, { token })).map(({ video }) => video);
  const nothing = { state: "notChecked", lengthMs: null };
  const checking = { state: "checking", lengthMs: null };

  test("that it is checked from its place in line until it is ready, and then its length", async () => {
    const { version } = await video();
    expect(await says()).toStrictEqual([nothing]);
    await ask(version);
    expect(await says()).toStrictEqual([checking]);
    await startNext();
    expect(await says()).toStrictEqual([checking]);
    await settle();
    expect(await says()).toStrictEqual([{ state: "ready", lengthMs: 120_000 }]);
  });

  test("that it is checked between two tries, and failed after the last", async () => {
    answerWith(status(500));
    await ask((await video(true)).version);
    await settle();
    expect(await says()).toStrictEqual([checking]);
    await pass(MINUTE);
    expect(await says()).toStrictEqual([checking]);
    await pass(10 * MINUTE + 1000);
    expect(await says()).toStrictEqual([{ state: "failed", lengthMs: null }]);
  });

  test("that it isn't checked once its files left the line", async () => {
    const { version, file } = await video();
    await ask(version);
    await t.run((ctx) => ctx.db.patch(version.taskId, { active: false }));
    await startNext();
    expect(await rowOf(file)).toMatchObject({ state: "waiting", run: 1 });
    expect(await says()).toStrictEqual([nothing]);
  });

  test("that it isn't checked while reading is off, also with a file in line", async () => {
    await ask((await video()).version);
    expect(await says()).toStrictEqual([checking]);
    vi.mocked(filesAreRead).mockReturnValue(false);
    expect(await says()).toStrictEqual([nothing]);
  });

  test("that it is ready or failed also while reading is off", async () => {
    await ask((await video()).version);
    await settle();
    answerWith(status(500));
    await ask((await video(true)).version);
    await settle();
    await pass(MINUTE);
    await pass(10 * MINUTE + 1000);
    vi.mocked(filesAreRead).mockReturnValue(false);
    expect(await says()).toStrictEqual([
      { state: "ready", lengthMs: 120_000 },
      { state: "failed", lengthMs: null },
    ]);
  });

  describe.each(["captions", "cover"] as const)("with its %s", (part) => {
    test.each([
      ["in line", { inLineSince: NOW }, "checking"],
      ["being read", { attempt: 1, endsAt: NOW + MINUTE }, "checking"],
      ["out of line", {}, "notChecked"],
      ["failed", { state: "failed", reason: "empty" }, "failed"],
    ] as const)(
      "the state that goes with it, when that is %s",
      async (_, row, state) => {
        const { version, [part]: key } = await video();
        await ask(version);
        await settle();
        await t.run(async (ctx) => {
          const old = await ctx.db
            .query("onboardingFiles")
            .withIndex("by_key", (q) => q.eq("key", key))
            .unique();
          if (!old) throw new Error("No row");
          await ctx.db.replace(old._id, { key, state: "waiting", ...row });
        });
        expect(await says()).toStrictEqual([{ state, lengthMs: 120_000 }]);
      },
    );
  });

  test("the state of its newest version", async () => {
    const { version } = await video();
    await ask(version);
    await settle();
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...same } = version;
      const currentVersion = await ctx.db.insert("onboardingVersions", {
        ...{ ...same, number: 2, file: { key: "another" } },
      });
      await ctx.db.patch(version.taskId, { currentVersion });
    });
    expect(await says()).toStrictEqual([nothing]);
  });
});

test("as it is now, no file is read: nothing in line, no ticket, nothing planned", async () => {
  const real =
    await vi.importActual<typeof import("./lib/filesAreRead")>(
      "./lib/filesAreRead",
    );
  vi.mocked(filesAreRead).mockImplementation(real.filesAreRead);
  const { token } = await person(t, "developer");
  const upload = async (what: "video" | "captions" | "cover") => {
    const id = await t.mutation(api.resources.startUpload, {
      ...{ token, what, size: 9 },
    });
    await t.mutation(api.resources.finishUpload, { token, id });
    return id;
  };
  await t.mutation(api.resources.create, {
    ...{ token, kind: "video", name: "Clip", description: "", credit: "" },
    ...{ topic: "Other", roles: [], people: [], seconds: 57 },
    file: await upload("video"),
    captions: await upload("captions"),
    cover: await upload("cover"),
  });
  const all = await t.run(async (ctx) => ({
    versions: (await ctx.db.query("onboardingVersions").collect()).length,
    files: await ctx.db.query("onboardingFiles").collect(),
    tickets: await ctx.db.query("fileReadTickets").collect(),
  }));
  expect(all).toEqual({ versions: 1, files: [], tickets: [] });
  expect(await planned("lineUp")).toEqual([]);

  // Also when the job runs or a file is in line all the same.
  const { version, file } = await video();
  await ask(version);
  expect(await rowOf(file)).toBeNull();
  const waiting = {
    ...({ key: file, state: "waiting", part: "file" } as const),
    ...{ askedBy: owner, run: 1, versionId: version._id, inLineSince: NOW },
  };
  await t.run((ctx) => ctx.db.insert("onboardingFiles", waiting));
  await startNext();
  expect(await rowOf(file)).toMatchObject(waiting);
  expect(await planned("startNext")).toEqual([]);
  expect(await planned("read")).toEqual([]);
});
