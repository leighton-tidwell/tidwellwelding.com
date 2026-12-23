import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, type T } from "./testing.setup";

const HOUR = 3_600_000;

let t: T;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  t = setup();
});
afterEach(() => {
  vi.useRealTimers();
});

const store = () => t.run((ctx) => ctx.storage.store(new Blob(["x"])));
const stored = () =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_storage").collect()).map((f) => f._id),
  );
const request = (storageId: Id<"_storage">) =>
  t.run((ctx) =>
    ctx.db.insert("quoteRequests", {
      requestId: "Q-26-1001",
      name: "Dana Whitfield",
      phone: "555-0101",
      job: { type: "Repair", desc: "Dock rail" },
      slot: "Morning",
      status: "new",
      createdAt: Date.now(),
      files: [{ storageId, name: "a.jpg", contentType: "", size: 1 }],
    }),
  );

test("a visitor can only have their own fresh uploads thrown away", async () => {
  const old = await store();
  vi.setSystemTime(Date.now() + 2 * HOUR);
  const held = await store();
  await request(held);
  const fresh = await store();
  await t.mutation(internal.uploads.discardFiles, {
    storageIds: [old, held, fresh],
  });
  expect(await stored()).toEqual([old, held]);
});

test("a day-old file goes unless a record points at it", async () => {
  await store();
  const held = await store();
  await request(held);
  vi.setSystemTime(Date.now() + 25 * HOUR);
  const fresh = await store();
  await t.mutation(internal.uploads.deleteAbandoned, {});
  expect(await stored()).toEqual([held, fresh]);
});

test("the daily run looks back a week, and a full run looks at every file", async () => {
  await store();
  const pdf = await store();
  await t.run(async (ctx) => {
    const customerId = await ctx.db.insert("customers", {
      kind: "company",
      name: "Ruiz Landscaping",
      status: "active",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await ctx.db.insert("packingSlips", {
      number: "PS-1",
      customerId,
      shipToName: "Ruiz Landscaping",
      lineItems: [],
      shippedAt: Date.now(),
      pdfStorageId: pdf,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });
  vi.setSystemTime(Date.now() + 9 * 24 * HOUR);
  await t.mutation(internal.uploads.deleteAbandoned, {});
  expect(await stored()).toHaveLength(2);
  await t.mutation(internal.uploads.deleteAbandoned, { after: 0 });
  expect(await stored()).toEqual([pdf]);
});

test("the files of a resource are never taken for abandoned ones", async () => {
  const [file, captions, cover] = [await store(), await store(), await store()];
  await t.run(async (ctx) => {
    const createdBy = await ctx.db.insert("adminUsers", {
      email: "hr@example.com",
      createdAt: Date.now(),
    });
    await ctx.db.insert("resources", {
      kind: "video",
      name: "How do I clock in?",
      topic: "Time clock",
      file,
      captions,
      cover,
      roles: [],
      people: [],
      createdBy,
      updatedAt: Date.now(),
    });
  });
  vi.setSystemTime(Date.now() + 25 * HOUR);
  await t.mutation(internal.uploads.deleteAbandoned, {});
  expect(await stored()).toEqual([file, captions, cover]);
});
