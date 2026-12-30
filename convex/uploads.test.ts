import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { setup, type T } from "./testing.setup";
import { testPaper } from "./testPaper.setup";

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

test("a paper and a finished file stay, however old, and an abandoned upload goes", async () => {
  const paper = await store();
  const finished = await store();
  await store();
  await t.run(async (ctx) => {
    const createdBy = await ctx.db.insert("adminUsers", {
      email: "owner@example.com",
      role: "owner",
      createdAt: Date.now(),
    });
    const by = { createdBy, title: "Example paper" };
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ ...by, kind: "sign", active: true, updatedAt: Date.now() },
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...{ ...by, taskId, number: 1, bucket: "signing" },
      file: { key: paper, sha256: "a".repeat(64), bytes: 1 },
      createdAt: Date.now(),
    });
    const user = { userId: createdBy, versionId };
    const assignmentId = await ctx.db.insert("onboardingAssignments", {
      ...{ ...user, taskId, kind: "sign", order: 0, state: "open" },
      ...{ assignedBy: createdBy, assignedAt: Date.now() },
    });
    const sessionId = await ctx.db.insert("adminSessions", {
      ...{ userId: createdBy, tokenHash: "b".repeat(64) },
      ...{ createdAt: Date.now(), expiresAt: Date.now() + HOUR },
    });
    const recordId = await ctx.db.insert("signRecords", {
      ...{ ...user, assignmentId, sessionId, schemaVersion: 1 },
      ...{ signedAt: Date.now(), releasedAt: Date.now() },
      ...{ passwordCheckedAt: Date.now(), passwordSetAt: Date.now() },
      ...{ sessionStartedAt: Date.now(), passwordSetFrom: null },
      ...{ accountEmail: "owner@example.com", typedName: "Wanda Example" },
      ...{ sha256: "a".repeat(64), act: "received", statement: "Received." },
      ...{ consentVersion: "v1", consentWording: "TEST", linkSent: null },
      ...{ earlierPasswordOnRecord: false, nameDiffers: true },
      nameChanged: false,
    });
    await ctx.db.insert("signFiles", {
      ...{ recordId, storageId: finished, sha256: "c".repeat(64), bytes: 1 },
      madeAt: Date.now(),
    });
  });
  // Still fresh, so only its row protects each of them here.
  const storageIds = [paper, finished];
  await t.mutation(internal.uploads.discardFiles, { storageIds });
  expect(await stored()).toHaveLength(3);
  vi.setSystemTime(Date.now() + 7 * 24 * HOUR);
  await t.mutation(internal.uploads.deleteAbandoned, {});
  expect(await stored()).toEqual([paper, finished]);
  await t.mutation(internal.uploads.deleteAbandoned, { after: 0 });
  expect(await stored()).toEqual([paper, finished]);
});

/** A paper that was loaded, as its two rows: the file and the draft. */
const loadDraft = async () => {
  const file = testPaper("one", 2);
  const sha256 = await sha256Hex(file.buffer);
  return await t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("adminUsers", {
      ...{ email: "owner@example.com", role: "owner", createdAt: Date.now() },
    });
    const storageId = await ctx.storage.store(new Blob([file]));
    await ctx.db.insert("signDrafts", {
      ...{ storageId, sha256, bytes: file.byteLength, pages: 2 },
      ...{ ownerId, loadedAt: Date.now() },
    });
    return storageId;
  });
};

test("a draft's file stays, however old, and a file next to it goes", async () => {
  const draft = await loadDraft();
  const loose = await store();
  // Still fresh, so only its row protects it here.
  const storageIds = [draft, loose];
  await t.mutation(internal.uploads.discardFiles, { storageIds });
  expect(await stored()).toEqual([draft]);
  await store();
  vi.setSystemTime(Date.now() + 7 * 24 * HOUR);
  await t.mutation(internal.uploads.deleteAbandoned, {});
  expect(await stored()).toEqual([draft]);
  vi.setSystemTime(Date.now() + 60 * 24 * HOUR);
  await store();
  vi.setSystemTime(Date.now() + 25 * HOUR);
  await t.mutation(internal.uploads.deleteAbandoned, { after: 0 });
  expect(await stored()).toEqual([draft]);
});

test("a cleanup right before or right after a load leaves the draft's file", async () => {
  await store();
  vi.setSystemTime(Date.now() + 25 * HOUR);
  await t.mutation(internal.uploads.deleteAbandoned, { after: 0 });
  expect(await stored()).toEqual([]);
  const draft = await loadDraft();
  await t.mutation(internal.uploads.deleteAbandoned, { after: 0 });
  const storageIds = [draft];
  await t.mutation(internal.uploads.discardFiles, { storageIds });
  expect(await stored()).toEqual([draft]);
  vi.setSystemTime(Date.now() + 25 * HOUR);
  await t.mutation(internal.uploads.deleteAbandoned, { after: 0 });
  expect(await stored()).toEqual([draft]);
});
