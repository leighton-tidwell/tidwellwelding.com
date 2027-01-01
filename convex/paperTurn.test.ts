// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SignedPdfError } from "../src/lib/signed-pdf/signature-page";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { NO_SAMPLE } from "./lib/paperAnswers";
import { wordsSha256 } from "./lib/paperWords";
import type { SignPaper } from "./lib/signPapers";
// Loaded here because its first load never ends once the clock below is fake.
import "./paperSample";
import { TURN_LASTS, TURN_TAKEN, takeTurn } from "./paperTurn";
import { isCopyStopped, MAX_TRIES } from "./signedCopies";
import "./signedCopyPdf";
import { person, setup, type T } from "./testing.setup";
import { testPaper, testWords } from "./testPaper.setup";

/** What the tests change in the mocks below. */
const fake = vi.hoisted(() => ({
  papers: [] as SignPaper[],
  /** Runs while a file is made, for a sample or a copy. */
  meanwhile: undefined as (() => Promise<unknown>) | undefined,
  /** How many files are being made now, and the most there were at once. */
  running: 0,
  most: 0,
  made: 0,
  /** Where the run that has this turn is cut off, if it is. */
  cut: undefined as ((turn: number) => Promise<Cut | undefined>) | undefined,
}));
type Cut = "before it begins" | "after it began";
// A run that is cut off never gives its turn back, as when its machine is gone.
vi.mock("./paperTurn", async (original) => {
  const real = await original<typeof import("./paperTurn")>();
  const duringTurn: typeof real.duringTurn = async (ctx, turn, work) => {
    const cut = turn === undefined ? undefined : await fake.cut?.(turn);
    if (!cut || turn === undefined) {
      return await real.duringTurn(ctx, turn, work);
    }
    if (cut === "after it began") {
      await ctx.runMutation(internal.paperTurn.begin, { turn });
    }
  };
  return { ...real, duringTurn };
});
// The real wording is a draft, and nothing is published with one.
vi.mock("./lib/consent", async (original) => {
  const real = await original<typeof import("./lib/consent")>();
  return { ...real, checkedWording: real.currentWording };
});
vi.mock("./lib/signPapers", async (original) => ({
  ...(await original<typeof import("./lib/signPapers")>()),
  get TEST_PAPERS() {
    return fake.papers;
  },
}));
vi.mock("../src/lib/signed-pdf/finish-signed-pdf", async (original) => {
  const real =
    await original<typeof import("../src/lib/signed-pdf/finish-signed-pdf")>();
  const finishSignedPdf: typeof real.finishSignedPdf = async (...args) => {
    fake.running += 1;
    fake.made += 1;
    fake.most = Math.max(fake.most, fake.running);
    try {
      await fake.meanwhile?.();
      return await real.finishSignedPdf(...args);
    } finally {
      fake.running -= 1;
    }
  };
  return { ...real, finishSignedPdf };
});

const MINUTE = 60_000;
const NOW = Date.UTC(2027, 0, 11, 15);
const PASSWORD = "a-long-enough-password";
const one = testPaper("one", 2);
const ONE = await sha256Hex(one.buffer);

