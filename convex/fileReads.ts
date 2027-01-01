import { v } from "convex/values";
import { internal } from "./_generated/api";
import { sha256Hex } from "./auth";
import { goingOn, hasRoom, MOST_AT_ONCE, mayBeRead } from "./lib/fileAttempts";
import { filePart } from "./lib/onboarding";
import { READ_BYTES } from "./lib/resources";
import { internalMutation, mutation } from "./lib/server";

/** The longest a ticket is good for. */
const TICKET_MS = 60_000;
/** The most rows one `deleteEnded` looks at. */
const PAGE = 500;

/** Gives the piece of a file that a ticket is for, and uses the ticket up. The
 * ticket's attempt has to be the one going on, and the file still has to be one that
 * may be read (`mayBeRead`). The site calls this (src/app/admin/resources/read).
 * Every refusal is the same null. */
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
    const going = await goingOn(ctx, row);
    if (!going || !(await mayBeRead(ctx, going.version, row.part))) {
      return null;
    }
    await ctx.db.delete(row._id);
    const { first, last, etag } = row;
    return { key: going.file.key, first, last, etag };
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
    const { hash, part, first, last, etag } = ticket;
    if (!/^[\da-f]{64}$/.test(hash) || !mayRead(first, last, etag)) {
      return "refused";
    }
    const going = await goingOn(ctx, ticket);
    // Who asked is on the file's row. A read that nobody asked for gets no ticket.
    const askedBy = going?.file.askedBy;
    if (!askedBy || !(await mayBeRead(ctx, going.version, part))) {
      return "refused";
    }

    const now = Date.now();
    const open = await ctx.db
      .query("fileReadTickets")
      .withIndex("by_end", (q) => q.gt("endsAt", now))
      .take(MOST_AT_ONCE.all);
    const askers = open.map((one) => one.askedBy);
    if (!hasRoom(askers, askedBy)) return "busy";

    const endsAt = Math.min(now + TICKET_MS, Number(going.file.endsAt));
    await ctx.db.insert("fileReadTickets", { ...ticket, askedBy, endsAt });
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
