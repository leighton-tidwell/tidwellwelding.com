import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { findSession, sha256Hex } from "../auth";
import { MAX_NAME } from "../people";
import { requireSessionEvenLocked } from "./access";
import { documentFits, HIDDEN, ownOpenAssignment } from "./onboarding";

/**
 * Signing a document: the switch, the password check, the consent wording, what
 * must be true before a signature, the evidence of who signed, and saving it all.
 * Two public functions use this: `open` (convex/papers.ts) gives somebody their
 * document, and `confirmPassword` (convex/signing.ts) saves the password check
 * that `passwordCheckedAt` reads. Nothing can sign yet.
 */

type Ctx = Pick<QueryCtx, "db">;

/** Off unless the one row says true. */
export async function signingIsOn(ctx: Ctx): Promise<boolean> {
  const settings = await ctx.db.query("signSettings").unique();
  return settings?.signingOn === true;
}

const CHECK_LASTS_MS = 10 * 60 * 1000;

/**
 * When the right password was given for this release of a document
 * (convex/signing.ts), or null if that doesn't count. Only the session's newest
 * check for any document can count, so an older one never does, even if it would
 * match. It has to be for this very release, later than when the current password
 * was set, and at most 10 minutes old: exactly 10 still counts. A check for no
 * document, or dated later than now, is skipped. The caller finds the signer and
 * their newest release, and checks that the session is live.
 */
export async function passwordCheckedAt(
  ctx: Ctx,
  signer: Pick<Doc<"adminUsers">, "_id" | "passwordSetAt">,
  release: Doc<"signOpens">,
): Promise<number | null> {
  const { passwordSetAt } = signer;
  const now = Date.now();
  // Of two in the same millisecond, the one added last comes first.
  const check = await ctx.db
    .query("signChecks")
    .withIndex("by_session", (q) =>
      q
        .eq("sessionId", release.sessionId)
        .gte("checkedAt", now - CHECK_LASTS_MS)
        .lte("checkedAt", now),
    )
    .order("desc")
    .filter((q) => q.neq(q.field("assignmentId"), undefined))
    .first();
  if (!check || passwordSetAt === undefined) return null;
  const { checkedAt } = check;
  const counts =
    check.userId === signer._id &&
    check.assignmentId === release.assignmentId &&
    check.releaseId === release._id &&
    checkedAt >= release.releasedAt &&
    checkedAt > passwordSetAt;
  return counts ? checkedAt : null;
}

/** Refuses a document that isn't for this person's work type, as saved on the
 * account. With none saved, only a document for both passes. */
async function requireFits(
  ctx: Ctx,
  person: Doc<"adminUsers">,
  versionId: Id<"onboardingVersions">,
): Promise<void> {
  const fit = await documentFits(ctx, versionId, person.workType);
  if (fit.fits) return;
  throw new ConvexError(
    fit.cause === "workTypeNotSet"
      ? "Your work type isn't set yet. A developer can set it."
      : "This document isn't meant for your work type. HR or the owner can close this task.",
  );
}

const CANT_SIGN_HERE = "This document can't be signed here.";
export const FILE_CHANGED = "The document's file has changed. Tell the office.";

/** What signing this assignment's version means, or an error: its task is a
 * document to sign, it fits their work type, and it has its signVersions row. */
async function requireSignVersion(
  ctx: Ctx,
  person: Doc<"adminUsers">,
  assignment: Doc<"onboardingAssignments">,
  version: Doc<"onboardingVersions">,
): Promise<Doc<"signVersions">> {
  const task = await ctx.db.get(version.taskId);
  if (task?._id !== assignment.taskId || task.kind !== "sign") {
    throw new ConvexError(CANT_SIGN_HERE);
  }
  await requireFits(ctx, person, version._id);
  const signVersion = await ctx.db
    .query("signVersions")
    .withIndex("by_version", (q) => q.eq("versionId", version._id))
    .unique();
  if (!signVersion) throw new ConvexError(CANT_SIGN_HERE);
  return signVersion;
}

/**
 * The document the caller may open, or an error: it is their own open task to
 * sign, fits their work type, and can be signed here. Works while locked and
 * while signing is off. It doesn't look at the file. The session holds the
 * token's hash, so it must never leave the server.
 */
