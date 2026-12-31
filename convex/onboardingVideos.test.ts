import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Event } from "../src/lib/required-video";
import {
  type Call,
  fakePage,
  TICK_MS,
} from "../src/lib/required-video.testing";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { Role } from "./lib/permissions";
import * as videos from "./onboardingVideos";
import { person, setup, type T } from "./testing.setup";

const NOW = Date.UTC(2027, 2, 15, 15);
const SECOND = 1000;
/** The video in these tests is a minute long, unless one says otherwise. */
const MINUTE = 60 * SECOND;
const NOT_OPEN = "That task is not open for you.";

// Only the test moves the clock.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

/** Moves the clock to this long after the last start or saved report. The test
 * database never gives two writes the same time, so a later call at the same
 * moment can be a millisecond on. Only the first one is exactly on time. */
async function wait(t: T, ms: number) {
  const { watches } = await stored(t);
  vi.setSystemTime(Math.max(...watches.map((w) => w.reportedAt)) + ms);
}

type Assignment = Doc<"onboardingAssignments">;
type FileRow = Omit<Doc<"onboardingFiles">, "_id" | "_creationTime" | "key">;

const ready = (lengthMs: number): FileRow => ({
  state: "ready",
  etag: "0123456789abcdef",
  size: 1,
  lengthMs,
});

/** Saves what the server read of a version's video, over what was there. */
const readVideo = (t: T, id: Id<"onboardingVersions">, row: FileRow) =>
  t.run(async (ctx) => {
    const version = await ctx.db.get(id);
    const key = version?.file.key ?? "";
    const old = await ctx.db
      .query("onboardingFiles")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (old) await ctx.db.delete(old._id);
    await ctx.db.insert("onboardingFiles", { key, ...row });
  });

/** An open video task, made and given by somebody else. Its version claims to be
 * one second long, as a browser could have said. */
async function assign(
  t: T,
  userId: Id<"adminUsers">,
  {
    lengthMs = MINUTE,
    ...extra
  }: Partial<Assignment> & {
    lengthMs?: number | null;
  } = {},
) {
  const kind = extra.kind ?? "video";
  const made = await t.run(async (ctx) => {
    const giver = await ctx.db.insert("adminUsers", {
      email: "giver@example.com",
      role: "hr",
      status: "invited",
      createdAt: NOW,
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      kind,
      title: "Example video",
      active: true,
      createdBy: giver,
      updatedAt: NOW,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      taskId,
      number: 1,
      title: "Example video",
      bucket: kind === "video" ? "resources" : "signing",
      file: { key: `example-${taskId}`, sha256: "0".repeat(64), bytes: 1 },
      seconds: 1,
      createdBy: giver,
      createdAt: NOW,
    });
    const id = await ctx.db.insert("onboardingAssignments", {
      userId,
      taskId,
      versionId,
      kind,
      order: 0,
      assignedBy: giver,
      assignedAt: NOW,
      startedAt: kind === "video" ? NOW : undefined,
      state: "open",
      ...extra,
    });
    return { id, taskId, versionId };
  });
  if (lengthMs !== null && kind === "video") {
    await readVideo(t, made.versionId, ready(lengthMs));
  }
  return made;
}

/** Everything these functions could change. */
const stored = (t: T) =>
  t.run(async (ctx) => ({
    assignments: await ctx.db.query("onboardingAssignments").collect(),
    watches: await ctx.db.query("onboardingWatches").collect(),
    files: await ctx.db.query("onboardingFiles").collect(),
    audit: await ctx.db
      .query("auditLog")
      .withIndex("by_action", (q) => q.eq("action", "onboarding.finished"))
      .collect(),
  }));

/** A started player, which numbers its own reports. */
async function player(
  t: T,
  token: string,
  assignmentId: Id<"onboardingAssignments">,
) {
  const started = await t.mutation(api.onboardingVideos.start, {
    token,
    assignmentId,
  });
  let last = 0;
  const send = (positionMs: number, report = ++last) =>
    t.mutation(api.onboardingVideos.report, {
      token,
      assignmentId,
      play: started.play,
      report,
      positionMs,
    });
  return { ...started, send };
}

/** One person with one open video, playing. */
async function watching(options?: Parameters<typeof assign>[2]) {
  const t = setup();
  const me = await person(t, "employee");
  const task = await assign(t, me.id, options);
  const mine = { token: me.token, assignmentId: task.id };
  const { send, lengthMs } = await player(t, me.token, task.id);
  const furthest = async () =>
    (await t.query(api.onboardingVideos.get, mine)).furthestMs;
  return { t, me, task, mine, send, lengthMs, furthest };
}

