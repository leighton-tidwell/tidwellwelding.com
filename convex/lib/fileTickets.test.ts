import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import crons from "../crons";
import * as fileReads from "../fileReads";
import { person, setup, type T } from "../testing.setup";
import { rowOf } from "./fileAttempts";
import { makeTicket } from "./fileTickets";
import { READ_BYTES } from "./resources";

const NOW = 1_800_000_000_000;
const ENDS = NOW + 5 * 60_000;

let t: T;
let owner: Id<"adminUsers">;

beforeEach(async () => {
  // The test database counts on by itself after two writes at one moment.
  vi.useFakeTimers({ now: NOW - 10_000, toFake: ["Date"] });
  t = setup();
  owner = (await person(t, "owner")).id;
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

type Row = Doc<"onboardingFiles">;
type Resource = Doc<"resources">;
type Piece = Parameters<typeof makeTicket>[1];

let videos = 0;
/** A video in Resources with its version, whose files are being read. The owner
 * made it, whoever asked for the read. */
async function video(row: Partial<Row> = {}, askedBy = owner) {
  const createdBy = owner;
  const name = `video-${++videos}`;
  const files = { file: name, captions: `${name}-vtt`, cover: `${name}-jpg` };
  return await t.run(async (ctx) => {
    const resourceId = await ctx.db.insert("resources", {
      kind: "video",
      name,
      topic: "Other",
      ...files,
      roles: [],
      people: [],
      createdBy,
      updatedAt: NOW,
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      kind: "video",
      title: name,
      resourceId,
      active: true,
      createdBy,
      updatedAt: NOW,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      taskId,
      number: 1,
      title: name,
      bucket: "resources",
      file: { key: files.file },
      captions: { key: files.captions },
      cover: { key: files.cover },
      resourceId,
      createdBy,
      createdAt: NOW,
    });
    for (const part of ["file", "captions", "cover"] as const) {
      await ctx.db.insert("onboardingFiles", {
        key: files[part],
        versionId,
        part,
        state: "waiting",
        run: 2,
        attempt: 1,
        endsAt: ENDS,
        askedBy,
        ...row,
      });
    }
    return { versionId, resourceId, taskId, ...files };
  });
}

const make = (versionId: Piece["versionId"], piece: Partial<Piece> = {}) =>
  makeTicket(
    {
      runMutation: t.mutation as Parameters<
        typeof makeTicket
      >[0]["runMutation"],
    },
    {
      versionId,
      part: "file",
      first: 10,
      last: 19,
      etag: "e1",
      run: 2,
      attempt: 1,
      ...piece,
    },
  );
const take = (made: Awaited<ReturnType<typeof make>>) => {
  if (typeof made === "string") throw new Error(`No ticket: ${made}`);
  return t.mutation(api.fileReads.takeReadTicket, { ticket: made.ticket });
};
const rows = () => t.run((ctx) => ctx.db.query("fileReadTickets").collect());
/** Changes the row of one file. */
const setRow = (key: string, change: Partial<Row>) =>
  t.run(async (ctx) => {
    const row = await rowOf(ctx, key);
    if (row) await ctx.db.patch(row._id, change);
  });

/** Nothing was saved either. */
async function expectNone(
  made: ReturnType<typeof make>,
  answer: "busy" | "refused" = "refused",
) {
  const before = await rows();
  expect(await made).toBe(answer);
  expect(await rows()).toEqual(before);
}

describe("making a ticket", () => {
  test("it opens its piece once, and only its hash is saved", async () => {
    const { versionId, file } = await video();
    const made = await make(versionId);
    if (typeof made === "string") throw new Error(made);
    expect(made.ticket).toMatch(/^[\da-f]{64}$/);
    const saved = await rows();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ run: 2, attempt: 1 });
    expect(JSON.stringify(saved)).not.toContain(made.ticket);

    expect(await take(made)).toEqual({
      key: file,
      first: 10,
      last: 19,
      etag: "e1",
    });
    expect(await take(made)).toBeNull();
  });

  test("every ticket is new, from the secure generator", async () => {
    const random = vi.spyOn(globalThis.crypto, "getRandomValues");
    const { versionId } = await video();
    const made = [await make(versionId), await make(versionId)];
    const drawn = random.mock.calls.map(([bytes]) => bytes?.byteLength);
    random.mockRestore();
    expect(made[0]).not.toEqual(made[1]);
    expect(drawn.filter((length) => length === 32)).toHaveLength(2);
  });

  test.each(["file", "captions", "cover"] as const)(
    "the first byte of the %s needs no etag",
    async (part) => {
      const video_ = await video();
      const first = { part, first: 0, last: 0, etag: undefined };
      expect(await take(await make(video_.versionId, first))).toEqual({
        key: video_[part],
        first: 0,
        last: 0,
      });
    },
  );

  test("a piece can be as long as the site gives at once", async () => {
    const { versionId } = await video();
    const last = 5 + READ_BYTES - 1;
    expect(await take(await make(versionId, { first: 5, last }))).toMatchObject(
      { first: 5, last },
    );
  });

  test.each<[string, Partial<Piece>]>([
    ["more than the site gives at once", { first: 5, last: 5 + READ_BYTES }],
    ["a last byte before the first", { first: 10, last: 9 }],
    ["a first byte below 0", { first: -1, last: 5 }],
    ["half a byte", { first: 0.5, last: 5 }],
    ["half a last byte", { first: 0, last: 5.5 }],
    ["a byte too far to count", { first: 2 ** 53, last: 2 ** 53 }],
    ["no number", { first: 0, last: Number.NaN }],
    ["no end", { first: 0, last: Number.POSITIVE_INFINITY }],
    [
      "more than the first byte, no etag",
      { first: 0, last: 1, etag: undefined },
    ],
    [
      "another byte than the first, no etag",
      { first: 1, last: 1, etag: undefined },
    ],
    ["an empty etag", { etag: "" }],
    ["an etag in its quotes", { etag: '"e1"' }],
    ["a weak etag", { etag: 'W/"e1"' }],
    ["an empty etag for the first byte", { first: 0, last: 0, etag: "" }],
  ])("no ticket for %s", async (_, piece) => {
    const { versionId } = await video();
    await expectNone(make(versionId, piece));
  });

  test("no ticket for a hash of another form", async () => {
    const { versionId } = await video();
    const answer = await t.mutation(internal.fileReads.saveTicket, {
      hash: "F".repeat(64),
      versionId,
      part: "file",
      first: 0,
      last: 0,
      run: 2,
      attempt: 1,
    });
    expect(answer).toBe("refused");
    expect(await rows()).toEqual([]);
  });
});

