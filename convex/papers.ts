import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { action, internalMutation } from "./lib/server";
import { FILE_CHANGED, requirePaper } from "./lib/signing";

/** How often one person can open a document, whichever one and in whichever
 * session. */
const OPENS = { kind: "fixed window", rate: 30, period: 15 * MINUTE } as const;
/** The same, over a whole day. */
const DAILY_OPENS = {
  kind: "fixed window",
  rate: 100,
  period: 24 * HOUR,
} as const;
/** The biggest file `open` gives. Convex refuses an answer over 16 MiB, and by
 * then the row would be there for a file nobody can get. */
const MAX_BYTES = 15 * 1024 * 1024;
const limiter = new RateLimiter(components.rateLimiter, {
  openPaper: OPENS,
  openPaperDaily: DAILY_OPENS,
});

const paper = v.object({
  title: v.string(),
  act: v.union(v.literal("received"), v.literal("agreed")),
  statement: v.string(),
  editionLabel: v.string(),
  pages: v.number(),
  sha256: v.string(),
});
const paperWithFile = paper.extend({ file: v.bytes() });

const args = {
  token: v.string(),
  assignmentId: v.id("onboardingAssignments"),
};

/**
 * Gives the caller the document they have to sign, as the file itself. There is
 * never a link to it, and nothing sent back says where it is stored. It has to
 * keep working for a locked person, and while signing is off.
 *
 * The file is read and compared with the size and SHA-256 saved for this version
 * each time. The release is saved before the file leaves the server, so nobody
 * has it without a row. A row can be there without the file having arrived.
 */
export const open = action({
  args,
  returns: paperWithFile,
  handler: async (ctx, asked): Promise<Infer<typeof paperWithFile>> => {
    const storageId = await ctx.runMutation(internal.papers.find, asked);
    const stored = await ctx.storage.get(storageId);
    if (!stored) throw new ConvexError(FILE_CHANGED);
    const file = await stored.arrayBuffer();
    const released = await ctx.runMutation(internal.papers.release, {
      ...asked,
      sha256: await sha256Hex(file),
      bytes: file.byteLength,
    });
    return { ...released, file };
  },
});

/** Checks that the caller may open it, counts it, and says where the file is,
 * once its size in storage is the one saved for this version. Only for `open`.
 * A refusal counts for neither limit: throwing undoes both. */
export const find = internalMutation({
  args,
  returns: v.id("_storage"),
  handler: async (ctx, { token, assignmentId }): Promise<Id<"_storage">> => {
    const { version, session } = await requirePaper(ctx, token, assignmentId);
    // The day first: with both used up, 15 minutes would be too short a wait.
    for (const [limit, wait] of [
      ["openPaperDaily", "24 hours"],
      ["openPaper", "15 minutes"],
    ] as const) {
      const { ok } = await limiter.limit(ctx, limit, { key: session.userId });
      if (!ok) {
        throw new ConvexError(
          `You have opened documents too many times. Try again in ${wait}.`,
        );
      }
    }
    const { key, bytes } = version.file;
    if (bytes > MAX_BYTES) {
      throw new ConvexError(
        "This document is too big to open here. Tell the office.",
      );
    }
    const storageId = ctx.db.system.normalizeId("_storage", key);
    // Another spelling of the ID finds the file too, but the cleanup in
    // uploads.ts wouldn't know that it is in use.
    if (storageId !== key) throw new ConvexError(FILE_CHANGED);
    const stored = await ctx.db.system.get("_storage", storageId);
    if (stored?.size !== bytes) throw new ConvexError(FILE_CHANGED);
    return storageId;
  },
});

/** Checks everything again, now with what was read from storage, and saves the
 * release. Only for `open`, just before it hands over the file. */
export const release = internalMutation({
  args: { ...args, sha256: v.string(), bytes: v.number() },
  returns: paper,
  handler: async (
    ctx,
    { token, assignmentId, sha256, bytes },
  ): Promise<Infer<typeof paper>> => {
    const { session, assignment, version, signVersion } = await requirePaper(
      ctx,
      token,
      assignmentId,
    );
    const { file, title } = version;
    if (sha256 !== file.sha256 || bytes !== file.bytes) {
      throw new ConvexError(FILE_CHANGED);
    }
    await ctx.db.insert("signOpens", {
      userId: assignment.userId,
      assignmentId,
      versionId: version._id,
      sessionId: session._id,
      releasedAt: Date.now(),
    });
    const { act, statement, editionLabel, pages } = signVersion;
    return { title, act, statement, editionLabel, pages, sha256 };
  },
});