describe("watching in real time", () => {
  test("an honest run finishes once, near the end, with one audit row", async () => {
    const { t, me, task, send } = await watching();
    for (let at = 10 * SECOND; at < MINUTE; at += 10 * SECOND) {
      await wait(t, 10 * SECOND);
      expect(await send(at)).toEqual({
        state: "saved",
        finished: false,
        furthestMs: at,
        lengthMs: MINUTE,
      });
    }
    await wait(t, 9 * SECOND - 1);
    expect(await send(MINUTE - SECOND - 1)).toMatchObject({ finished: false });
    expect((await stored(t)).audit).toEqual([]);
    await wait(t, 1);
    expect(await send(MINUTE - SECOND)).toMatchObject({ finished: true });

    const after = await stored(t);
    expect(after.assignments).toMatchObject([
      { _id: task.id, state: "done", finishedAt: after.watches[0]?.reportedAt },
    ]);
    expect(after.audit).toMatchObject([{ actorId: me.id, targetId: me.id }]);

    await wait(t, SECOND);
    await expect(send(MINUTE)).rejects.toThrow(NOT_OPEN);
    expect(await stored(t)).toEqual(after);
  });

  test("five seconds more than has gone by is saved as what has gone by", async () => {
    const { t, send } = await watching();
    await wait(t, 10 * SECOND);
    expect(await send(15 * SECOND)).toEqual({
      state: "saved",
      finished: false,
      furthestMs: 10 * SECOND,
      lengthMs: MINUTE,
    });
    expect((await stored(t)).watches).toMatchObject([
      { positionMs: 10 * SECOND, furthestMs: 10 * SECOND },
    ]);
  });

  test("a millisecond more than that is refused and stores nothing", async () => {
    const { t, send } = await watching();
    const before = await stored(t);
    await wait(t, 10 * SECOND);
    expect(await send(15 * SECOND + 1)).toEqual({
      state: "ahead",
      limitMs: 10 * SECOND,
      furthestMs: 0,
      lengthMs: MINUTE,
    });
    expect(await stored(t)).toEqual(before);
    expect(await send(10 * SECOND)).toMatchObject({ state: "saved" });
  });

  test("always reporting five seconds too far is no faster than real time", async () => {
    const { t, send } = await watching();
    for (let gone = 500; gone < MINUTE - SECOND; gone += 500) {
      await wait(t, 500);
      expect(
        await send(Math.min(gone + 5 * SECOND, MINUTE)),
        `${gone}`,
      ).toMatchObject({ state: "saved", finished: false, furthestMs: gone });
    }
    await wait(t, 500);
    expect(await send(MINUTE)).toMatchObject({ finished: true });
  });

  test("sitting paused at the end earns nothing, however often it reports", async () => {
    const { t, send } = await watching();
    await wait(t, 10 * SECOND);
    await send(10 * SECOND);
    const before = await stored(t);
    for (let gone = SECOND; gone <= 3 * MINUTE; gone += SECOND) {
      await wait(t, gone);
      expect(await send(MINUTE), `${gone}`).toMatchObject({ state: "ahead" });
    }
    expect(await stored(t)).toEqual(before);
  });

  test("a jump to the end is refused and does not finish", async () => {
    const { t, send } = await watching();
    await wait(t, 10 * SECOND);
    await send(10 * SECOND);
    const before = await stored(t);
    await wait(t, 5 * SECOND);
    expect(await send(MINUTE)).toMatchObject({
      state: "ahead",
      limitMs: 15 * SECOND,
    });
    expect(await stored(t)).toEqual(before);
  });

  test("a long silence is worth 30 seconds, not the whole video", async () => {
    const { t, send, furthest } = await watching();
    await wait(t, 60 * MINUTE);
    expect(await send(35 * SECOND)).toMatchObject({
      state: "saved",
      furthestMs: 30 * SECOND,
    });
    // Used up: nothing is left of the hour.
    expect(await send(36 * SECOND)).toMatchObject({ state: "ahead" });
    expect(await furthest()).toBe(30 * SECOND);
  });

  test.each([
    ["an ordinary", [40, 60, 45, 90, 50], SECOND],
    ["a very uneven", [50, 250, 5000, 400, 60, 1500, 150], 10 * SECOND],
    ["a worse", [50, 250, 8000, 400, 60, 1500, 150], 15 * SECOND],
  ])(
    "ten minutes on %s connection do finish, and never before the real end",
    async (_, delays, wait) => {
      const lengthMs = 10 * MINUTE;
      const { t, send } = await watching({ lengthMs });
      const begun = Date.now();
      // The player as docs/admin-rbac-jobs.md describes it. An answer takes as
      // long to come back as its report took to arrive.
      let finished = false;
      let clock = 0;
      for (let n = 0; !finished && clock < 2 * lengthMs; n++) {
        const delay = delays[n % delays.length] ?? 0;
        const roundTrip = async (place: number) => {
          vi.setSystemTime(begun + clock + delay);
          const answer = await send(place);
          clock += 2 * delay;
          if (answer.state === "saved") finished = answer.finished;
          return answer;
        };
        clock +=
          clock < lengthMs ? Math.min(10 * SECOND, lengthMs - clock) : SECOND;
        const answer = await roundTrip(Math.min(clock, lengthMs));
        if (answer.state === "ahead") {
          await roundTrip(Math.min(answer.limitMs + 5 * SECOND, lengthMs));
        }
      }
      expect(finished).toBe(true);
      const took = ((await stored(t)).watches[0]?.reportedAt ?? 0) - begun;
      expect(took).toBeGreaterThanOrEqual(lengthMs - SECOND);
      expect(took).toBeLessThan(lengthMs + wait);
    },
  );

  test("a clock that steps back gives no time twice", async () => {
    const { t, send } = await watching();
    await wait(t, 10 * SECOND);
    await send(10 * SECOND);
    // The test database never goes back, so the last report moves on instead.
    const ahead = Date.now() + 5 * SECOND;
    await t.run(async (ctx) => {
      const watch = await ctx.db.query("onboardingWatches").first();
      if (watch) await ctx.db.patch(watch._id, { reportedAt: ahead });
    });
    expect(await send(15 * SECOND)).toMatchObject({
      state: "saved",
      furthestMs: 10 * SECOND,
    });
    expect((await stored(t)).watches).toMatchObject([{ reportedAt: ahead }]);
  });
});

