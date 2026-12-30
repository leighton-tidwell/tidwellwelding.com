import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  type QueryCtx,
} from "./_generated/server";
import { assertSessionId, limitUploadUrl } from "./rateLimits";

/** One-shot upload URL for a quote photo or CNC drawing. Rate limited per
 * session and globally, like every other public quote endpoint. */
export const generateUploadUrl = mutation({
  args: { sessionId: v.string() },
  returns: v.string(),
  handler: async (ctx, { sessionId }) => {
    assertSessionId(sessionId);
    await limitUploadUrl(ctx, sessionId);
    return await ctx.storage.generateUploadUrl();
  },
});

/** Size and content type the storage layer recorded for an upload. */
export const fileMeta = internalQuery({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    const doc = await ctx.db.system.get(storageId);
    return doc ? { size: doc.size, contentType: doc.contentType ?? "" } : null;
  },
});

/** Whether every one of these files was stored and no record holds one. */
export const allFree = internalQuery({
  args: { storageIds: v.array(v.id("_storage")) },
  returns: v.boolean(),
  handler: async (ctx, { storageIds }) => {
    const files = await storedFiles(ctx, storageIds);
    const inUse = await filesInUse(ctx, files);
    // `inUse` also names files of other recent requests.
    return (
      files.length === new Set(storageIds).size &&
      !files.some(({ _id }) => inUse.has(_id))
    );
  },
});

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PAGE = 200;

/** Drop uploads a quote refused so they do not sit in storage. The ids come
 * from the visitor's browser, so a file that is not a fresh upload, or that any
 * record already holds, stays. */
export const discardFiles = internalMutation({
  args: { storageIds: v.array(v.id("_storage")) },
  returns: v.null(),
  handler: async (ctx, { storageIds }) => {
    const since = Date.now() - HOUR_MS;
    const files = (await storedFiles(ctx, storageIds)).filter(
      (file) => file._creationTime >= since,
    );
    const inUse = await filesInUse(ctx, files);
    for (const { _id } of files) {
      if (!inUse.has(_id)) await ctx.storage.delete(_id);
    }
    return null;
  },
});

/** What storage knows about these files, oldest first, without those that are
 * gone. */
export async function storedFiles(ctx: QueryCtx, ids: Id<"_storage">[]) {
  const files = await Promise.all(
    [...new Set(ids)].map((id) => ctx.db.system.get(id)),
  );
  return files
    .filter((file) => file !== null)
    .sort((a, b) => a._creationTime - b._creationTime);
}

/** Which of these files, oldest first, a record points at. Read by index, so
 * the work does not grow with the records. */
export async function filesInUse(
  ctx: QueryCtx,
  files: { _id: Id<"_storage">; _creationTime: number }[],
): Promise<Set<Id<"_storage">>> {
  const inUse = new Set<Id<"_storage">>();
  const oldest = files[0];
  if (!oldest) return inUse;
  // A request is always saved after its files arrived.
  const requests = ctx.db
    .query("quoteRequests")
    .withIndex("by_createdAt", (q) =>
      q.gte("createdAt", oldest._creationTime - HOUR_MS),
    );
  for await (const row of requests) {
    for (const file of row.files ?? []) inUse.add(file.storageId);
  }
  for (const { _id } of files) {
    for (const table of ["shopQuotes", "invoices", "packingSlips"] as const) {
      const row = await ctx.db
        .query(table)
        .withIndex("by_pdf", (q) => q.eq("pdfStorageId", _id))
        .first();
      if (row) inUse.add(_id);
    }
    const paper = await ctx.db
      .query("onboardingVersions")
      .withIndex("by_file", (q) => q.eq("file.key", _id))
      .first();
    const signed = await ctx.db
      .query("signFiles")
      .withIndex("by_storage", (q) => q.eq("storageId", _id))
      .first();
    const draft = await ctx.db
      .query("signDrafts")
      .withIndex("by_storage", (q) => q.eq("storageId", _id))
      .first();
    if (paper || signed || draft) inUse.add(_id);
  }
  return inUse;
}

/** Delete files nothing points at a day after they arrived: a visitor sent
 * them and never finished the quote form. Runs daily (crons.ts), a page at a
 * time, over the last week and a day, so a few missed runs lose nothing. Pass
 * `after: 0` to go through every file there is. */
export const deleteAbandoned = internalMutation({
  args: { after: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { after = Date.now() - 8 * DAY_MS }) => {
    const files = await ctx.db.system
      .query("_storage")
      .withIndex("by_creation_time", (q) =>
        q.gt("_creationTime", after).lt("_creationTime", Date.now() - DAY_MS),
      )
      .take(PAGE);
    const inUse = await filesInUse(ctx, files);
    for (const file of files) {
      if (!inUse.has(file._id)) await ctx.storage.delete(file._id);
    }
    const last = files.at(-1);
    if (last && files.length === PAGE) {
      await ctx.scheduler.runAfter(0, internal.uploads.deleteAbandoned, {
        after: last._creationTime,
      });
    }
    return null;
  },
});