describe("only for the attempt that is going on", () => {
  test.each<[string, Partial<Row>]>([
    ["another run", { run: 3 }],
    ["another attempt", { attempt: 2 }],
    ["a file that is read", { state: "ready" }],
    ["a file that failed", { state: "failed" }],
    ["an attempt with no end time", { endsAt: undefined }],
    ["an end time that is no number", { endsAt: Number.NaN }],
    ["an attempt that never ends", { endsAt: Number.POSITIVE_INFINITY }],
    ["a read nobody asked for", { askedBy: undefined }],
    ["another part", { part: "cover" }],
    ["a row that names no version", { versionId: undefined }],
  ])("no ticket for %s", async (_, row) => {
    const { versionId } = await video(row);
    await expectNone(make(versionId));
  });

  test.each(["captions", "cover"] as const)(
    "no ticket for %s that is read, while the video isn't",
    async (part) => {
      const made = await video();
      await setRow(made[part], { state: "ready" });
      await expectNone(make(made.versionId, { part }));
      expect(await make(made.versionId)).toHaveProperty("ticket");
    },
  );

  test("no ticket from the attempt's end time on", async () => {
    const { versionId } = await video({ endsAt: NOW + 1000 });
    vi.setSystemTime(NOW + 999);
    expect(await make(versionId)).toHaveProperty("ticket");
    vi.setSystemTime(NOW + 1000);
    expect(await make(versionId)).toBe("refused");
  });

  test("no ticket for a file with no row", async () => {
    const { versionId } = await video();
    await t.run(async (ctx) => {
      for (const { _id } of await ctx.db.query("onboardingFiles").collect()) {
        await ctx.db.delete(_id);
      }
    });
    await expectNone(make(versionId));
  });
});