describe("going back, pausing and resuming", () => {
  test("going back lowers nothing, and watching it again adds nothing", async () => {
    const { t, send, furthest } = await watching();
    await wait(t, 20 * SECOND);
    await send(20 * SECOND);
    expect(await send(5 * SECOND)).toMatchObject({
      state: "saved",
      furthestMs: 20 * SECOND,
    });
    // Ten seconds of the old part are not ten seconds of the new one.
    await wait(t, 10 * SECOND);
    expect(await send(30 * SECOND)).toMatchObject({
      state: "ahead",
      limitMs: 20 * SECOND,
    });
    expect(await send(15 * SECOND)).toMatchObject({ state: "saved" });
    expect(await furthest()).toBe(20 * SECOND);
    // Back at the furthest point, new time counts again.
    await send(20 * SECOND);
    await wait(t, 10 * SECOND);
    expect(await send(30 * SECOND)).toMatchObject({
      state: "saved",
      furthestMs: 30 * SECOND,
    });
  });

  test("a pause earns nothing and loses nothing", async () => {
    const { t, send, furthest } = await watching();
    await wait(t, 10 * SECOND);
    await send(10 * SECOND);
    await wait(t, 20 * SECOND);
    await send(10 * SECOND); // plays on
    expect(await furthest()).toBe(10 * SECOND);
    await wait(t, 5 * SECOND);
    expect(await send(20 * SECOND)).toMatchObject({
      state: "saved",
      furthestMs: 15 * SECOND,
    });
  });

  test("resuming on another device goes on from the server's point and earns nothing", async () => {
    const { t, me, task, send, furthest } = await watching();
    await wait(t, 10 * SECOND);
    await send(10 * SECOND);
    await wait(t, 20 * SECOND);
    const phone = await player(t, me.token, task.id);
    expect(phone).toMatchObject({
      play: 2,
      furthestMs: 10 * SECOND,
      lengthMs: MINUTE,
    });
    expect(await furthest()).toBe(10 * SECOND);
    await wait(t, 5 * SECOND);
    expect(await phone.send(20 * SECOND)).toMatchObject({
      state: "saved",
      furthestMs: 15 * SECOND,
    });
  });

  test("starting again after going back goes on from the furthest point", async () => {
    const { t, me, task, send } = await watching();
    await wait(t, 20 * SECOND);
    await send(20 * SECOND);
    await send(5 * SECOND);
    const again = await player(t, me.token, task.id);
    expect(again.furthestMs).toBe(20 * SECOND);
    await wait(t, 10 * SECOND);
    expect(await again.send(30 * SECOND)).toMatchObject({
      state: "saved",
      furthestMs: 30 * SECOND,
    });
  });

  test("a repeated and a late report change nothing", async () => {
    const { t, send } = await watching();
    await wait(t, 10 * SECOND);
    await send(10 * SECOND, 1);
    await wait(t, 10 * SECOND);
    await send(20 * SECOND, 2);
    const before = await stored(t);
    await wait(t, 5 * SECOND);
    for (const [at, n] of [
      [20, 2],
      [25, 2],
      [10, 1],
    ] as const) {
      expect(await send(at * SECOND, n)).toEqual({
        state: "repeat",
        furthestMs: 20 * SECOND,
        lengthMs: MINUTE,
      });
    }
    expect(await stored(t)).toEqual(before);
    // They did not touch the clock either.
    await wait(t, 10 * SECOND);
    expect(await send(30 * SECOND, 3)).toMatchObject({ state: "saved" });
  });

  test("a new assignment of the same video starts at zero", async () => {
    const { t, me, task, send } = await watching();
    await wait(t, 10 * SECOND);
    await send(10 * SECOND);
    const again = await assign(t, me.id, {
      taskId: task.taskId,
      versionId: task.versionId,
      lengthMs: null,
    });
    expect((await player(t, me.token, again.id)).furthestMs).toBe(0);
  });
});

describe("one place at a time", () => {
  test("the newest start counts, and the other is told", async () => {
    const { t, me, mine, task, send: first } = await watching();
    await wait(t, 10 * SECOND);
    await first(10 * SECOND);
    const second = await player(t, me.token, task.id);
    expect((await t.query(api.onboardingVideos.get, mine)).play).toBe(
      second.play,
    );
    const before = await stored(t);
    await wait(t, 10 * SECOND);
    expect(await first(20 * SECOND)).toEqual({
      state: "elsewhere",
      furthestMs: 10 * SECOND,
      lengthMs: MINUTE,
    });
    expect(await stored(t)).toEqual(before);
    expect(await second.send(20 * SECOND)).toMatchObject({ state: "saved" });
  });

  test("taking turns is no faster than one", async () => {
    const { t, me, task, furthest } = await watching();
    for (let turn = 0; turn < 8; turn++) {
      const tab = await player(t, me.token, task.id);
      await wait(t, 5 * SECOND);
      const limit = tab.furthestMs + 5 * SECOND;
      expect(await tab.send(limit + 5 * SECOND)).toMatchObject({
        state: "saved",
        furthestMs: limit,
      });
    }
    expect(await furthest()).toBe(8 * 5 * SECOND);
  });

  test("starting another video takes over from the first, which keeps its place", async () => {
    const { t, me, mine, send: first } = await watching();
    const other = await assign(t, me.id);
    await wait(t, 10 * SECOND);
    await first(10 * SECOND);
    const second = await player(t, me.token, other.id);
    const before = await stored(t);
    await wait(t, 10 * SECOND);
    // The first never stopped playing.
    expect(await first(20 * SECOND)).toEqual({
      state: "elsewhere",
      furthestMs: 10 * SECOND,
      lengthMs: MINUTE,
    });
    // Nor does guessing the number of a next start help.
    expect((await t.query(api.onboardingVideos.get, mine)).play).toBe(0);
    for (const play of [1, 2, 3]) {
      const answer = await t.mutation(api.onboardingVideos.report, {
        ...mine,
        play,
        report: 9,
        positionMs: 20 * SECOND,
      });
      expect(answer, `${play}`).toMatchObject({ state: "elsewhere" });
    }
    expect(await stored(t)).toEqual(before);
    expect(await second.send(10 * SECOND)).toMatchObject({ state: "saved" });

    // Back to the first: a new start, from where it was.
    const back = await player(t, me.token, mine.assignmentId);
    expect(back.furthestMs).toBe(10 * SECOND);
    await wait(t, 10 * SECOND);
    expect(await second.send(20 * SECOND)).toMatchObject({
      state: "elsewhere",
      furthestMs: 10 * SECOND,
    });
    expect(await first(20 * SECOND)).toMatchObject({ state: "elsewhere" });
    expect(await back.send(20 * SECOND)).toMatchObject({ state: "saved" });
  });

  test("three videos at once earn no more than the time that went by", async () => {
    const { t, me, task } = await watching();
    const ids = [task.id];
    while (ids.length < 3) ids.push((await assign(t, me.id)).id);
    const begun = Date.now();
    const players = await Promise.all(ids.map((id) => player(t, me.token, id)));
    for (let turn = 0; turn < 12; turn++) {
      // Every third turn somebody goes back to another of them.
      const at = (turn / 3) % ids.length;
      const id = ids[at];
      if (id) players[at] = await player(t, me.token, id);
      await wait(t, 4 * SECOND);
      for (const [n, one] of players.entries()) {
        const { watches } = await stored(t);
        const furthest = watches.find((w) => w.assignmentId === ids[n]);
        await one.send((furthest?.furthestMs ?? 0) + 4 * SECOND);
      }
      const { watches } = await stored(t);
      const earned = watches.reduce((sum, w) => sum + w.furthestMs, 0);
      expect(earned).toBeGreaterThan(turn * 4 * SECOND);
      expect(earned).toBeLessThanOrEqual(Date.now() - begun);
    }
    const { watches } = await stored(t);
    expect(watches.every((w) => w.furthestMs > 10 * SECOND)).toBe(true);
  });

  test("two people at the same time don't affect each other", async () => {
    const { t, task, send } = await watching();
    const other = await person(t, "manager");
    const theirs = await assign(t, other.id, {
      taskId: task.taskId,
      versionId: task.versionId,
      lengthMs: null,
    });
    const { send: sendTheirs } = await player(t, other.token, theirs.id);
    vi.setSystemTime(Date.now() + 10 * SECOND);
    const saved = { state: "saved", furthestMs: 9 * SECOND };
    expect(await send(9 * SECOND)).toMatchObject(saved);
    expect(await sendTheirs(9 * SECOND)).toMatchObject(saved);
  });

  test("a start never counts from before a report of any of their videos", async () => {
    const { t, me, task } = await watching();
    const other = await assign(t, me.id);
    // As if the clock has stepped back since the report.
    const ahead = Date.now() + 5 * SECOND;
    await t.run(async (ctx) => {
      const watch = await ctx.db.query("onboardingWatches").first();
      if (watch) await ctx.db.patch(watch._id, { reportedAt: ahead });
    });
    await player(t, me.token, other.id);
    await player(t, me.token, task.id);
    expect((await stored(t)).watches).toMatchObject([
      { reportedAt: ahead },
      { reportedAt: ahead },
    ]);
  });

  test("a play that was never handed out counts for nothing", async () => {
    const { t, mine } = await watching();
    const before = await stored(t);
    await wait(t, 10 * SECOND);
    const answer = await t.mutation(api.onboardingVideos.report, {
      ...mine,
      play: 2,
      report: 1,
      positionMs: 10 * SECOND,
    });
    expect(answer).toMatchObject({ state: "elsewhere", furthestMs: 0 });
    expect(await stored(t)).toEqual(before);
  });

  test("a report before any start counts for nothing", async () => {
    const t = setup();
    const me = await person(t, "employee");
    const { id } = await assign(t, me.id);
    const answer = await t.mutation(api.onboardingVideos.report, {
      token: me.token,
      assignmentId: id,
      play: 1,
      report: 1,
      positionMs: 0,
    });
    expect(answer).toMatchObject({ state: "elsewhere", furthestMs: 0 });
    expect((await stored(t)).watches).toEqual([]);
  });
});

