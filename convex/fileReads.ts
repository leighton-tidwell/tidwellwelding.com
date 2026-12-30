import { v } from "convex/values";
import { sha256Hex } from "./auth";
import { mutation } from "./lib/server";

/** Gives the piece of a file that a ticket is for, and uses the ticket up. The
 * site calls this (src/app/admin/resources/read). Every refusal is the same
 * null. */
export const takeReadTicket = mutation({
  args: { ticket: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      key: v.string(),
      first: v.number(),
      last: v.number(),
      etag: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, { ticket }) => {
    if (!/^[\da-f]{64}$/.test(ticket)) return null;
    const hash = await sha256Hex(ticket);
    const row = await ctx.db
      .query("fileReadTickets")
      .withIndex("by_hash", (q) => q.eq("hash", hash))
      .unique();
    if (!row || Date.now() >= row.endsAt) return null;
    const version = await ctx.db.get(row.versionId);
    const file = version?.bucket === "resources" && version[row.part];
    if (!file) return null;
    await ctx.db.delete(row._id);
    return { key: file.key, first: row.first, last: row.last, etag: row.etag };
  },
});
