import { v } from "convex/values";
import { internal } from "./_generated/api";
import { sha256Hex } from "./auth";
import { filePart } from "./lib/onboarding";
import { rowOf } from "./lib/onboardingFiles";
import { READ_BYTES } from "./lib/resources";
import { internalMutation, mutation } from "./lib/server";

/** The longest a ticket is good for. */
const TICKET_MS = 60_000;
/** The most tickets open at once: in all, and for the videos of one person. */
const MOST_OPEN = { all: 4, person: 2 } as const;
/** The most rows one `deleteEnded` looks at. */
const PAGE = 500;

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

/**
 * Saves a ticket for one piece, by its hash. Only `makeTicket` in
 * lib/fileTickets.ts calls it. "refused" is for good: the run or attempt isn't
 * the one going on, or the piece may not be read. "busy" is only for now: too
 * many are open.
 */
export const saveTicket = internalMutation({
  args: {
    hash: v.string(),
    versionId: v.id("onboardingVersions"),
    part: filePart,
    first: v.number(),
    last: v.number(),
    etag: v.optional(v.string()),
    run: v.number(),
    attempt: v.number(),
  },
  returns: v.union(v.literal("saved"), v.literal("busy"), v.literal("refused")),
  handler: async (ctx, ticket) => {
    const { hash, versionId, part, first, last, etag, run, attempt } = ticket;
    if (!/^[\da-f]{64}$/.test(hash) || !mayRead(first, last, etag)) {
      return "refused";
    }
    const version = await ctx.db.get(versionId);
    const file = version?.bucket === "resources" && version[part];
    if (!file || !version.resourceId) return "refused";
    // A file that was replaced or deleted gets no ticket.
    const resource = await ctx.db.get(version.resourceId);
    if (resource?.[part] !== file.key) return "refused";

    const now = Date.now();
    const row = await rowOf(ctx, file.key);
    if (
      row?.state !== "waiting" ||
      row.run !== run ||
      row.attempt !== attempt ||
      // Without an end time, or one that is no number, it isn't going on.
      !(Number.isFinite(row.endsAt) && now < Number(row.endsAt))
    ) {
      return "refused";
    }

    const open = await ctx.db
      .query("fileReadTickets")
      .withIndex("by_end", (q) => q.gt("endsAt", now))
      .take(MOST_OPEN.all);
    if (open.length >= MOST_OPEN.all) return "busy";
    const versions = await Promise.all(
      open.map((o) => ctx.db.get(o.versionId)),
    );
    const theirs = versions.filter((o) => o?.createdBy === version.createdBy);
    if (theirs.length >= MOST_OPEN.person) return "busy";

    const endsAt = Math.min(now + TICKET_MS, Number(row.endsAt));
    await ctx.db.insert("fileReadTickets", { ...ticket, endsAt });
    return "saved";
  },
});

/** The first byte of a file tells its etag. Every other piece has to name it,
 * without the quotes around it that a header has. */
const mayRead = (first: number, last: number, etag: string | undefined) =>
  Number.isSafeInteger(first) &&
  Number.isSafeInteger(last) &&
  first >= 0 &&
  last >= first &&
  last - first < READ_BYTES &&
  (etag === undefined ? last === 0 : /^[^"]+$/.test(etag));

/** Deletes tickets that ended without being used. Runs every hour (crons.ts), a
 * page at a time. */
export const deleteEnded = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const ended = await ctx.db
      .query("fileReadTickets")
      .withIndex("by_end", (q) => q.lte("endsAt", Date.now()))
      .take(PAGE);
    for (const { _id } of ended) await ctx.db.delete(_id);
    if (ended.length === PAGE) {
      await ctx.scheduler.runAfter(0, internal.fileReads.deleteEnded, {});
    }
    return null;
  },
});