describe("numbers and length", () => {
  test.each([
    ["NaN", Number.NaN],
    ["infinity", Number.POSITIVE_INFINITY],
    ["a negative", -1],
    ["a fraction", 0.5],
    ["too big to be exact", 2 ** 53],
  ])("%s is refused as a place, a report and a play", async (_, bad) => {
    // With no length, so nothing else can refuse it.
    const { t, mine } = await watching({ lengthMs: null });
    const good = { ...mine, play: 1, report: 1, positionMs: 0 };
    await wait(t, 10 * SECOND);
    const before = await stored(t);
    for (const box of ["positionMs", "report", "play"]) {
      await expect(
        t.mutation(api.onboardingVideos.report, { ...good, [box]: bad }),
        box,
      ).rejects.toThrow("not a place in the video");
    }
    expect(await stored(t)).toEqual(before);
  });

  test("a place may be one second past the end, and no more", async () => {
    const { t, send } = await watching({ lengthMs: 10 * SECOND });
    await wait(t, 20 * SECOND);
    const before = await stored(t);
    await expect(send(11 * SECOND + 1)).rejects.toThrow("past the end");
    expect(await stored(t)).toEqual(before);
    expect(await send(11 * SECOND)).toEqual({
      state: "saved",
      finished: true,
      furthestMs: 10 * SECOND,
      lengthMs: 10 * SECOND,
    });
  });

  test.each([10 * SECOND + 1, 11 * SECOND])(
    "%i of a 10-second video is refused after 5 seconds, like any place that far ahead",
    async (past) => {
      const { t, send } = await watching({ lengthMs: 10 * SECOND });
      await wait(t, 5 * SECOND);
      const before = await stored(t);
      expect(await send(past)).toEqual({
        state: "ahead",
        limitMs: 5 * SECOND,
        furthestMs: 0,
        lengthMs: 10 * SECOND,
      });
      expect(await stored(t)).toEqual(before);

      // Once there has been time to play it all, the same place finishes it.
      await wait(t, 10 * SECOND);
      expect(await send(past)).toMatchObject({
        state: "saved",
        finished: true,
      });
    },
  );

  test("a one-second video can't be finished by opening it", async () => {
    const { t, send } = await watching({ lengthMs: SECOND });
    await wait(t, 899);
    expect(await send(SECOND)).toMatchObject({ finished: false });
    await wait(t, 1);
    expect(await send(SECOND)).toMatchObject({ finished: true });
  });

  const { etag: _etag, ...noEtag } = ready(MINUTE);
  const { size: _size, ...noSize } = ready(MINUTE);
  const { lengthMs: _length, ...noLength } = ready(MINUTE);
  test.each<[string, FileRow | null]>([
    ["no row for its video", null],
    ["a waiting video", { ...ready(MINUTE), state: "waiting" }],
    ["a failed video", { ...ready(MINUTE), state: "failed" }],
    ["a video without an etag", noEtag],
    ["a video without a size", noSize],
    ["a video without a length", noLength],
    ["a length of 0", ready(0)],
    ["a length below 0", ready(-500)],
    ["a length that isn't whole", ready(0.5)],
    ["a length without an end", ready(Number.POSITIVE_INFINITY)],
  ])(
    "with %s progress is kept but nothing finishes, until it is read",
    async (_, row) => {
      // Its version still says one second, which never counts.
      const { t, me, task, mine, send } = await watching({ lengthMs: null });
      if (row) await readVideo(t, task.versionId, row);
      expect(await t.query(api.onboardingVideos.get, mine)).toMatchObject({
        lengthMs: null,
      });
      for (const at of [30, 60]) {
        await wait(t, 30 * SECOND);
        expect(await send(at * SECOND)).toEqual({
          state: "saved",
          finished: false,
          furthestMs: at * SECOND,
          lengthMs: null,
        });
      }
      const before = await stored(t);
      expect(before.assignments).toMatchObject([{ state: "open" }]);
      expect(before.audit).toEqual([]);

      // Once it is read, what was watched still counts.
      await readVideo(t, task.versionId, ready(MINUTE));
      const later = await player(t, me.token, task.id);
      expect((await stored(t)).assignments).toMatchObject([{ state: "open" }]);
      expect(await later.send(MINUTE)).toMatchObject({ finished: true });
    },
  );

  test("a resume point from before the length was known is never past the end", async () => {
    const { t, me, mine, task, send } = await watching({ lengthMs: null });
    await wait(t, 30 * SECOND);
    await send(30 * SECOND);
    await readVideo(t, task.versionId, ready(20 * SECOND));
    const end = { furthestMs: 20 * SECOND, lengthMs: 20 * SECOND };
    expect(await t.query(api.onboardingVideos.get, mine)).toMatchObject(end);
    const again = await player(t, me.token, task.id);
    expect(again).toMatchObject(end);
    expect(await again.send(0)).toMatchObject({ finished: true, ...end });
  });

  test("nothing here takes a length", () => {
    const taken = Object.entries(videos).map(([name, fn]) => {
      const { exportArgs } = fn as unknown as { exportArgs: () => string };
      return [name, Object.keys(JSON.parse(exportArgs()).value).sort()];
    });
    const own = ["assignmentId", "token"];
    expect(Object.fromEntries(taken)).toEqual({
      get: own,
      start: own,
      report: ["assignmentId", "play", "positionMs", "report", "token"],
    });
  });
});