describe("only for a file its resource still has", () => {
  test.each<[string, "file" | "captions" | "cover", Partial<Resource>]>([
    ["a replaced video", "file", { file: "newer" }],
    ["replaced captions", "captions", { captions: "newer" }],
    ["a removed cover", "cover", { cover: undefined }],
  ])("no ticket for %s", async (_, part, change) => {
    const { versionId, resourceId } = await video();
    await t.run((ctx) => ctx.db.patch(resourceId, change));
    await expectNone(make(versionId, { part }));
  });

  test("no ticket for a deleted resource", async () => {
    const { versionId, resourceId } = await video();
    await t.run((ctx) => ctx.db.delete(resourceId));
    await expectNone(make(versionId));
  });

  test("no ticket for a retired task's file, nor any use of one", async () => {
    const { versionId, taskId } = await video();
    const made = await make(versionId);
    await t.run((ctx) => ctx.db.patch(taskId, { active: false }));
    expect(await make(versionId)).toBe("refused");
    expect(await take(made)).toBeNull();
  });

  test("an older version with the same file still gets one", async () => {
    const { versionId, taskId, resourceId } = await video();
    await t.run(async (ctx) => {
      const old = await ctx.db.get(versionId);
      if (!old) throw new Error("No version");
      const { _id, _creationTime, ...same } = old;
      const currentVersion = await ctx.db.insert("onboardingVersions", {
        ...same,
        number: 2,
        title: "New name",
      });
      await ctx.db.patch(taskId, { currentVersion, title: "New name" });
      await ctx.db.patch(resourceId, { name: "New name" });
    });
    expect(await take(await make(versionId))).not.toBeNull();
  });

  test.each<[string, Partial<Doc<"onboardingVersions">>, Piece["part"]]>([
    ["a document's version", { bucket: "signing" }, "file"],
    ["a version of no resource", { resourceId: undefined }, "file"],
    ["a version with another file", { file: { key: "elsewhere" } }, "file"],
    ["captions the version doesn't have", { captions: undefined }, "captions"],
  ])("no ticket for %s", async (_, change, part) => {
    const { versionId } = await video();
    await t.run((ctx) => ctx.db.patch(versionId, change));
    await expectNone(make(versionId, { part }));
  });

  test("no ticket for a version that is gone", async () => {
    const { versionId } = await video();
    await t.run((ctx) => ctx.db.delete(versionId));
    await expectNone(make(versionId));
  });
});

describe("using a ticket", () => {
  test.each<[string, Partial<Row>]>([
    ["another run", { run: 3 }],
    ["another attempt", { attempt: 2 }],
    ["a file that is read", { state: "ready" }],
    ["a file that failed", { state: "failed" }],
    ["an attempt that ended", { endsAt: undefined }],
    ["an attempt whose time is over", { endsAt: NOW }],
  ])("gives nothing once the row has %s", async (_, change) => {
    const { versionId, file } = await video();
    const made = await make(versionId);
    await setRow(file, change);
    const before = await rows();
    expect(await take(made)).toBeNull();
    expect(await rows()).toEqual(before);
    // The ticket was still good: only the row stood in its way.
    await setRow(file, { state: "waiting", run: 2, attempt: 1, endsAt: ENDS });
    expect(await take(made)).toMatchObject({ key: file });
  });

  test.each(["file", "captions", "cover"] as const)(
    "gives nothing once the resource has another %s",
    async (part) => {
      const { versionId, resourceId } = await video();
      const made = await make(versionId, { part });
      await t.run((ctx) => ctx.db.patch(resourceId, { [part]: "newer" }));
      expect(await take(made)).toBeNull();
      expect(await rows()).toHaveLength(1);
    },
  );

  test("gives nothing once the resource is deleted", async () => {
    const { versionId, resourceId } = await video();
    const made = await make(versionId);
    await t.run((ctx) => ctx.db.delete(resourceId));
    expect(await take(made)).toBeNull();
  });
});

describe("when a ticket ends", () => {
  test.each([
    ["after a minute", ENDS, NOW + 60_000],
    ["with the attempt, when that is sooner", NOW + 5000, NOW + 5000],
  ])("%s", async (_, endsAt, end) => {
    const { versionId } = await video({ endsAt });
    const early = await make(versionId);
    expect((await rows())[0]?.endsAt).toBe(end);
    const late = await make(versionId);
    vi.setSystemTime(end - 1);
    expect(await take(early)).not.toBeNull();
    vi.setSystemTime((await rows())[0]?.endsAt ?? 0);
    expect(await take(late)).toBeNull();
  });
});

