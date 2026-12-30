import type { PaginationOptions } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { QueryCtx } from "./_generated/server";
import { internalMutation } from "./lib/server";
import { type FileFacts, storedState } from "./lib/storedFile";
import { isCopyLate } from "./signedCopies";

/** How many rows one step looks at. */
export const PAGE = 100;

/** What one step looked at. `null` is a row whose document isn't there. */
type Step = {
  files: (FileFacts | null)[];
  late?: number;
  isDone: boolean;
  continueCursor: string;
};
type Read = (ctx: QueryCtx, page: PaginationOptions) => Promise<Step>;

/** Every document to sign, also one that was withdrawn. */
const documents: Read = async (ctx, options) => {
  const { page, ...rest } = await ctx.db
    .query("onboardingVersions")
    .paginate(options);
  const toSign = page.filter(({ bucket }) => bucket === "signing");
  return { ...rest, files: toSign.map(({ file }) => file) };
};

/** Every signature: the document it is on, by the SHA-256 the signature itself
 * keeps, and whether its copy is late. */
const signatures: Read = async (ctx, options) => {
  const { page, ...rest } = await ctx.db.query("signRecords").paginate(options);
  const now = Date.now();
  let late = 0;
  const files: Step["files"] = [];
  for (const { _id, versionId, sha256, signedAt } of page) {
    const version = await ctx.db.get(versionId);
    files.push(version && { ...version.file, sha256 });
    const copy = await ctx.db
      .query("signFiles")
      .withIndex("by_record", (q) => q.eq("recordId", _id))
      .first();
    // From the copy's own row, so a signature without a job counts too.
    const wait = { queuedAt: signedAt, doneAt: copy?.madeAt };
    if (isCopyLate(wait, now)) late += 1;
  }
  return { ...rest, files, late };
};

/** Every finished copy. */
const copies: Read = async (ctx, options) => {
  const { page, ...rest } = await ctx.db.query("signFiles").paginate(options);
  const files = page.map(({ storageId, bytes, sha256 }) => ({
    ...{ key: storageId, bytes, sha256 },
  }));
  return { ...rest, files };
};

const READ = { documents, signatures, copies };
/** What comes after each part. After the last one the check is finished. */
const NEXT = {
  documents: "signatures",
  signatures: "copies",
  copies: undefined,
} as const;

/** Every day, starts a check of every file that signing depends on. It takes over
 * from an earlier one that is still going or stopped halfway. */
export const start = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const none = { checked: 0, missing: 0, changed: 0 };
    const checkId = await ctx.db.insert("signedFileChecks", {
      ...{ startedAt: Date.now(), lateCopies: 0 },
      ...{ documents: none, signatures: none, copies: none },
    });
    await ctx.scheduler.runAfter(0, internal.signedFileCheck.step, {
      ...{ checkId, part: "documents", cursor: null },
    });
    return null;
  },
});

/** Looks at one page of one part, adds up what it found and plans the next, which
 * keeps the place. A step that fails plans none, so its check never gets a
 * `finishedAt`. Only the newest check goes on, so two never run side by side, and
 * a finished one never counts a page again. */
export const step = internalMutation({
  args: {
    checkId: v.id("signedFileChecks"),
    part: v.union(
      v.literal("documents"),
      v.literal("signatures"),
      v.literal("copies"),
    ),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { checkId, part, cursor }) => {
    const check = await ctx.db.query("signedFileChecks").order("desc").first();
    if (check?._id !== checkId || check.finishedAt) return null;
    const read = await READ[part](ctx, { numItems: PAGE, cursor });
    const count = { ...check[part] };
    for (const file of read.files) {
      const state = file ? await storedState(ctx, file) : "missing";
      count.checked += 1;
      if (state !== "fine") count[state] += 1;
    }
    const next = read.isDone ? NEXT[part] : part;
    await ctx.db.patch(checkId, {
      [part]: count,
      lateCopies: check.lateCopies + (read.late ?? 0),
      ...(next ? {} : { finishedAt: Date.now() }),
    });
    if (next) {
      await ctx.scheduler.runAfter(0, internal.signedFileCheck.step, {
        ...{ checkId, part: next },
        cursor: read.isDone ? null : read.continueCursor,
      });
    }
    return null;
  },
});
