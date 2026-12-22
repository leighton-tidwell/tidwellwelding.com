import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  mutation,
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

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PAGE = 200;

/** Drop uploads a quote refused so they do not sit in storage. The ids come
 * from the visitor's browser, so a file that is not a fresh upload, or that a
 * request already holds, stays. */
export const discardFiles = internalMutation({
  args: { storageIds: v.array(v.id("_storage")) },
  returns: v.null(),
  handler: async (ctx, { storageIds }) => {
    const since = Date.now() - HOUR_MS;
    const recent = await ctx.db
      .query("quoteRequests")
      .withIndex("by_createdAt", (q) => q.gte("createdAt", since))
      .collect();
    const held = new Set(
      recent.flatMap((row) => (row.files ?? []).map((f) => f.storageId)),
    );
    for (const id of new Set(storageIds)) {
      const file = await ctx.db.system.get(id);
      if (file && file._creationTime >= since && !held.has(id)) {
        await ctx.storage.delete(id);
      }
    }
    return null;
  },
});

/** Every file a record points at. */
async function filesInUse(ctx: MutationCtx): Promise<Set<Id<"_storage">>> {
  const inUse = new Set<Id<"_storage">>();
  for await (const row of ctx.db.query("quoteRequests")) {
    for (const file of row.files ?? []) inUse.add(file.storageId);
  }
  for (const table of ["shopQuotes", "invoices", "packingSlips"] as const) {
    for await (const row of ctx.db.query(table)) {
      if (row.pdfStorageId) inUse.add(row.pdfStorageId);
    }
  }
  return inUse;
}

/** Delete files nothing points at a day after they arrived: a visitor sent
 * them and never finished the quote form. Runs daily (crons.ts), a page at a
 * time. */
export const deleteAbandoned = internalMutation({
  args: { after: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { after = 0 }) => {
    const files = await ctx.db.system
      .query("_storage")
      .withIndex("by_creation_time", (q) =>
        q.gt("_creationTime", after).lt("_creationTime", Date.now() - DAY_MS),
      )
      .take(PAGE);
    const inUse = files.length ? await filesInUse(ctx) : new Set();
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