export async function requirePaper(
  ctx: Ctx,
  token: string,
  assignmentId: Id<"onboardingAssignments">,
): Promise<{
  session: Doc<"adminSessions">;
  assignment: Doc<"onboardingAssignments">;
  version: Doc<"onboardingVersions">;
  signVersion: Doc<"signVersions">;
}> {
  const { access, assignment, version } = await ownOpenAssignment(
    ctx,
    token,
    assignmentId,
    "sign",
  );
  const session = await findSession(ctx, token);
  if (!session) throw new Error("The session was there a moment ago");
  const { user } = access;
  const signVersion = await requireSignVersion(ctx, user, assignment, version);
  return { session, assignment, version, signVersion };
}

/** The newest release of the assignment's own version to this session, or an
 * error. One dated later than now doesn't count. Of two in the same millisecond,
 * it is the one added last. */
async function newestRelease(
  ctx: Ctx,
  session: Doc<"adminSessions">,
  assignment: Doc<"onboardingAssignments">,
): Promise<Doc<"signOpens">> {
  const release = await ctx.db
    .query("signOpens")
    .withIndex("by_release", (q) =>
      q
        .eq("sessionId", session._id)
        .eq("userId", assignment.userId)
        .eq("assignmentId", assignment._id)
        .eq("versionId", assignment.versionId)
        .lte("releasedAt", Date.now()),
    )
    .order("desc")
    .first();
  if (!release) throw new ConvexError("Open the document first.");
  return release;
}

/**
 * The newest release of a document the caller may give their password for, or an
 * error: it is their own open task to sign, fits their work type, and was opened
 * in this session. Works while locked and while signing is off.
 */