let t: T;
let owner: { id: Id<"adminUsers">; token: string };
let dev: typeof owner;
beforeEach(async () => {
  // Planned work starts only when a test moves the clock.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
  vi.setSystemTime(NOW);
  // As in paperLook.test.ts: the limiter's first window starts now.
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(fake, { meanwhile: undefined, running: 0, most: 0, made: 0 });
  fake.cut = undefined;
  fake.papers = [
    {
      ...{ original: "b".repeat(64), cleaned: ONE, bytes: one.byteLength },
      ...{ pages: 2, words: await wordsSha256(testWords(ONE)) },
    },
  ];
  t = setup();
  owner = await person(t, "owner");
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
  await t.mutation(internal.paperLoading.loadPaper, {
    ...{ file: one.buffer, sha256: ONE, typedName: "Wanda Example" },
    ...{ words: testWords(ONE), yesOn: "2027-01-10" },
  });
  dev = await person(t, "developer");
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", dev.id);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const look = (token = dev.token) =>
  t.action(api.paperLook.check, { token, sha256: ONE });
/** Looks, and gives what the page sends to publish what was seen. */
async function seen() {
  const { sha256, sampleSha256, wordsSha256 } = await look();
  return {
    ...{ token: dev.token, sha256, sampleSha256, wordsSha256 },
    ...{ statementChecked: true, sampleChecked: true, password: PASSWORD },
  };
}
const publish = (sent: Awaited<ReturnType<typeof seen>>) =>
  t.action(api.paperPublishing.publish, sent);
const busy = { data: TURN_TAKEN };

/** The job of a signature. All it names is gone, so a try ends with "rows
 * missing", which is enough to see that the try was made, and no document is
 * there yet when a paper is published. */
const addJob = () =>
  t.run(async (ctx) => {
    const [taskId, versionId] = await addDocument(ctx);
    const assignmentId = await ctx.db.insert("onboardingAssignments", {
      ...{ userId: dev.id, taskId, versionId, kind: "sign", order: 0 },
      ...{ assignedBy: dev.id, assignedAt: NOW, state: "done" },
    });
    const [session] = await ctx.db.query("adminSessions").collect();
    if (!session) throw new Error("not signed in");
    const recordId = await ctx.db.insert("signRecords", {
      ...{ userId: dev.id, assignmentId, versionId, sha256: ONE },
      ...{ signedAt: NOW, act: "agreed", statement: "I agree." },
      ...{ consentVersion: "v1", consentWording: "TEST consent" },
      ...{
        accountEmail: "developer@example.com",
        accountName: "Wanda Example",
      },
      ...{ typedName: "Wanda Example", releasedAt: NOW },
      ...{ passwordCheckedAt: NOW, schemaVersion: 1, layoutVersion: 1 },
      ...{ sessionId: session._id, sessionStartedAt: NOW },
      ...{ passwordSetAt: NOW, passwordSetFrom: null, linkSent: null },
      ...{ earlierPasswordOnRecord: false, nameDiffers: false },
      nameChanged: false,
    });
    for (const id of [recordId, assignmentId, versionId, taskId]) {
      await ctx.db.delete(id);
    }
    const row = { recordId, queuedAt: NOW, tries: 0 };
    return await ctx.db.insert("signCopyJobs", row);
  });
type RunCtx = Parameters<Parameters<T["run"]>[0]>[0];
async function addDocument(ctx: RunCtx) {
  const by = { createdBy: owner.id, title: "Example paper" };
  const taskId = await ctx.db.insert("onboardingTasks", {
    ...{ ...by, kind: "sign", audience: "employee", active: true },
    updatedAt: NOW,
  });
  const versionId = await ctx.db.insert("onboardingVersions", {
    ...{ ...by, taskId, createdAt: NOW, number: 1, bucket: "signing" },
    file: { key: "made-up", sha256: ONE, bytes: one.byteLength },
  });
  return [taskId, versionId] as const;
}
type JobId = Id<"signCopyJobs">;
const job = (jobId: JobId) => t.run((ctx) => ctx.db.get(jobId));
const startCopy = (jobId: JobId, tries = 0) =>
  t.mutation(internal.signedCopies.start, { jobId, tries });
const TRIED = { tries: 1, problem: "rows missing" };

/** Moves the clock, then lets everything that is due by then finish. */
async function pass(ms = 0) {
  vi.advanceTimersByTime(ms);
  for (let i = 0; i < 8; i++) {
    await t.finishInProgressScheduledFunctions();
    vi.advanceTimersByTime(20);
  }
  await t.finishInProgressScheduledFunctions();
}

const turnRow = async () => {
  const rows = await t.run((ctx) => ctx.db.query("paperTurns").collect());
  expect(rows.length).toBeLessThan(2);
  return rows[0];
};
const isFree = async () => (await turnRow())?.takenUntil === undefined;
const find = (token = dev.token) =>
  t.mutation(internal.paperLook.find, { token, sha256: ONE });
/** Takes the turn as a look does, whose run then never begins or ends. */
const take = async () => (await find()).turn;
const begin = (turn: number) => t.mutation(internal.paperTurn.begin, { turn });
const end = (turn: number) => t.mutation(internal.paperTurn.end, { turn });

const planned = () =>
  t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
/** Cuts off every run of these copies. */
function cutOff(jobs: JobId[], cut: Cut = "after it began") {
  fake.cut = async (turn) => {
    const run = (await planned()).find(
      ({ name, args }) =>
        name.startsWith("signedCopyPdf") && args[0]?.turn === turn,
    );
    return run && jobs.includes(run.args[0]?.jobId) ? cut : undefined;
  };
}
const HOUR = 60 * MINUTE;
/**
 * Lets so many hours pass, with the sweep at half past, going from one planned
 * moment to the next. Gives for how many hours a look was refused, in all and at
 * a stretch.
 */
async function hours(count: number) {
  const until = Date.now() + count * HOUR;
  const refused = { all: 0, longest: 0 };
  let stretch = 0;
  while (Date.now() < until) {
    const from = Date.now();
    const jobs = await t.run((ctx) => ctx.db.query("signCopyJobs").collect());
    const isRefused = !(await isFree()) || jobs.some(({ waits }) => waits);
    const sweepAt = Math.floor(from / HOUR + 0.5) * HOUR + HOUR / 2;
    const due = (await planned())
      .filter(({ state }) => state.kind === "pending")
      .map(({ scheduledTime }) => scheduledTime);
    const next = Math.min(until, sweepAt, ...due);
    await pass(Math.max(0, next - from));
    if (next === sweepAt) {
      await t.mutation(internal.signedCopies.sweep, {});
      await pass();
    }
    stretch = isRefused ? stretch + (Date.now() - from) / HOUR : 0;
    refused.longest = Math.max(refused.longest, stretch);
    if (isRefused) refused.all += (Date.now() - from) / HOUR;
  }
  return refused;
}

describe("one at a time", () => {
  test("two looks at the same moment: one gets both files, the other is told to try again in a few minutes", async () => {
    const both = await Promise.allSettled([look(), look(owner.token)]);
    expect(both.map(({ status }) => status).toSorted()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const refused = both.find((one) => one.status === "rejected");
    expect(refused?.reason).toMatchObject(busy);
    expect(TURN_TAKEN).toBe(
      "Only one document can be prepared at a time. Try again in a few minutes.",
    );
    expect([fake.made, fake.most]).toEqual([1, 1]);
    expect(await isFree()).toBe(true);
    await look();
  });

  test("a look and a publish are refused while either of them goes on", async () => {
    const sent = await seen();
    const refused = async () => {
      fake.meanwhile = undefined;
      await expect(look(owner.token)).rejects.toMatchObject(busy);
      await expect(publish(sent)).rejects.toMatchObject(busy);
    };
    fake.meanwhile = refused;
    await look();
    fake.meanwhile = refused;
    expect(await publish(sent)).toMatchObject({ result: "published" });
    expect(fake.most).toBe(1);
  });

  test("a refusal counts for no limit, and saves nothing", async () => {
    const turn = await take();
    for (let i = 0; i < 40; i++) {
      await expect(look(owner.token)).rejects.toMatchObject(busy);
    }
    expect(await t.run((ctx) => ctx.db.query("signLooks").collect())).toEqual(
      [],
    );
    await end(turn);
    await look(owner.token);
  });

  test("somebody who may not look or publish never takes it", async () => {
    const { token } = await person(t, "employee");
    const sent = await seen();
    const before = await turnRow();
    await expect(look(token)).rejects.not.toMatchObject(busy);
    await expect(publish({ ...sent, token })).rejects.not.toMatchObject(busy);
    // Nor learns that it is taken.
    const turn = await take();
    await expect(look(token)).rejects.not.toMatchObject(busy);
    await end(turn);
    expect((await turnRow())?.turn).toBe((before?.turn ?? 0) + 1);
  });
});

describe("a signed copy", () => {
  test.each(["look", "publish"])(
    "waits for a %s, uses no try, and is made as soon as that ends",
    async (kind) => {
      const jobId = await addJob();
      const sent = await seen();
      fake.meanwhile = async () => {
        await startCopy(jobId);
        expect(await job(jobId)).toMatchObject({ tries: 0, waits: true });
      };
      if (kind === "look") await look();
      else expect(await publish(sent)).toMatchObject({ result: "published" });
      expect(await isFree()).toBe(true);
      await pass();
      const row = await job(jobId);
      expect(row).toMatchObject(TRIED);
      expect(row).not.toHaveProperty("waits");
      expect(await isFree()).toBe(true);
    },
  );

  test("a look is refused while a copy is made, and while one waits, however often somebody looks", async () => {
    const [first, second] = [await addJob(), await addJob()];
    const turn = await take();
    await startCopy(first);
    await startCopy(second);
    await end(turn);
    // The turn is free, but both copies are first.
    expect(await isFree()).toBe(true);
    for (let i = 0; i < 5; i++)
      await expect(look()).rejects.toMatchObject(busy);
    await pass();
    expect(await job(first)).toMatchObject(TRIED);
    expect(await job(second)).toMatchObject(TRIED);
    expect((await job(first))?.startedAt).toBeLessThan(
      (await job(second))?.startedAt ?? 0,
    );
    await look();
  });

  test("two at the same moment: the second waits for the first", async () => {
    const [first, second] = [await addJob(), await addJob()];
    await Promise.all([startCopy(first), startCopy(second)]);
    const waiting = [await job(first), await job(second)].map(
      (row) => row?.tries,
    );
    expect(waiting.toSorted()).toEqual([0, 1]);
    await pass();
    expect(await job(first)).toMatchObject(TRIED);
    expect(await job(second)).toMatchObject(TRIED);
  });

  test("the one whose last try is longest ago goes first, whichever asks first", async () => {
    const jobs = [await addJob(), await addJob(), await addJob()];
    const ago = [1, 3, 2];
    await t.run(async (ctx) => {
      for (const [i, jobId] of jobs.entries()) {
        const startedAt = NOW - (ago[i] ?? 0) * 60 * MINUTE;
        await ctx.db.patch(jobId, { tries: 4, startedAt });
      }
    });
    const turn = await take();
    for (const jobId of jobs) await startCopy(jobId, 4);
    await end(turn);
    // The turn is free now, but this one is not the first.
    const [recent] = jobs;
    if (recent) await startCopy(recent, 4);
    expect(await isFree()).toBe(true);
    const order: (number | undefined)[] = [];
    for (let i = 0; i < 3; i++) {
      await pass(1000);
    }
    for (const jobId of jobs) order.push((await job(jobId))?.startedAt);
    const [a = 0, b = 0, c = 0] = order;
    expect(b).toBeLessThan(c);
    expect(c).toBeLessThan(a);
    expect((await job(jobs[0] as JobId))?.tries).toBe(5);
  });

  test("one that crashes every time doesn't keep another from being made", async () => {
    const [crashes, healthy] = [await addJob(), await addJob()];
    const has = async () => (await turnRow())?.takenUntil !== undefined;
    /** Its run begins and is never heard of again. */
    const crash = async (tries: number) => {
      const turn = await t.run(async (ctx) => {
        await ctx.db.patch(crashes, {
          tries: tries + 1,
          startedAt: Date.now(),
        });
        return await takeTurn(ctx);
      });
      expect(await begin(turn ?? 0)).toBe(true);
    };
    await crash(0);
    await startCopy(healthy);
    // Its own next try comes while its turn is still taken, so both wait.
    await startCopy(crashes, 1);
    expect(await has()).toBe(true);
    await pass(TURN_LASTS);
    expect(await job(healthy)).toMatchObject(TRIED);
    expect((await job(healthy))?.startedAt).toBeLessThan(
      (await job(crashes))?.startedAt ?? 0,
    );
  });

  test.each([1, 3])(
    "%i whose run is cut off every time: a healthy one beside them gets its try long before they stop",
    async (count) => {
      const broken: JobId[] = [];
      for (let i = 0; i < count; i++) broken.push(await addJob());
      cutOff(broken);
      const healthy = await addJob();
      for (const jobId of [...broken, healthy]) await startCopy(jobId);
      await hours(3);
      // Its run came to an end: only that notes a problem.
      expect(await job(healthy)).toMatchObject({ problem: TRIED.problem });
      for (const jobId of broken) {
        const row = await job(jobId);
        expect(row?.tries).toBeLessThan(MAX_TRIES / 2);
        expect(row).not.toHaveProperty("problem");
      }
    },
  );

  test.each([
    // Four tries one after the other, then one in every hour.
    [1, { all: 14, longest: 2 }],
    // The tries of three fill every hour, until none has any left.
    [3, { all: 42, longest: 42 }],
  ])(
    "%i whose run is cut off every time: they stop, and looks and publishing work again",
    { timeout: 60_000 },
    async (count, expected) => {
      const broken: JobId[] = [];
      for (let i = 0; i < count; i++) broken.push(await addJob());
      cutOff(broken);
      for (const jobId of broken) await startCopy(jobId);
      const refused = await hours(48);
      expect(refused.all).toBeCloseTo(expected.all, 1);
      expect(refused.longest).toBeCloseTo(expected.longest, 1);
      for (const jobId of broken) {
        const row = await job(jobId);
        expect(row).toMatchObject({ tries: MAX_TRIES });
        expect(row && isCopyStopped(row, Date.now())).toBe(true);
        expect(row).not.toHaveProperty("waits");
      }
      expect(await hours(24)).toEqual({ all: 0, longest: 0 });
      // The session ended long ago.
      const again = await t.mutation(api.auth.login, {
        ...{ email: "developer@example.com", password: PASSWORD },
      });
      if (!again.ok || !again.token) throw new Error("not signed in");
      dev = { ...dev, token: again.token };
      expect(await publish(await seen())).toMatchObject({
        result: "published",
      });
    },
  );

  test.each([
    ["fails", undefined],
    ["is cut off", "after it began"],
    ["never begins", "before it begins"],
  ] as const)(
    "waits for its last try too, and doesn't wait once that %s",
    async (_, cut) => {
      const jobId = await addJob();
      const last = { tries: MAX_TRIES - 1, startedAt: NOW - HOUR };
      await t.run((ctx) => ctx.db.patch(jobId, last));
      if (cut) cutOff([jobId], cut);
      // A look that never begins has the turn, and loses it.
      await take();
      await startCopy(jobId, MAX_TRIES - 1);
      expect(await job(jobId)).toMatchObject({ ...last, waits: true });
      await pass(2 * MINUTE);
      expect(await job(jobId)).toMatchObject({ tries: MAX_TRIES });
      await pass(TURN_LASTS);
      await t.mutation(internal.signedCopies.sweep, {});
      await pass();
      const row = await job(jobId);
      expect(row).toMatchObject({ tries: MAX_TRIES });
      expect(row).not.toHaveProperty("waits");
      expect(row && isCopyStopped(row, Date.now())).toBe(true);
      expect(await isFree()).toBe(true);
      await look();
    },
  );

  test("one without tries that still waits, from before there was a limit, is let go by the sweep", async () => {
    const [stopped, next] = [await addJob(), await addJob()];
    const old = { startedAt: NOW - 2 * HOUR, waits: true } as const;
    await t.run(async (ctx) => {
      await ctx.db.patch(stopped, { ...old, tries: MAX_TRIES + 5 });
      await ctx.db.patch(next, { ...old, startedAt: NOW - HOUR, tries: 4 });
    });
    await t.mutation(internal.signedCopies.sweep, {});
    await pass();
    expect(await job(stopped)).toMatchObject({ tries: MAX_TRIES + 5 });
    expect(await job(stopped)).not.toHaveProperty("waits");
    expect(await job(next)).toMatchObject({ ...TRIED, tries: 5 });
    await look();
  });

  test("a start that comes too late passes the turn on to the next that waits", async () => {
    const [late, next] = [await addJob(), await addJob()];
    await t.run(async (ctx) => {
      await ctx.db.patch(late, { tries: 1 });
      await ctx.db.patch(next, { waits: true });
    });
    await startCopy(late, 0);
    await pass();
    expect(await job(next)).toMatchObject(TRIED);
    expect((await job(late))?.tries).toBe(1);
  });

  test("the hourly sweep starts one that still waits", async () => {
    const jobId = await addJob();
    await t.run((ctx) => ctx.db.patch(jobId, { waits: true }));
    await t.mutation(internal.signedCopies.sweep, {});
    await pass();
    expect(await job(jobId)).toMatchObject(TRIED);
  });
});

describe("giving it back", () => {
  test.each(["look", "publish"])(
    "a %s says it when the paper can't have a sample, and any other error stays an error",
    async (kind) => {
      const sent = await seen();
      const fails = async (error: Error) => {
        fake.meanwhile = () => Promise.reject(error);
        const failed = kind === "look" ? look() : publish(sent);
        const caught = await failed.catch((reason: unknown) => reason);
        expect(await isFree()).toBe(true);
        return caught;
      };
      const refused = await fails(new SignedPdfError("made up"));
      expect(refused).toMatchObject({ data: NO_SAMPLE });
      const other = await fails(new TypeError("made up"));
      expect(other).toMatchObject({ message: "made up" });
      expect(other).not.toHaveProperty("data");
      fake.meanwhile = undefined;
      expect(await publish(sent)).toMatchObject({ result: "published" });
    },
  );

  test("after an error too", async () => {
    fake.meanwhile = () => Promise.reject(new Error("made up"));
    await expect(look()).rejects.toThrow("made up");
    expect(await isFree()).toBe(true);
    fake.meanwhile = undefined;
    await look();
  });

  test("only the run that has it can", async () => {
    const first = await take();
    await end(first + 1);
    await end(first - 1);
    expect(await isFree()).toBe(false);
    await end(first);
    expect(await isFree()).toBe(true);
    // The first one's run ends late, or its planned end comes.
    const second = await take();
    expect(second).toBe(first + 1);
    await end(first);
    vi.setSystemTime(NOW + TURN_LASTS);
    await t.mutation(internal.paperTurn.expire, { turn: first });
    expect(await turnRow()).toMatchObject({ takenUntil: expect.any(Number) });
    await expect(begin(first)).resolves.toBe(false);
    expect((await turnRow())?.turn).toBe(second);
  });

  test("a crashed run's is free 30 minutes after it began, not before, and the copy that waits is made", async () => {
    // Longer than the 25 minutes an action in Node can go on.
    const jobId = await addJob();
    const turn = await take();
    await pass(MINUTE);
    expect(await begin(turn)).toBe(true);
    await startCopy(jobId);
    // The end that was planned when it was taken comes, and changes nothing.
    await pass(MINUTE);
    await pass(29 * MINUTE - 2000);
    expect(await isFree()).toBe(false);
    await expect(look()).rejects.toMatchObject(busy);
    expect(await job(jobId)).toMatchObject({ tries: 0, waits: true });
    await pass(2000);
    expect(await job(jobId)).toMatchObject(TRIED);
    await look();
  });

  test("one whose run never begins is free after 2 minutes, not before, and that run can't begin any more", async () => {
    const jobId = await addJob();
    const turn = await take();
    await startCopy(jobId);
    await pass(2 * MINUTE - 2000);
    expect(await isFree()).toBe(false);
    expect(await job(jobId)).toMatchObject({ tries: 0, waits: true });
    await pass(2000);
    expect(await job(jobId)).toMatchObject(TRIED);
    expect(await begin(turn)).toBe(false);
    await look();
  });

  test("a run that begins too late does nothing, also before the turn's planned end has run", async () => {
    const turn = await take();
    const over = (await turnRow())?.takenUntil ?? 0;
    vi.setSystemTime(over);
    expect(await begin(turn)).toBe(false);
    expect((await turnRow())?.takenUntil).toBe(over);
    await look();
  });

  test("a look that ends after its turn is over gives and saves nothing, and leaves the next one's turn alone", async () => {
    let next = 0;
    fake.meanwhile = async () => {
      fake.meanwhile = undefined;
      vi.setSystemTime(NOW + TURN_LASTS + 1000);
      next = await take();
    };
    await expect(look()).rejects.toMatchObject(busy);
    expect(await t.run((ctx) => ctx.db.query("signLooks").collect())).toEqual(
      [],
    );
    expect(await turnRow()).toMatchObject({
      ...{ turn: next, takenUntil: expect.any(Number) },
    });
  });

  test("a copy's late run saves neither its file nor why it failed", async () => {
    const jobId = await addJob();
    const old = await take();
    await end(old);
    const turn = await take();
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["x"])));
    const file = { storageId, sha256: ONE, bytes: 1 };
    const problem = "not made" as const;
    for (const late of [undefined, old]) {
      const one = { jobId, turn: late };
      await t.mutation(internal.signedCopies.keep, { ...one, ...file });
      await t.mutation(internal.signedCopies.note, { ...one, problem });
    }
    const files = () => t.run((ctx) => ctx.db.query("signFiles").collect());
    expect(await files()).toEqual([]);
    expect(await job(jobId)).not.toHaveProperty("problem");
    await t.mutation(internal.signedCopies.keep, { jobId, turn, ...file });
    expect(await files()).toHaveLength(1);
  });

  test("without a turn of its own, neither the sample nor the copy is made", async () => {
    const jobId = await addJob();
    const { turn, ...paper } = await find();
    for (const wrong of [undefined, turn + 1, turn - 1]) {
      const sample = { ...paper, turn: wrong };
      await expect(
        t.action(internal.paperSample.make, sample),
      ).rejects.toMatchObject(busy);
      await t.action(internal.signedCopyPdf.make, { jobId, turn: wrong });
    }
    expect(fake.made).toBe(0);
    expect(await job(jobId)).not.toHaveProperty("problem");
    expect(await isFree()).toBe(false);
  });
});