describe("the end of a ten-second video", () => {
  const LENGTH = 10 * SECOND;

  test.each([9, 30])(
    "a player that stays at the end for %i more seconds finishes it once, on getting there",
    async (more) => {
      const { t, send } = await watching({ lengthMs: LENGTH });
      await wait(t, 5 * SECOND);
      expect(await send(5 * SECOND)).toMatchObject({ finished: false });
      await wait(t, 5 * SECOND);
      expect(await send(LENGTH)).toEqual({
        state: "saved",
        finished: true,
        furthestMs: LENGTH,
        lengthMs: LENGTH,
      });
      const done = await stored(t);
      expect(done.assignments).toMatchObject([{ state: "done" }]);
      expect(done.audit).toHaveLength(1);
      // The task is closed by then, so what is still sent changes nothing.
      for (let gone = 1; gone <= more; gone++) {
        await wait(t, gone * SECOND);
        await expect(send(LENGTH)).rejects.toMatchObject({ data: NOT_OPEN });
      }
      expect(await stored(t)).toEqual(done);
    },
  );

  test("a player held just before the end finishes only on getting there", async () => {
    const { t, send } = await watching({ lengthMs: LENGTH });
    const held = 9 * SECOND - 1;
    await wait(t, held);
    for (let gone = 0; gone <= 9; gone++) {
      expect(await send(held), `${gone}`).toEqual({
        state: "saved",
        finished: false,
        furthestMs: held,
        lengthMs: LENGTH,
      });
      await wait(t, SECOND);
    }
    expect((await stored(t)).audit).toEqual([]);
    expect(await send(LENGTH)).toMatchObject({ finished: true });
    expect((await stored(t)).audit).toHaveLength(1);
  });

  test("time that goes by without a further place counts for nothing", async () => {
    const { t, mine, send } = await watching({ lengthMs: LENGTH });
    await wait(t, 3 * SECOND);
    await send(3 * SECOND);
    const before = await stored(t);
    await wait(t, 20 * SECOND);
    const there = { furthestMs: 3 * SECOND, lengthMs: LENGTH };
    expect(await t.query(api.onboardingVideos.get, mine)).toMatchObject(there);
    expect(await stored(t)).toEqual(before);
    expect(await send(3 * SECOND)).toEqual({
      state: "saved",
      finished: false,
      ...there,
    });
  });

  test.each([
    ["at 3 seconds", 3],
    ["one second after the start", 0],
  ])(
    "a player that says it is at the end %s doesn't finish it",
    async (_, at) => {
      const { t, send } = await watching({ lengthMs: LENGTH });
      if (at > 0) {
        await wait(t, at * SECOND);
        await send(at * SECOND);
      }
      const before = await stored(t);
      await wait(t, SECOND);
      expect(await send(LENGTH)).toEqual({
        state: "ahead",
        limitMs: (at + 1) * SECOND,
        furthestMs: at * SECOND,
        lengthMs: LENGTH,
      });
      expect(await stored(t)).toEqual(before);
      expect(before.assignments).toMatchObject([{ state: "open" }]);
    },
  );
});

describe("only the person themselves", () => {
  /** Calls every public function for a task, with a report that would finish
   * it if it were allowed. */
  async function tryAll(
    t: T,
    token: string,
    assignmentId: Id<"onboardingAssignments">,
    why: string,
    message: string,
  ) {
    const own = { token, assignmentId };
    const before = await stored(t);
    const calls = {
      get: () => t.query(api.onboardingVideos.get, own),
      start: () => t.mutation(api.onboardingVideos.start, own),
      report: () =>
        t.mutation(api.onboardingVideos.report, {
          ...own,
          play: 1,
          report: 99,
          positionMs: MINUTE,
        }),
    };
    // A public function added later has to be tried here too.
    const open = Object.entries(videos)
      .filter(([, f]) => "isPublic" in f && f.isPublic)
      .map(([name]) => name);
    expect(Object.keys(calls).sort()).toEqual(open.sort());
    for (const [name, call] of Object.entries(calls)) {
      const error = await call().catch((e) => e);
      expect(error.data, `${why}: ${name}`).toBe(message);
    }
    expect(await stored(t), why).toEqual(before);
  }

  /** One report short of finishing. */
  async function almostDone() {
    const made = await watching();
    const { t } = made;
    for (const at of [30, 58]) {
      await wait(t, 30 * SECOND);
      await made.send(at * SECOND);
    }
    await wait(t, 30 * SECOND);
    return made;
  }

  test.each<Role>(["manager", "hr", "owner", "developer"])(
    "a %s above them is refused everywhere, and nothing changes",
    async (role) => {
      const { t, task, send } = await almostDone();
      const above = await person(t, role);
      await tryAll(t, above.token, task.id, role, NOT_OPEN);
      // The same report from the person themselves does finish it.
      expect(await send(MINUTE, 99)).toMatchObject({ finished: true });
    },
  );

  test("signed out and deactivated are refused", async () => {
    const { t, me, task } = await almostDone();
    await t.run((ctx) => ctx.db.patch(me.id, { status: "deactivated" }));
    await tryAll(t, me.token, task.id, "deactivated", "Not signed in.");
    await t.run((ctx) => ctx.db.patch(me.id, { status: "active" }));
    await t.mutation(api.auth.logout, { token: me.token });
    await tryAll(t, me.token, task.id, "signed out", "Not signed in.");
  });

  test("another kind of task, an ended one and a missing one are refused", async () => {
    const { t, me, task } = await almostDone();
    const sign = await assign(t, me.id, { kind: "sign" });
    await tryAll(t, me.token, sign.id, "another kind", NOT_OPEN);
    await t.run((ctx) =>
      ctx.db.patch(task.id, {
        state: "waived",
        ended: { by: me.id, at: NOW, reason: "Example reason" },
      }),
    );
    await tryAll(t, me.token, task.id, "waived", NOT_OPEN);
    await t.run((ctx) => ctx.db.delete(sign.id));
    await tryAll(t, me.token, sign.id, "missing", NOT_OPEN);
  });
});

