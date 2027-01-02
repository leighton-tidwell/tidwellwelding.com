import { beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import crons from "./crons";
import * as fileJobs from "./fileJobs";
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

vi.mock(import("./rateLimits"), async (original) => {
  const real = await original();
  return { ...real, limitFileRead: vi.fn(real.limitFileRead) };
});

setUpSite();

const MINUTE = 60_000;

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
      .filter(
        ({ name: fn, state }) =>
          fn === `fileJobs:${name}` && state.kind === "pending",
      )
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
    const warn = vi.spyOn(console, "warn").mockReturnValue();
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
    // The log has the reason of every try, the row only of the last.
    const line = ["A file wasn't read: badAnswer"];
    expect(warn.mock.calls).toEqual([line, line, line]);
    warn.mockRestore();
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
    expect(crons.crons["ask to read video files"]).toMatchObject({
      name: "fileJobs:askForAll",
      schedule: { type: "hourly", minuteUTC: 55 },
    });
    for (const fn of Object.values(fileJobs)) {
      expect(fn).toHaveProperty("isInternal", true);
    }
  });
});

describe("asking for every video in Resources", () => {
  const askForAll = () => t.mutation(internal.fileJobs.askForAll, {});
  const files = () => t.run((ctx) => ctx.db.query("onboardingFiles").collect());

  test("reads the current version of each, for the person who added it", async () => {
    const other = (await person(t, "developer")).id;
    const [mine, theirs] = [await video(), await video(true)];
    const { resourceId } = theirs.version;
    if (!resourceId) throw new Error("No resource");
    store("newer", mp4());
    await t.run(async (ctx) => {
      // Somebody else saved it last, with another video.
      const { _id, _creationTime, ...old } = theirs.version;
      const currentVersion = await ctx.db.insert("onboardingVersions", {
        ...{ ...old, number: 2, file: { key: "newer" } },
      });
      await ctx.db.patch(old.taskId, { currentVersion });
      await ctx.db.patch(resourceId, { createdBy: other, file: "newer" });
    });

    expect(await askForAll()).toEqual({ ready: 0, waiting: 2, failed: 0 });
    expect(await planned("lineUp")).toHaveLength(2);
    await settle();
    for (const key of [mine.file, mine.captions, mine.cover]) {
      expect(await rowOf(key)).toMatchObject({
        state: "ready",
        askedBy: owner,
      });
    }
    expect(await rowOf("newer")).toMatchObject({
      ...{ state: "ready", askedBy: other },
    });
    expect(await rowOf(theirs.file)).toBeNull();
  });

  test("leaves out what is no video, and a video whose task is retired or gone", async () => {
    const [pdf, retired, gone] = [await video(), await video(), await video()];
    await t.run(async (ctx) => {
      const { resourceId } = pdf.version;
      if (resourceId) await ctx.db.patch(resourceId, { kind: "pdf" });
      await ctx.db.patch(retired.version.taskId, { active: false });
      await ctx.db.delete(gone.version.taskId);
    });
    expect(await askForAll()).toEqual({ ready: 0, waiting: 0, failed: 0 });
    expect(await planned("lineUp")).toEqual([]);
  });

  test("again, while they wait or once they are read, changes nothing", async () => {
    await video();
    await video(true);
    await askForAll();
    await settle();
    const read = await files();
    expect(read).toHaveLength(4);
    expect(await askForAll()).toEqual({ ready: 2, waiting: 0, failed: 0 });
    expect(await planned("lineUp")).toEqual([]);

    const { version } = await video();
    await ask(version);
    const waiting = await files();
    expect(await askForAll()).toEqual({ ready: 2, waiting: 1, failed: 0 });
    expect(await planned("lineUp")).toEqual([]);
    expect(await files()).toEqual(waiting);
  });

  test("again picks up the files that had no place the first time", async () => {
    const [first, second] = [await video(true), await video()];
    vi.mocked(limitFileRead)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(null);
    await askForAll();
    await settle();
    expect(await rowOf(first.file)).toMatchObject({ state: "ready" });
    expect(await rowOf(second.file)).toBeNull();

    await pass(60 * MINUTE);
    expect(await askForAll()).toEqual({ ready: 1, waiting: 1, failed: 0 });
    await settle();
    for (const key of [second.file, second.captions, second.cover]) {
      expect(await rowOf(key)).toMatchObject({ state: "ready" });
    }
    expect(await rowOf(first.file)).toMatchObject({ run: 1, attempt: 1 });
  });

  test("asks for a failed file by the normal rules: again after an hour", async () => {
    const { version, file } = await video(true);
    await setRow(file, {
      ...{ state: "failed", reason: "badAnswer", failedAt: NOW },
      ...{ part: "file", versionId: version._id, run: 1, attempt: 3 },
    });
    expect(await askForAll()).toEqual({ ready: 0, waiting: 0, failed: 1 });
    expect(await planned("lineUp")).toEqual([]);
    vi.setSystemTime(NOW + 60 * MINUTE);
    await askForAll();
    await settle();
    expect(await rowOf(file)).toMatchObject({ state: "ready", run: 2 });
  });

  test("after a last try that never ended is a new run, an hour after its end", async () => {
    const { version, file } = await video(true);
    const endsAt = NOW + 5 * MINUTE;
    await setRow(file, {
      ...{ part: "file", versionId: version._id, run: 1, attempt: 3 },
      endsAt,
    });
    vi.setSystemTime(endsAt);
    await startNext();
    expect(await rowOf(file)).toMatchObject({
      ...{ state: "failed", reason: "noResult", failedAt: endsAt },
    });
    vi.setSystemTime(endsAt + 59 * MINUTE);
    expect(await askForAll()).toEqual({ ready: 0, waiting: 0, failed: 1 });
    expect(await planned("lineUp")).toEqual([]);
    vi.setSystemTime(endsAt + 60 * MINUTE);
    await askForAll();
    await settle();
    expect(await rowOf(file)).toMatchObject({ state: "ready", run: 2 });
  });

  test("picks up a file that was refused on the way, once it may be read", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    const { version, file } = await video(true);
    const setActive = (active: boolean) =>
      t.run((ctx) => ctx.db.patch(version.taskId, { active }));
    await ask(version);
    await startNext();
    await setActive(false);
    await settle();
    expect(warn.mock.calls).toEqual([["A file wasn't read: refused"]]);
    warn.mockRestore();
    expect(await rowOf(file)).not.toHaveProperty("inLineSince");
    await setActive(true);
    await askForAll();
    await settle();
    expect(await rowOf(file)).toMatchObject({ state: "ready", run: 2 });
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

test("saving a video in Resources has all its files read, for whoever saved it", async () => {
  const { token, id: saver } = await person(t, "developer");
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
  const version = await t.run((ctx) =>
    ctx.db.query("onboardingVersions").first(),
  );
  const keys = [version?.file, version?.captions, version?.cover].map(
    (part) => part?.key ?? "",
  );
  for (const key of keys) store(key, mp4());
  expect(await planned("lineUp")).toHaveLength(1);
  await settle();
  for (const key of keys) {
    expect(await rowOf(key)).toMatchObject({ state: "ready", askedBy: saver });
  }
  expect(new Set(asked.map(({ piece }) => piece?.key))).toEqual(new Set(keys));
});
