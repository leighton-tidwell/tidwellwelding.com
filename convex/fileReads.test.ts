import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { rowOf } from "./lib/fileAttempts";
import { person, setup, type T } from "./testing.setup";

const NOW = 1_800_000_000_000;
const TICKET = "0123456789abcdef".repeat(4);

let t: T;
let version: Omit<Doc<"onboardingVersions">, "_id" | "_creationTime">;

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  t = setup();
  const { id: createdBy } = await person(t, "owner");
  const keys = {
    file: "video-key",
    captions: "captions-key",
    cover: "cover-key",
  };
  const resourceId = await t.run((ctx) =>
    ctx.db.insert("resources", {
      ...{ kind: "video", name: "Grinder safety", topic: "Other", ...keys },
      ...{ roles: [], people: [], createdBy, updatedAt: NOW },
    }),
  );
  const taskId = await t.run((ctx) =>
    ctx.db.insert("onboardingTasks", {
      kind: "video",
      title: "Grinder safety",
      active: true,
      createdBy,
      updatedAt: NOW,
    }),
  );
  const file = (key: string) => ({ key, sha256: "00", bytes: 100 });
  version = {
    taskId,
    number: 1,
    title: "Grinder safety",
    bucket: "resources",
    file: file(keys.file),
    captions: file(keys.captions),
    cover: file(keys.cover),
    resourceId,
    createdBy,
    createdAt: NOW,
  };
  await t.run(async (ctx) => {
    for (const key of Object.values(keys)) {
      await ctx.db.insert("onboardingFiles", {
        ...{ key, state: "waiting", run: 1, attempt: 1 },
        ...{ endsAt: NOW + 5 * 60_000, askedBy: createdBy },
      });
    }
  });
});
afterEach(() => {
  vi.useRealTimers();
});

type Row = Doc<"fileReadTickets">;

/** Saves a ticket's row, for a version of its own if it names none. */
async function give(
  row: Partial<Row> = {},
  of: Partial<typeof version> = {},
  ticket = TICKET,
) {
  const hash = await sha256Hex(ticket);
  return await t.run(async (ctx) => {
    const versionId =
      row.versionId ??
      (await ctx.db.insert("onboardingVersions", { ...version, ...of }));
    for (const part of ["file", "captions", "cover"] as const) {
      const row = await rowOf(ctx, version[part]?.key ?? "");
      if (row) await ctx.db.patch(row._id, { versionId, part });
    }
    await ctx.db.insert("fileReadTickets", {
      hash,
      endsAt: NOW + 60_000,
      versionId,
      part: "file",
      first: 10,
      last: 19,
      etag: "e1",
      run: 1,
      attempt: 1,
      ...row,
    });
    return versionId;
  });
}
const take = (ticket = TICKET) =>
  t.mutation(api.fileReads.takeReadTicket, { ticket });
const rows = () => t.run((ctx) => ctx.db.query("fileReadTickets").collect());

test("a ticket gives its piece once", async () => {
  const versionId = await give();
  await give({ versionId }, {}, "f".repeat(64));

  expect(await take()).toEqual({
    key: "video-key",
    first: 10,
    last: 19,
    etag: "e1",
  });
  expect(await take()).toBeNull();
  // The other ticket is still good.
  expect(await rows()).toHaveLength(1);
});

test("two at the same moment get one piece", async () => {
  await give();
  const both = await Promise.all([take(), take()]);
  expect(both.filter((piece) => piece !== null)).toHaveLength(1);
});

test.each([
  ["file", "video-key"],
  ["captions", "captions-key"],
  ["cover", "cover-key"],
] as const)("a ticket for the %s reads that part", async (part, key) => {
  await give({ part, etag: undefined, first: 0, last: 0 });
  expect(await take()).toEqual({ key, first: 0, last: 0 });
});

test.each([
  ["good until", -1],
  ["no good from", 0],
])("a ticket is %s its end time", async (_, late) => {
  await give();
  const before = await rows();
  vi.setSystemTime(NOW + 60_000 + late);
  const piece = await take();
  expect(piece !== null).toBe(late < 0);
  expect(await rows()).toEqual(late < 0 ? [] : before);
});

test.each<[string, Partial<Row>, Partial<Doc<"onboardingVersions">>]>([
  ["a part the version doesn't have", { part: "cover" }, { cover: undefined }],
  ["a document's version", {}, { bucket: "signing" }],
  ["a version of no resource", {}, { resourceId: undefined }],
])("%s gives nothing and changes nothing", async (_, row, of) => {
  await give(row, of);
  const before = await rows();
  expect(await take()).toBeNull();
  expect(await rows()).toEqual(before);
});

test("a version that is gone gives nothing and changes nothing", async () => {
  const versionId = await give();
  await t.run((ctx) => ctx.db.delete(versionId));
  const before = await rows();
  expect(await take()).toBeNull();
  expect(await rows()).toEqual(before);
});

test("an unknown ticket gives nothing", async () => {
  await give();
  expect(await take("f".repeat(64))).toBeNull();
  expect(await rows()).toHaveLength(1);
});

test.each([
  ["nothing", ""],
  ["capitals", TICKET.toUpperCase()],
  ["one too few", TICKET.slice(1)],
  ["one too many", `${TICKET}0`],
  ["a line end", `${TICKET}\n`],
  ["another letter", `g${TICKET.slice(1)}`],
  ["very long", "a".repeat(100_000)],
])("a ticket of the wrong form is never looked up: %s", async (_, ticket) => {
  // Its row is there, so a lookup would find it.
  await give({}, {}, ticket);
  expect(await take(ticket)).toBeNull();
  expect(await rows()).toHaveLength(1);
});