export async function requireOpened(
  ctx: Ctx,
  token: string,
  assignmentId: Id<"onboardingAssignments">,
): Promise<Doc<"signOpens">> {
  const { access, assignment } = await ownOpenAssignment(
    ctx,
    token,
    assignmentId,
    "sign",
  );
  const session = await findSession(ctx, token);
  if (!session) throw new Error("The session was there a moment ago");
  await requireFits(ctx, access.user, assignment.versionId);
  return await newestRelease(ctx, session, assignment);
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

/** What the browser sent. Each part is checked, and none is taken as true. */
export type FromBrowser = {
  token: string;
  assignmentId: Id<"onboardingAssignments">;
  typedName: string;
  /** Of the file the person was shown. */
  shownSha256: string;
  /** Of the wording they agreed to. */
  consentVersion: string;
};

/** What our own server code found. Never pass on anything a browser sent. */
export type FromServer = {
  /** Worked out from the file in storage, just now. */
  storedSha256: string;
  /** The wording that is current now. */
  currentConsentId: Id<"signConsents">;
};

export type ReadyToSign = {
  /** With the password's hash. */
  person: Doc<"adminUsers">;
  /** With the token's hash. */
  session: Doc<"adminSessions">;
  assignment: Doc<"onboardingAssignments">;
  version: Doc<"onboardingVersions">;
  signVersion: Doc<"signVersions">;
  consent: Doc<"signConsents">;
  passwordCheckedAt: number;
  /** The newest release of this file to this session, none dated later than now. */
  release: Doc<"signOpens">;
  /** Exactly as typed. */
  typedName: string;
};

/**
 * Everything that must be true at the moment somebody signs, or an error. Gives
 * back the rows it read and saves nothing, so call it in the mutation that saves
 * the signature. Works while locked: signing may be the way out. It doesn't look
 * for an earlier signature, and refuses a finished task. Only `saveSignature`,
 * which looks for one first, calls it.
 *
 * The answer holds the hashes of the password and the session's token, so it
 * must never leave the server.
 *
 * It goes by the work type saved on the account. With none saved, only a document
 * for both passes. Before any Convex function calls this or `saveSignature`, it has
 * to ask `workTypeOf` instead, which isn't built yet.
 */
export async function requireReadyToSign(
  ctx: Ctx,
  browser: FromBrowser,
  server: FromServer,
): Promise<ReadyToSign> {
  const { token, assignmentId, typedName } = browser;
  const { access, assignment, version } = await ownOpenAssignment(
    ctx,
    token,
    assignmentId,
    "sign",
  );
  const person = access.user;
  const session = await findSession(ctx, token);
  if (!session) throw new Error("The session was there a moment ago");
  if (!(await signingIsOn(ctx))) {
    throw new ConvexError("Signing here is off. Ask the office for paper.");
  }

  const signVersion = await requireSignVersion(
    ctx,
    person,
    assignment,
    version,
  );
  const { sha256 } = version.file;
  if (server.storedSha256 !== sha256) throw new ConvexError(FILE_CHANGED);
  if (browser.shownSha256 !== sha256) {
    throw new ConvexError("That isn't the document you have to sign.");
  }
  const release = await newestRelease(ctx, session, assignment);
  const checkedAt = await passwordCheckedAt(ctx, person, release);
  if (checkedAt === null) throw new ConvexError("Give your password again.");
  const consent = await ctx.db.get(server.currentConsentId);
  if (!consent) throw new Error("The current consent has no row");
  if (browser.consentVersion !== consent.version) {
    throw new ConvexError("The consent wording has changed. Read it again.");
  }
  requireTypedName(typedName);
  return {
    person,
    session,
    assignment,
    version,
    signVersion,
    consent,
    passwordCheckedAt: checkedAt,
    release,
    typedName,
  };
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

/**
 * Saves a signature with its evidence, once. The caller's own record of this
 * assignment, if there is one, comes back as it is, also when the task is finished
 * or signing is off by now, so signing twice gives the first one. Anybody else's
 * assignment is refused just like one that was never there.
 *
 * It doesn't finish the task or write the audit line. Its caller has to do both in
 * the same mutation, unless the task is finished already. Nothing calls it yet, and
 * `requireReadyToSign` says what has to change before a Convex function may.
 */
export async function saveSignature(
  ctx: Pick<MutationCtx, "db">,
  browser: FromBrowser,
  server: FromServer,
): Promise<{ recordId: Id<"signRecords">; signedAt: number }> {
  const { user } = await requireSessionEvenLocked(ctx, browser.token);
  const saved = await ctx.db
    .query("signRecords")
    .withIndex("by_user_assignment", (q) =>
      q.eq("userId", user._id).eq("assignmentId", browser.assignmentId),
    )
    .unique();
  if (saved) return { recordId: saved._id, signedAt: saved.signedAt };

  const ready = await requireReadyToSign(ctx, browser, server);
  const { person, session, assignment, version, signVersion, consent } = ready;
  const evidence = await signerEvidence(
    ctx,
    person,
    session,
    assignment,
    ready.typedName,
  );
  const correction = await correctionFor(ctx, assignment);
  const signedAt = Date.now();
  const recordId = await ctx.db.insert("signRecords", {
    userId: person._id,
    assignmentId: assignment._id,
    versionId: version._id,
    signedAt,
    schemaVersion: 1,
    accountEmail: person.email,
    accountName: person.name,
    typedName: ready.typedName,
    sha256: version.file.sha256,
    act: signVersion.act,
    statement: signVersion.statement,
    consentVersion: consent.version,
    consentWording: consent.wording,
    releasedAt: ready.release.releasedAt,
    passwordCheckedAt: ready.passwordCheckedAt,
    ...evidence,
    ...correction,
  });
  return { recordId, signedAt };
}

/** The older record this assignment was given to correct, and why, or nothing.
 * Refused unless that record is the same person's, for the same task. */
async function correctionFor(
  ctx: Ctx,
  assignment: Doc<"onboardingAssignments">,
): Promise<Pick<Doc<"signRecords">, "replaces" | "reason">> {
  const correction = await ctx.db
    .query("signCorrections")
    .withIndex("by_assignment", (q) => q.eq("assignmentId", assignment._id))
    .unique();
  if (!correction) return {};
  const old = await ctx.db.get(correction.oldRecordId);
  const version = old && (await ctx.db.get(old.versionId));
  if (
    old?.userId !== assignment.userId ||
    version?.taskId !== assignment.taskId
  ) {
    throw new ConvexError(CANT_SIGN_HERE);
  }
  return { replaces: old._id, reason: correction.reason };
}
