import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { sha256Hex } from "../auth";
import { MAX_NAME } from "../people";
import { HIDDEN } from "./onboarding";

/**
 * Signing a document: the switch, the password check, the consent wording, the
 * typed name, and the evidence of who signed. No public function uses this yet.
 */

type Ctx = Pick<QueryCtx, "db">;

/** Off unless the one row says true. */
export async function signingIsOn(ctx: Ctx): Promise<boolean> {
  const settings = await ctx.db.query("signSettings").unique();
  return settings?.signingOn === true;
}

const CHECK_LASTS_MS = 10 * 60 * 1000;

/**
 * When this session last gave the right password (convex/signing.ts), or null
 * if that no longer counts: it was over 10 minutes ago, or not after the current
 * password was set. Exactly 10 minutes still counts. The caller finds both rows
 * and checks that the session is live.
 */
export async function passwordCheckedAt(
  ctx: Ctx,
  signer: Pick<Doc<"adminUsers">, "_id" | "passwordSetAt">,
  session: Pick<Doc<"adminSessions">, "_id">,
): Promise<number | null> {
  const { passwordSetAt } = signer;
  const check = await ctx.db
    .query("signChecks")
    .withIndex("by_session", (q) => q.eq("sessionId", session._id))
    .order("desc")
    .first();
  if (check?.userId !== signer._id || passwordSetAt === undefined) return null;
  const { checkedAt } = check;
  const counts =
    checkedAt > passwordSetAt && Date.now() - checkedAt <= CHECK_LASTS_MS;
  return counts ? checkedAt : null;
}

/**
 * Saves the consent wording people see, once for each version, and gives the ID
 * of that version's row. A version never gets other wording, not even with one
 * character changed: new wording needs a new version.
 */
export async function saveConsent(
  ctx: Pick<MutationCtx, "db">,
  version: string,
  wording: string,
): Promise<Id<"signConsents">> {
  // A row can't be corrected later, so a blank one must not get in.
  if (!version.trim() || !wording.trim()) {
    throw new Error("A consent needs its version and its wording");
  }
  const saved = await ctx.db
    .query("signConsents")
    .withIndex("by_version", (q) => q.eq("version", version))
    .unique();
  if (saved && saved.wording !== wording) {
    throw new Error(`Consent version ${version} already has other wording`);
  }
  if (saved) return saved._id;
  const sha256 = await sha256Hex(wording);
  return await ctx.db.insert("signConsents", { version, wording, sha256 });
}

/** Blanks that `HIDDEN` lets through, because Unicode counts them as visible: a
 * note head, two hieroglyph blanks, the Khitan filler and the stand-in for an
 * object. */
const BLANK = /[\u{1D159}\u{13441}\u{13442}\u{16FE4}\uFFFC]/u;

/** Refuses a name nobody could read back, or one over `MAX_NAME` characters, and
 * changes nothing in it. */
export function requireTypedName(typed: string): void {
  const tooLong = `Keep the name to ${MAX_NAME} characters or fewer.`;
  // Before normalizing, which takes seconds on a very long run of accents. At
  // most four typed units become one.
  if (typed.length > MAX_NAME * 4) throw new ConvexError(tooLong);
  // Without a letter, it could still be all marks or blanks.
  if (!/\p{L}/u.test(typed)) throw new ConvexError("Type your name.");
  if (HIDDEN.test(typed) || BLANK.test(typed)) {
    throw new ConvexError(
      "The name has a hidden character in it. Type it instead of pasting it.",
    );
  }
  // An accent typed as its own character doesn't count as one more.
  if (typed.normalize("NFC").length > MAX_NAME) throw new ConvexError(tooLong);
}

export type SignerEvidence = {
  /** The session's row, never its token or the token's hash. */
  sessionId: Id<"adminSessions">;
  sessionStartedAt: number;
  passwordSetAt: number;
  /** The kind of link it was set from. Null: not known. */
  passwordSetFrom: "invite" | "reset" | null;
  /** The audit log shows they had a password before this one, which
   * passwordSetFrom may not: a reset account switched off and on gets an
   * invite. False means none found, never that there was none: an account older
   * than the audit log may have no row. */
  earlierPasswordOnRecord: boolean;
  /** Who sent that link, and when. Null: not known. */
  linkSent: { by: Id<"adminUsers"> | "command line"; at: number } | null;
  /** The typed name is not the account's, or the account has none. */
  nameDiffers: boolean;
  /** Renamed since the task was assigned, even if renamed back. */
  nameChanged: boolean;
  /** The name before the first of those renames, null if there was none. Only
   * with nameChanged. */
  earlierName?: string | null;
};

const LINK_SENT = ["user.invite", "user.invite.send", "user.reset.send"];

/**
 * Who is signing, worked out from our own rows. The caller finds the three rows
 * and checks that the session is live and the task open. The typed name is the
 * only part that comes from the browser.
 */
export async function signerEvidence(
  ctx: Ctx,
  signer: Pick<Doc<"adminUsers">, "_id" | "name" | "passwordSetAt">,
  session: Pick<Doc<"adminSessions">, "_id" | "userId" | "createdAt">,
  assignment: Pick<Doc<"onboardingAssignments">, "userId" | "assignedAt">,
  typedName: string,
): Promise<SignerEvidence> {
  const { _id: userId, name = "", passwordSetAt } = signer;
  if (session.userId !== userId || assignment.userId !== userId) {
    throw new ConvexError("You can only sign for yourself.");
  }
  // Nobody can be signed in without one.
  if (passwordSetAt === undefined) throw new ConvexError("Not signed in.");

  // Oldest first.
  const changes = await ctx.db
    .query("auditLog")
    .withIndex("by_target", (q) => q.eq("targetId", userId))
    .collect();
  // Not an older password's row: that one is from before passwordSetAt.
  const set = changes.find(
    (c) => c.action === "user.password.set" && c.at >= passwordSetAt,
  );
  // People can send a reset only to an account that has had a password. The
  // command line, which leaves no actor, can send one to any account.
  const earlierPasswordOnRecord = changes.some(
    (c) =>
      c.at < passwordSetAt &&
      (c.action === "user.password.set" ||
        (c.action === "user.reset.send" && c.actorId !== undefined)),
  );
  // A new link stops the older ones working, so the newest is the one used.
  const link = changes.findLast(
    (c) => LINK_SENT.includes(c.action) && c.at <= passwordSetAt,
  );
  const rename = changes.find(
    (c) => c.action === "user.name" && c.at >= assignment.assignedAt,
  );
  return {
    sessionId: session._id,
    sessionStartedAt: session.createdAt,
    passwordSetAt,
    passwordSetFrom: set?.after?.purpose ?? null,
    earlierPasswordOnRecord,
    linkSent: link ? { by: link.actorId ?? "command line", at: link.at } : null,
    nameDiffers: !plain(name) || plain(typedName) !== plain(name),
    nameChanged: rename !== undefined,
    ...(rename && {
      earlierName: rename.before?.trim() ? rename.before : null,
    }),
  };
}

/** Case, spacing and curly or straight apostrophes don't count, so neither does
 * a sigma's form at the end of a word. Nor does an accent typed as its own
 * character. "ß" counts as "ss", because that is how it is often written in
 * capitals. For comparing only: names are kept as typed.
 *
 * NFC comes after the lower case, because some capitals, such as that of "ΐ",
 * only exist as a letter and separate accents. It isn't NFKC, which makes "…"
 * the same as "...". */
const plain = (name: string) =>
  name
    .replace(/\s/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFC")
    .replace(/ς/g, "σ")
    .replace(/[‘’]/g, "'");
