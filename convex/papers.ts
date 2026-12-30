import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import {
  FIELDS,
  type FieldName,
  fingerprint,
} from "../src/lib/signed-pdf/page-texts";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import type { PinnedFile } from "./lib/onboardingCatalog";
import {
  type ActionCtx,
  action,
  internalMutation,
  type MutationCtx,
} from "./lib/server";
import {
  FILE_CHANGED,
  prepareSignature,
  requireOnPages,
  requirePaper,
} from "./lib/signing";

/** How often one person can open a document, whichever one and in whichever
 * session. */
const OPENS = { kind: "fixed window", rate: 30, period: 15 * MINUTE } as const;
/** The same, over a whole day. */
const DAILY_OPENS = {
  kind: "fixed window",
  rate: 100,
  period: 24 * HOUR,
} as const;
/** How often one person can try to sign, whichever document and in whichever
 * session. */
const SIGNS = { kind: "fixed window", rate: 20, period: 15 * MINUTE } as const;
/** The biggest file `open` gives. Convex refuses an answer over 16 MiB, and by
 * then the row would be there for a file nobody can get. */
const MAX_BYTES = 15 * 1024 * 1024;
const limiter = new RateLimiter(components.rateLimiter, {
  openPaper: OPENS,
  openPaperDaily: DAILY_OPENS,
  signPaper: SIGNS,
});

const paper = v.object({
  title: v.string(),
  act: v.union(v.literal("received"), v.literal("agreed")),
  statement: v.string(),
  editionLabel: v.string(),
  // In milliseconds. Its day in UTC is the date printed on the document.
  editionDate: v.number(),
  pages: v.number(),
  sha256: v.string(),
  // As saved for this release, so the screen shows what the signature page prints.
  releasedAt: v.number(),
});
const paperWithFile = paper.extend({ file: v.bytes() });

const args = {
  token: v.string(),
  assignmentId: v.id("onboardingAssignments"),
};

const toSign = {
  ...args,
  typedName: v.string(),
  shownSha256: v.string(),
  consentVersion: v.string(),
  consentSha256: v.string(),
  act: v.string(),
  statementSha256: v.string(),
};
const signed = v.object({ signedAt: v.number() });
const signedCopy = v.union(
  v.object({
    state: v.literal("ready"),
    fileName: v.string(),
    file: v.bytes(),
  }),
  v.object({ state: v.literal("making") }),
);
const FIELD_NAMES = Object.keys(FIELDS) as FieldName[];
const prepared = v.object({
  storageId: v.id("_storage"),
  sha256: v.string(),
  bytes: v.number(),
  texts: v.object({
    layoutVersion: v.number(),
    fields: v.array(
      v.object({
        name: v.union(...FIELD_NAMES.map((name) => v.literal(name))),
        label: v.string(),
        text: v.string(),
      }),
    ),
  }),
});

/** The file as it is in storage now, with its size and SHA-256 worked out here. */
async function readStored(
  ctx: Pick<ActionCtx, "storage">,
  storageId: Id<"_storage">,
) {
  const stored = await ctx.storage.get(storageId);
  if (!stored) throw new ConvexError(FILE_CHANGED);
  const file = await stored.arrayBuffer();
  return { file, sha256: await sha256Hex(file), bytes: file.byteLength };
}

/** Where the file is, once its size in storage is the one saved for the version.
 * Nothing has read it by then. */
async function requireStored(
  ctx: MutationCtx,
  { key, bytes }: PinnedFile,
): Promise<Id<"_storage">> {
  const storageId = ctx.db.system.normalizeId("_storage", key);
  // Another spelling of the ID finds the file too, but the cleanup in
  // uploads.ts wouldn't know that it is in use.
  if (storageId !== key) throw new ConvexError(FILE_CHANGED);
  const stored = await ctx.db.system.get("_storage", storageId);
  if (stored?.size !== bytes) throw new ConvexError(FILE_CHANGED);
  return storageId;
}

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
    const { file, ...found } = await readStored(ctx, storageId);
    const released = await ctx.runMutation(internal.papers.release, {
      ...asked,
      ...found,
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
      ["openPaperDaily", "later"],
      ["openPaper", "in 15 minutes"],
    ] as const) {
      const { ok } = await limiter.limit(ctx, limit, { key: session.userId });
      if (!ok) {
        throw new ConvexError(
          `You have opened documents too many times. Try again ${wait}.`,
        );
      }
    }
    if (version.file.bytes > MAX_BYTES) {
      throw new ConvexError(
        "This document is too big to open here. Tell the office.",
      );
    }
    return await requireStored(ctx, version.file);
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
    const releasedAt = Date.now();
    await ctx.db.insert("signOpens", {
      userId: assignment.userId,
      assignmentId,
      versionId: version._id,
      sessionId: session._id,
      releasedAt,
    });
    const { act, statement, editionLabel, editionDate, pages } = signVersion;
    return {
      title,
      act,
      statement,
      editionLabel,
      editionDate,
      pages,
      sha256,
      releasedAt,
    };
  },
});