describe("with the player's own rules (src/lib/required-video.ts)", () => {
  type Mine = { token: string; assignmentId: Id<"onboardingAssignments"> };
  type Delay = { there?: number; back?: number };

  /** A page on these functions. `delay` is how long a call takes to get here
   * and its answer to get back, by the number of the call. */
  async function openPage(
    t: T,
    mine: Mine,
    {
      delay = () => ({}),
      follows = true,
      fileMs,
    }: {
      delay?: (call: number) => Delay;
      /** Whether it hears of changes by itself, through `get`. */
      follows?: boolean;
      fileMs?: number;
    } = {},
  ) {
    const videoApi = api.onboardingVideos;
    const got = await t.query(videoApi.get, mine);
    const page = fakePage(got, fileMs);
    const states: string[] = [];
    let heard = JSON.stringify(got);
    let taken = 0;
    let lastArrival = 0;
    const onTheirWay: { sent: Call; at: number }[] = [];
    const answers: { event: Event; at: number }[] = [];

    async function call(sent: Call): Promise<Event> {
      const id = sent.call;
      try {
        if (sent.do === "start") {
          const answer = await t.mutation(videoApi.start, mine);
          return { type: "started", call: id, answer };
        }
        const { play, report, positionMs } = sent;
        const args = { ...mine, play, report, positionMs };
        const answer = await t.mutation(videoApi.report, args);
        states.push(answer.state);
        return { type: "reported", call: id, answer };
      } catch (error) {
        states.push("refused");
        const refused = error instanceof ConvexError;
        return { type: "failed", call: id, refused };
      }
    }
    return {
      ...page,
      states,
      async hear() {
        if (!follows) return;
        const event: Event = await t.query(videoApi.get, mine).then(
          (answer) => ({ type: "got", answer }),
          (error) => ({
            type: "failed",
            call: null,
            refused: error instanceof ConvexError,
          }),
        );
        if (JSON.stringify(event) === heard) return;
        heard = JSON.stringify(event);
        page.emit(event);
      },
      /** Moves the calls on. Says whether one reached the server. */
      async deliver() {
        for (; taken < page.calls.length; taken++) {
          const sent = page.calls[taken] as Call;
          // In the order they were sent, as Convex does.
          lastArrival = Math.max(
            lastArrival,
            Date.now() + (delay(sent.call).there ?? 0),
          );
          onTheirWay.push({ sent, at: lastArrival });
        }
        let arrived = false;
        while (onTheirWay[0] && onTheirWay[0].at <= Date.now()) {
          const { sent } = onTheirWay.shift() as { sent: Call };
          const at = Date.now() + (delay(sent.call).back ?? 0);
          answers.push({ event: await call(sent), at });
          arrived = true;
        }
        return arrived;
      },
      answer() {
        while (answers[0] && answers[0].at <= Date.now()) {
          page.emit((answers.shift() as { event: Event }).event);
        }
      },
    };
  }
  type Page = Awaited<ReturnType<typeof openPage>>;

  /** Time goes by for the server and every page. */
  async function pass(ms: number, ...pages: Page[]) {
    for (let gone = 0; gone < ms; gone += TICK_MS) {
      vi.setSystemTime(Date.now() + TICK_MS);
      let changed = false;
      for (const page of pages) {
        page.tick();
        changed = (await page.deliver()) || changed;
      }
      // Convex tells a page what changed before the answer of its own call.
      if (changed) for (const page of pages) await page.hear();
      for (const page of pages) page.answer();
    }
  }
  /** Until it is finished. Says how long that took. */
  async function finish(page: Page, atMostMs: number) {
    let gone = 0;
    while (page.shown().phase !== "finished" && gone < atMostMs) {
      await pass(TICK_MS, page);
      gone += TICK_MS;
    }
    expect(page.shown().phase).toBe("finished");
    return gone;
  }

  async function open(options?: Parameters<typeof assign>[2]) {
    const t = setup();
    const me = await person(t, "employee");
    const task = await assign(t, me.id, options);
    return { t, me, task, mine: { token: me.token, assignmentId: task.id } };
  }

  test("an honest run finishes once, in the time the video takes", async () => {
    const { t, mine } = await open();
    const page = await openPage(t, mine);
    page.play();
    const took = await finish(page, 2 * MINUTE);
    expect(took).toBeGreaterThanOrEqual(MINUTE - SECOND);
    expect(took).toBeLessThanOrEqual(MINUTE + 2 * SECOND);
    expect(new Set(page.states)).toEqual(new Set(["saved"]));
    const after = await stored(t);
    expect(after.audit).toHaveLength(1);
    const calls = page.calls.length;
    await pass(MINUTE, page);
    expect(page.calls).toHaveLength(calls);
    expect(await stored(t)).toEqual(after);
  });

  const late = (ms: number, ...calls: number[]) => {
    return (call: number): Delay => (calls.includes(call) ? { there: ms } : {});
  };
  test.each<[string, (call: number) => Delay, number, boolean]>([
    ["every answer slow", () => ({ back: 4 * SECOND }), 4, false],
    ["every report late", () => ({ there: 4 * SECOND }), 4, false],
    ["one report 7 seconds late", late(7 * SECOND, 3), 7, true],
    ["three reports late", late(7 * SECOND, 2, 4, 6), 11, true],
    ["one report 20 seconds late", late(20 * SECOND, 3), 20, true],
    [
      'a slow answer to an "ahead"',
      (call) => (call === 3 ? { there: 7000 } : { back: 3000 }),
      16,
      true,
    ],
  ])("%s: still finishes, a little later", async (_, delay, more, ahead) => {
    const { t, mine } = await open();
    const page = await openPage(t, mine, { delay });
    page.play();
    const took = await finish(page, 5 * MINUTE);
    expect(took).toBeGreaterThanOrEqual(MINUTE - SECOND);
    // About the longest delay, not all of them together. A slow answer to an
    // "ahead" costs a little more each time.
    expect(took).toBeLessThanOrEqual(MINUTE + (more + 3) * SECOND);
    expect(page.states.includes("ahead")).toBe(ahead);
    expect(page.states).not.toContain("refused");
    expect(page.shown().blocked).toBe(false);
    expect((await stored(t)).audit).toHaveLength(1);
  });

  // With 34 ms more on the page's clock than on the server's, and on both.
  test.each<[string, number, number, number | null, number]>([
    ["while its report is on its way", 0, 0, 11.5 * SECOND, 3],
    [
      "to the furthest point, which the server has a bit less of",
      33.7,
      0,
      null,
      5,
    ],
    ["to the furthest point, between two milliseconds", 33.7, 34, null, 5],
  ])(
    "back and forward again %s, and one late report: no way back",
    async (_, pageMs, serverMs, toMs, call) => {
      const { t, mine } = await open();
      const page = await openPage(t, mine, { delay: late(7 * SECOND, call) });
      page.play();
      await pass(12 * SECOND, page);
      vi.setSystemTime(Date.now() + serverMs);
      page.tick(pageMs);
      page.moveTo(2 * SECOND);
      await pass(toMs === null ? 2 * SECOND : SECOND, page);
      const to = toMs ?? page.shown().furthestMs;
      page.moveTo(to);
      for (let gone = TICK_MS; gone <= 15 * SECOND; gone += TICK_MS) {
        await pass(TICK_MS, page);
        expect(page.shown().blocked).toBe(false);
        expect(page.video.atMs).toBeCloseTo(to + gone);
      }
      expect(page.states).toContain("ahead");
      await finish(page, 2 * MINUTE);
    },
  );

  test.each([
    [6, 16, 1],
    [8, 20, 3],
    [12, 12, 3],
  ])(
    "the first report %i s late, after %i s back for %i s and forward: no way back",
    async (lateS, playedS, backS) => {
      const { t, mine } = await open();
      const delay = late(lateS * SECOND, 2);
      const page = await openPage(t, mine, { delay });
      page.play();
      await pass(playedS * SECOND, page);
      page.moveTo(2 * SECOND);
      await pass(backS * SECOND, page);
      page.moveTo(playedS * SECOND);
      for (let gone = TICK_MS; gone <= 15 * SECOND; gone += TICK_MS) {
        await pass(TICK_MS, page);
        expect(page.shown().blocked).toBe(false);
        expect(page.video.atMs).toBe(playedS * SECOND + gone);
      }
      expect(page.states).toContain("ahead");
      await finish(page, 2 * MINUTE);
    },
  );

  test('"ahead" for the place a jump left and for the new one: both settled', async () => {
    const { t, mine } = await open();
    const delay = late(12 * SECOND, 2);
    const page = await openPage(t, mine, { delay });
    page.play();
    await pass(20 * SECOND, page);
    page.moveTo(2 * SECOND);
    await pass(SECOND, page);
    page.moveTo(20 * SECOND);
    await pass(5 * SECOND, page);
    const { states } = page;
    expect(states).toEqual(["saved", "ahead", "saved", "ahead", "saved"]);
    const [, left = 0, , next = 0] = page.reports().map((r) => r.positionMs);
    expect(left).toBe(20 * SECOND);
    expect(next).toBeGreaterThan(20 * SECOND);
    await pass(5 * SECOND, page);
    expect(states).toHaveLength(5);
    await finish(page, 2 * MINUTE);
  });

  // The rules send nobody back after "ahead", so this must never get there.
  test.each([
    ["paused", true, true],
    ["paused, and the browser doesn't say it is a jump", true, false],
    ["playing", false, true],
  ])(
    "jumping past the furthest point and sitting there, %s: earns nothing",
    async (_, paused, says) => {
      const { t, mine } = await open();
      const delay = (call: number) => ({ there: (call % 4) * 3 * SECOND });
      const page = await openPage(t, mine, { delay });
      page.play();
      await pass(12 * SECOND, page);
      let playedMs = 12 * SECOND;
      for (const byMs of [3, 6, 20, 34, 40].map((s) => s * SECOND)) {
        if (paused) page.pause();
        if (says) page.moveTo(page.shown().furthestMs + byMs);
        else {
          page.video.atMs = page.shown().furthestMs + byMs;
          page.tell();
        }
        expect(page.shown().blocked).toBe(true);
        await pass((paused ? 35 : 5) * SECOND, page);
        if (!paused) playedMs += 5 * SECOND;
        page.play();
        await pass(SECOND, page);
        playedMs += SECOND;
        for (const { positionMs } of page.reports()) {
          expect(positionMs).toBeLessThanOrEqual(playedMs);
        }
        const [watch] = (await stored(t)).watches;
        expect(watch?.furthestMs).toBeLessThanOrEqual(playedMs);
      }
    },
  );

  test("a lost connection claims nothing and goes on from what is saved", async () => {
    const { t, mine } = await open();
    const page = await openPage(t, mine, { delay: late(50 * SECOND, 4) });
    page.play();
    await pass(29 * SECOND, page);
    expect(page.shown().phase).toBe("playing");
    await pass(35 * SECOND, page);
    expect(page.shown().phase).toBe("lost");
    const { savedMs } = page.shown();
    expect(savedMs).toBe((await stored(t)).watches[0]?.furthestMs);
    // The old report gets there first after all, and then the new start.
    page.emit({ type: "again" });
    page.play();
    await finish(page, 2 * MINUTE);
    expect((await stored(t)).audit).toHaveLength(1);
  });

  test("pausing, going back and resuming later keeps what was watched", async () => {
    const { t, mine } = await open();
    const first = await openPage(t, mine);
    first.play();
    await pass(25 * SECOND, first);
    first.pause();
    await pass(5 * MINUTE, first);
    first.moveTo(10 * SECOND);
    first.play();
    await pass(5 * SECOND, first);
    first.moveTo(24 * SECOND);
    await pass(3 * SECOND, first);
    first.emit({ type: "hidden" });
    await pass(SECOND, first);
    expect(new Set(first.states)).toEqual(new Set(["saved"]));

    const second = await openPage(t, mine);
    expect(second.video.atMs / SECOND).toBeCloseTo(27, 0);
    second.play();
    const took = await finish(second, 2 * MINUTE);
    expect(took).toBeGreaterThanOrEqual(31 * SECOND);
    expect(took).toBeLessThanOrEqual(36 * SECOND);
    expect((await stored(t)).audit).toHaveLength(1);
  });

  test("leaving during a replay keeps it, with the server far behind", async () => {
    const { t, mine } = await open();
    const delay = (call: number) => ({ there: call === 2 ? 14 * SECOND : 100 });
    const page = await openPage(t, mine, { delay });
    page.play();
    await pass(56 * SECOND, page);
    page.moveTo(42.3 * SECOND);
    await pass(4.75 * SECOND, page);
    page.emit({ type: "hidden" });
    await page.deliver();
    vi.setSystemTime(Date.now() + 100);
    await page.deliver();
    // The page is gone before the answer. All but the time of the trips.
    expect(page.states.at(-1)).toBe("saved");
    expect((await stored(t)).watches[0]?.furthestMs).toBe(46.65 * SECOND);
  });

  test.each([
    [3, null],
    [20, null],
    [20, 10],
  ])(
    "a report %i s late, a pause, then leaving: all of it is kept (back to %s)",
    async (lateS, backS) => {
      const { t, mine } = await open();
      const delay = late(lateS * SECOND, 4);
      const page = await openPage(t, mine, { delay });
      page.play();
      await pass(41 * SECOND, page);
      page.pause();
      if (backS !== null) page.moveTo(backS * SECOND);
      await pass(MINUTE, page);
      expect(page.shown().savedMs).toBeLessThan(39 * SECOND);
      page.emit({ type: "hidden" });
      await pass(SECOND, page);
      // The place it is at now counts from the last save, 30 seconds at most.
      const kept = Math.min(41, (backS ?? 41) + 30) * SECOND;
      expect((await stored(t)).watches[0]?.furthestMs).toBe(kept);
      expect(page.states).not.toContain("refused");
    },
  );

  test.each([true, false])(
    "another tab takes over, and gives back only when asked (told at once: %s)",
    async (follows) => {
      const { t, mine } = await open();
      const first = await openPage(t, mine, { follows });
      first.play();
      await pass(15 * SECOND, first);
      const second = await openPage(t, mine, { follows });
      second.play();
      await pass(12 * SECOND, first, second);
      expect(first.shown().phase).toBe("elsewhere");
      expect(first.video.paused).toBe(true);
      expect(second.shown().phase).toBe("playing");
      const calls = first.calls.length;
      await pass(5 * SECOND, first, second);
      expect(first.calls).toHaveLength(calls);

      first.emit({ type: "again" });
      first.play();
      await pass(12 * SECOND, first, second);
      expect(second.shown().phase).toBe("elsewhere");
      await finish(first, 2 * MINUTE);
      expect((await stored(t)).audit).toHaveLength(1);
    },
  );

  test("another video takes over, and both can be finished in turn", async () => {
    const { t, me, mine } = await open();
    const other = await assign(t, me.id);
    const first = await openPage(t, mine);
    first.play();
    await pass(15 * SECOND, first);
    const second = await openPage(t, {
      token: me.token,
      assignmentId: other.id,
    });
    second.play();
    await pass(SECOND, first, second);
    expect(first.shown().phase).toBe("elsewhere");
    await finish(second, 2 * MINUTE);
    first.emit({ type: "again" });
    expect(first.video.atMs).toBeLessThanOrEqual(15 * SECOND);
    first.play();
    await finish(first, 2 * MINUTE);
    expect((await stored(t)).audit).toHaveLength(2);
  });

  test.each([true, false])(
    "a length that becomes known on the way (told at once: %s)",
    async (follows) => {
      const { t, task, mine } = await open({ lengthMs: null });
      // Longer than the length, so that its last place is refused.
      const page = await openPage(t, mine, { follows, fileMs: 75 * SECOND });
      page.play();
      await pass(68 * SECOND, page);
      expect(page.shown()).toMatchObject({ phase: "playing", lengthMs: null });
      await readVideo(t, task.versionId, ready(MINUTE));
      if (follows) await page.hear();
      await pass(5 * SECOND, page);
      expect(page.states.includes("refused")).toBe(!follows);
      expect(page.shown().lengthMs).toBe(MINUTE);
      page.play();
      await finish(page, MINUTE);
      expect((await stored(t)).audit).toHaveLength(1);
    },
  );

  test("a video with no length is kept to its end, and not finished", async () => {
    const { t, mine } = await open({ lengthMs: null });
    const page = await openPage(t, mine);
    page.play();
    await pass(2 * MINUTE, page);
    expect(page.shown().phase).toBe("paused");
    expect(page.shown().savedMs).toBeGreaterThan(59 * SECOND);
    expect((await stored(t)).assignments).toMatchObject([{ state: "open" }]);
  });

  test("somebody who keeps jumping ahead is no faster, and is never ahead", async () => {
    const { t, mine } = await open();
    const page = await openPage(t, mine);
    page.play();
    let gone = 0;
    for (; page.shown().phase !== "finished" && gone < 90; gone++) {
      page.moveTo([MINUTE, page.video.atMs + 900, 40 * SECOND][gone % 3] ?? 0);
      for (let i = 0; i < 20; i++) page.moveTo(page.video.atMs + 90);
      await pass(SECOND, page);
      for (const { positionMs } of page.reports()) {
        expect(positionMs).toBeLessThanOrEqual(page.played());
      }
    }
    expect(page.shown().phase).toBe("finished");
    expect(gone).toBeGreaterThanOrEqual(59);
    expect(new Set(page.states)).toEqual(new Set(["saved"]));
  });

  test("a task that is ended meanwhile stops it, and it asks no more", async () => {
    const { t, me, task, mine } = await open();
    const page = await openPage(t, mine, { follows: false });
    page.play();
    await pass(5 * SECOND, page);
    await t.run((ctx) =>
      ctx.db.patch(task.id, {
        state: "waived",
        ended: { by: me.id, at: NOW, reason: "Example reason" },
      }),
    );
    await pass(10 * SECOND, page);
    expect(page.shown().phase).toBe("closed");
    const calls = page.calls.length;
    page.play();
    page.emit({ type: "again" });
    await pass(MINUTE, page);
    expect(page.calls).toHaveLength(calls);
  });
});