describe("how many are open at once", () => {
  /** Four, as many as can be open: two for each person. */
  async function fill() {
    const other = (await person(t, "developer")).id;
    const made: Awaited<ReturnType<typeof make>>[] = [];
    for (const by of [owner, other]) {
      for (let i = 0; i < 2; i++) {
        made.push(await make((await video({}, by)).versionId));
      }
    }
    expect(await rows()).toHaveLength(4);
    return made;
  }

  test("saving a ticket and deleting ended ones are internal", () => {
    for (const fn of [fileReads.saveTicket, fileReads.deleteEnded]) {
      expect(fn).toHaveProperty("isInternal", true);
    }
  });

  test("a third for the same person has to wait, for another it doesn't", async () => {
    const other = (await person(t, "developer")).id;
    const first = await make((await video()).versionId);
    await make((await video()).versionId);
    const next = await video();
    await expectNone(make(next.versionId), "busy");
    expect(await make((await video({}, other)).versionId)).toHaveProperty(
      "ticket",
    );
    // A used one makes room.
    await take(first);
    expect(await make(next.versionId)).toHaveProperty("ticket");
  });

  test("it counts who asked, not who made the video or its version", async () => {
    const other = (await person(t, "developer")).id;
    for (let i = 0; i < 2; i++) await make((await video()).versionId);
    // The owner made this one too.
    const next = await video({}, other);
    expect(await make(next.versionId)).toHaveProperty("ticket");
    // And this one the other made, but the owner asked.
    const last = await video();
    await t.run(async (ctx) => {
      await ctx.db.patch(last.resourceId, { createdBy: other });
      await ctx.db.patch(last.versionId, { createdBy: other });
    });
    await expectNone(make(last.versionId), "busy");
  });

  test("a fifth has to wait, whoever asks", async () => {
    const [first] = await fill();
    const third = (await person(t, "manager")).id;
    const { versionId } = await video({}, third);
    await expectNone(make(versionId), "busy");
    if (first) await take(first);
    expect(await make(versionId)).toHaveProperty("ticket");
  });

  test("an ended one makes room, also before it is deleted", async () => {
    await fill();
    const { versionId } = await video();
    const firstEnd = Math.min(...(await rows()).map((row) => row.endsAt));
    vi.setSystemTime(firstEnd - 1);
    await expectNone(make(versionId), "busy");
    vi.setSystemTime(firstEnd);
    expect(await make(versionId)).toHaveProperty("ticket");
    expect(await rows()).toHaveLength(5);
  });

  test("many at the same moment stay within it", async () => {
    const { versionId } = await video();
    const made = await Promise.all(
      Array.from({ length: 10 }, () => make(versionId)),
    );
    expect(made.filter((one) => one !== "busy")).toHaveLength(2);
  });
});

describe("deleting ended tickets", () => {
  const clean = () => t.mutation(internal.fileReads.deleteEnded, {});

  test("one that ended goes, an open one stays", async () => {
    const { versionId } = await video({ endsAt: NOW + 5000 });
    await make(versionId);
    const open = await video();
    await make(open.versionId);
    vi.setSystemTime(NOW + 4999);
    await clean();
    expect(await rows()).toHaveLength(2);
    vi.setSystemTime(NOW + 5000);
    await clean();
    expect((await rows()).map((row) => row.versionId)).toEqual([
      open.versionId,
    ]);
  });

  test("more than one page goes too", async () => {
    vi.useFakeTimers({ now: NOW });
    const { versionId } = await video();
    await t.run(async (ctx) => {
      for (let i = 0; i < 501; i++) {
        await ctx.db.insert("fileReadTickets", {
          hash: String(i),
          endsAt: NOW,
          versionId,
          part: "file",
          first: 0,
          last: 0,
          run: 2,
          attempt: 1,
        });
      }
    });
    await clean();
    expect(await rows()).toHaveLength(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await rows()).toEqual([]);
  });

  test("runs every hour", () => {
    expect(crons.crons["delete ended read tickets"]).toMatchObject({
      name: "fileReads:deleteEnded",
      schedule: { type: "hourly", minuteUTC: 15 },
    });
  });
});
