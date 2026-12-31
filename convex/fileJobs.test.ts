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
  NOW,
  owner,
  rowOf,
  setUpSite,
  soon,
  status,
  store,
  t,
} from "./lib/readFile.setup";
import { person } from "./testing.setup";

vi.mock("./lib/filesAreRead", () => ({ filesAreRead: vi.fn() }));

setUpSite();
beforeEach(() => {
  vi.mocked(filesAreRead).mockReturnValue(true);
});
afterEach(() => {
  vi.mocked(filesAreRead).mockReset();
});

const MINUTE = 60_000;

let videos = 0;
/** A video with captions and a cover, in the made-up bucket and saved. */
async function video() {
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
      captions: { key: keys.captions },
      cover: { key: keys.cover },
      ...{ createdBy: owner, createdAt: NOW },
    });
    return await ctx.db.get(id);
  });
  if (!version) throw new Error("No version");
  return { version, ...keys };
}
type Version = Doc<"onboardingVersions">;

/** A version with only its video. */
const alone = (version: Version): Version => ({
  ...version,
  captions: undefined,
  cover: undefined,
});
const ask = (version: Version, by: Id<"adminUsers"> = owner) =>
  t.run((ctx) => askToReadFiles(ctx, version, by));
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
    await ask(version);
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

  test("plans one start for all files due at the same moment", async () => {
    const { version } = await video();
    await ask(version);
    expect(await planned("startNext")).toHaveLength(1);
  });

  test("with later places: a start for each of their moments", async () => {
    for (let i = 0; i < 28; i++) await ask(alone((await video()).version));
    const before = await planned("startNext");
    await ask((await video()).version);
    const more = (await planned("startNext")).slice(before.length);
    expect(more).toHaveLength(2);
    expect((more[1] ?? 0) - (more[0] ?? 0)).toBeGreaterThan(MINUTE / 2);
  });
});

describe("a read that gives no facts", () => {
  test("is tried again after 1 and 10 minutes, then has failed", async () => {
    answerWith(status(500));
    const { version, file } = await video();
    await ask(alone(version));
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
    const { version, file } = await video();
    // As after a job that broke off: its attempt goes on, and nobody ends it.
    await ask(alone(version));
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

  // Also when a file is in line all the same.
  const { version, file } = await video();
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