/**
 * Signs the caller's own document, once. Signing again gives the time of the first
 * signature. Works for a locked person, and is refused while signing is off.
 *
 * `prepare` checks all it can before the file is read, and counts the try. Then the
 * stored file and the page's texts are checked here, because only an action can
 * read a file. `recordSignature` checks everything again and alone decides, so
 * nothing found here has to stay true.
 *
 * Only our own sentences get out. Any other error may come after the signature was
 * saved, so its sentence never says whether it was. What this logs is that error's name
 * and the step it came from, never its message, which could hold what was typed. Convex
 * itself logs an error thrown inside a mutation in full.
 */
export const sign = action({
  args: toSign,
  returns: signed,
  handler: async (ctx, browser): Promise<Infer<typeof signed>> => {
    let step = "prepare";
    try {
      const ready = await ctx.runMutation(internal.papers.prepare, browser);
      if ("signedAt" in ready) return ready;
      step = "read the file";
      const { storageId, texts } = ready;
      const { sha256, bytes } = await readStored(ctx, storageId);
      if (sha256 !== ready.sha256 || bytes !== ready.bytes) {
        throw new ConvexError(FILE_CHANGED);
      }
      step = "check the page's texts";
      await requireOnPages(texts);
      step = "save";
      const { signedAt } = await ctx.runMutation(
        internal.signing.recordSignature,
        {
          ...browser,
          storedSha256: sha256,
          textsSha256: await fingerprint(texts),
        },
      );
      return { signedAt };
    } catch (error) {
      if (error instanceof ConvexError && typeof error.data === "string") {
        throw error;
      }
      console.error(
        "[papers.sign] failed at:",
        step,
        error instanceof Error ? error.constructor.name : typeof error,
      );
      throw new ConvexError(
        "Something went wrong. Open this document again to see whether it was signed.",
      );
    }
  },
});

/**
 * Gives the finished copy of a signed document, as the file itself: to the person
 * who signed it, and to anybody with `signedpapers.read`. Works while signing is off
 * and after the document was archived, for a locked person only with their own. There
 * is never a link to it, and nothing sent back says where it is stored.
 *
 * The file is read and compared with what was made each time. Who opened it is
 * saved before the file leaves the server, so nobody has it without that line.
 */
export const openSigned = action({
  args,
  returns: signedCopy,
  handler: async (ctx, asked): Promise<Infer<typeof signedCopy>> => {
    const found = await ctx.runMutation(internal.signedCopyOpens.locate, asked);
    if (found.state === "making") return { state: "making" };
    const { storageId } = found;
    const stored = storageId && (await ctx.storage.get(storageId));
    const file = stored && (await stored.arrayBuffer());
    const read = file && {
      sha256: await sha256Hex(file),
      bytes: file.byteLength,
    };
    const fileName = await ctx.runMutation(
      internal.signedCopyOpens.releaseCopy,
      { ...asked, read },
    );
    if (!file || !fileName) {
      throw new ConvexError(
        "The signed copy's file is missing or has changed. Tell the office.",
      );
    }
    return { state: "ready", fileName, file };
  },
});

/** Checks all that needs neither reading the file nor the pages, counts the try, and
 * gives `sign` what it needs for those two. Or gives the time of the caller's earlier
 * signature, uncounted. A refusal isn't counted either: throwing undoes it. */
export const prepare = internalMutation({
  // Any text, so that every wrong ID gets the same answer.
  args: { ...toSign, assignmentId: v.string() },
  returns: v.union(signed, prepared),
  handler: async (
    ctx,
    browser,
  ): Promise<Infer<typeof signed> | Infer<typeof prepared>> => {
    const ready = await prepareSignature(ctx, browser);
    if ("signedAt" in ready) return ready;
    const { ok } = await limiter.limit(ctx, "signPaper", { key: ready.userId });
    if (!ok) {
      throw new ConvexError(
        "You have tried to sign too many times. Try again in 15 minutes.",
      );
    }
    const { file, texts } = ready;
    const storageId = await requireStored(ctx, file);
    return { storageId, sha256: file.sha256, bytes: file.bytes, texts };
  },
});
