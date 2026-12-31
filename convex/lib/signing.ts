import type { IndexRange, IndexRangeBuilder } from "convex/server";
import { ConvexError } from "convex/values";
import { whyNotOnPages } from "../../src/lib/signed-pdf/check-page-texts";
import { MAX_ORIGINAL_BYTES } from "../../src/lib/signed-pdf/limits";
import {
  FIELDS,
  type FieldName,
  fingerprint,
  isPageTime,
  isRecordId,
  type PageTexts,
  pageTexts,
  RECORD_ID_STAND_IN,
  SIGNED_AT_STAND_IN,
} from "../../src/lib/signed-pdf/page-texts";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { findSession, MAX_EMAIL, sha256Hex } from "../auth";
import { MAX_NAME } from "../people";
import { requireAccess, requireSessionEvenLocked, roleOf } from "./access";
import { checkedWording } from "./consent";
import {
  documentFits,
  finishAssignment,
  HIDDEN,
  NOT_OPEN,
  ownOpenAssignment,
  workTypeOf,
} from "./onboarding";
import type { PinnedFile } from "./onboardingCatalog";
import { isWithdrawn } from "./paperJobs";
import { hasCurrentConsent, requireMaySign } from "./paperTrial";
import { OTHERS_COPIES } from "./permissions";
import { LONGEST_ID } from "./server";
import { signingIsOn } from "./signSwitches";

export { signingIsOn };

/**
 * Signing a document: the switch, the password check, saving the consent wording,
 * what must be true before a signature, the evidence of who signed, and saving it
 * all. Five public functions use this: `isOn` (convex/signing.ts) tells the signer
 * whether signing is on, `open` (convex/papers.ts) gives somebody their document,
 * `confirmPassword` (convex/signing.ts) saves the password check that
 * `passwordCheckedAt` reads, `sign` (convex/papers.ts) signs it, and `openSigned`
 * (convex/papers.ts) gives the finished copy.
 */

type Ctx = Pick<QueryCtx, "db">;
type Wording = Pick<Doc<"signConsents">, "version" | "wording" | "sha256">;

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

/** Refuses a document that isn't for this person's work type, as `workTypeOf`
 * gives it. For an owner or developer with none, only a document for both
 * passes. With another work type they aren't told who can close the task. */
async function requireFits(
  ctx: Ctx,
  person: Doc<"adminUsers">,
  versionId: Id<"onboardingVersions">,
): Promise<void> {
  const fit = await documentFits(ctx, versionId, workTypeOf(person));
  if (fit.fits) return;
  if (fit.cause === "workTypeNotSet")
    throw new ConvexError(
      "Your work type isn't set yet. A developer can set it.",
    );
  const role = roleOf(person);
  const closer =
    role === "owner" || role === "developer"
      ? ""
      : " The owner can close this task.";
  throw new ConvexError(
    `This document isn't meant for your work type.${closer}`,
  );
}

const CANT_SIGN_HERE = "This document can't be signed here. Tell the office.";
const WITHDRAWN =
  "This document was withdrawn, so it can't be opened or signed. Tell the office.";
const APPROVE_AGAIN =
  "This document has to be approved again before it can be opened or signed. Tell the office.";
export const FILE_CHANGED = "The document's file has changed. Tell the office.";

/** What signing this assignment's version means, or an error: its task is a
 * document to sign, its file wasn't withdrawn, it fits their work type, their
 * account may have one, and it has its signVersions row, approved with the current
 * consent wording. */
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
  if (await isWithdrawn(ctx, version.file)) throw new ConvexError(WITHDRAWN);
  await requireFits(ctx, person, version._id);
  requireMaySign(person, assignment);
  const signVersion = await ctx.db
    .query("signVersions")
    .withIndex("by_version", (q) => q.eq("versionId", version._id))
    .unique();
  if (!signVersion) throw new ConvexError(CANT_SIGN_HERE);
  if (!(await hasCurrentConsent(signVersion))) {
    throw new ConvexError(APPROVE_AGAIN);
  }
  return signVersion;
}

/**
 * The document the caller may open, or an error: it is their own open task to
 * sign, fits their work type, their account may have one, and it can be signed
 * here. Works while locked and while signing is off. It doesn't look at the file in storage. The session
 * holds the token's hash, so it must never leave the server.
 */
export async function requirePaper(
  ctx: Ctx,
  token: string,
  assignmentId: Id<"onboardingAssignments">,
): Promise<{
  session: Doc<"adminSessions">;
  assignment: Doc<"onboardingAssignments">;
  version: Doc<"onboardingVersions"> & { file: PinnedFile };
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
  const { file } = version;
  // Without its size and SHA-256 there is nothing to check the file against.
  if (!("sha256" in file)) throw new ConvexError(CANT_SIGN_HERE);
  return { session, assignment, version: { ...version, file }, signVersion };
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

/** The saved row of a consent version, or null if there is none yet. Refused when
 * that row holds other wording than this one. */
async function savedConsent(
  ctx: Ctx,
  { version, wording }: Pick<Wording, "version" | "wording">,
): Promise<Doc<"signConsents"> | null> {
  const saved = await ctx.db
    .query("signConsents")
    .withIndex("by_version", (q) => q.eq("version", version))
    .unique();
  if (saved && saved.wording !== wording) {
    throw new ConvexError(
      "This can't be signed here, because the consent wording isn't the one saved for its version. Nothing was signed. Tell the office.",
    );
  }
  return saved;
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
  const saved = await savedConsent(ctx, { version, wording });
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
  // Before normalizing: at most four typed units become one.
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
  /** Of the statement above the name, and whether it says received or agreed. */
  act: string;
  statementSha256: string;
  /** Of the wording they agreed to. */
  consentVersion: string;
  consentSha256: string;
};

/** What our own server code found. Never pass on anything a browser sent. */
export type FromServer = {
  /** Worked out from the file in storage, just now. */
  storedSha256: string;
  /** The `fingerprint` of the page's texts, as checked before this. */
  textsSha256: string;
};

export type ReadyToSign = {
  /** With the password's hash. */
  person: Doc<"adminUsers">;
  /** With the token's hash. */
  session: Doc<"adminSessions">;
  assignment: Doc<"onboardingAssignments">;
  version: Doc<"onboardingVersions"> & { file: PinnedFile };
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
 * which looks for one first, calls it. The checks themselves are in `requireAll`,
 * which `prepareSignature` calls too.
 *
 * The answer holds the hashes of the password and the session's token, so it
 * must never leave the server.
 *
 * Whether the document fits goes by the work type `workTypeOf` gives.
 */
export async function requireReadyToSign(
  ctx: Ctx,
  browser: FromBrowser,
  server: Pick<FromServer, "storedSha256"> & {
    /** The wording that is current now. */
    currentConsentId: Id<"signConsents">;
  },
): Promise<ReadyToSign> {
  const consent = await ctx.db.get(server.currentConsentId);
  if (!consent) throw new Error("The current consent has no row");
  const ready = await requireAll(ctx, browser, consent, server.storedSha256);
  return { ...ready, consent };
}

async function requireAll(
  ctx: Ctx,
  browser: FromBrowser,
  /** The wording that is current now. */
  consent: Wording,
  /** Null only for `prepareSignature`, before the file is read. */
  storedSha256: string | null,
): Promise<Omit<ReadyToSign, "consent">> {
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
  const { file } = version;
  // Only a resource's version has a file without one, and nobody signs a video.
  if (!("sha256" in file)) throw new ConvexError(CANT_SIGN_HERE);
  if (file.bytes > MAX_ORIGINAL_BYTES) {
    throw new ConvexError(
      "This document is too big to sign here. Tell the office.",
    );
  }
  if (storedSha256 !== null && storedSha256 !== file.sha256) {
    throw new ConvexError(FILE_CHANGED);
  }
  if (browser.shownSha256 !== file.sha256) {
    throw new ConvexError(
      "That isn't the document you have to sign. Open it again.",
    );
  }
  if (
    browser.act !== signVersion.act ||
    browser.statementSha256 !== (await sha256Hex(signVersion.statement))
  ) {
    throw new ConvexError("The statement has changed. Read it again.");
  }
  const release = await newestRelease(ctx, session, assignment);
  const checkedAt = await passwordCheckedAt(ctx, person, release);
  if (checkedAt === null) throw new ConvexError("Give your password again.");
  if (
    browser.consentVersion !== consent.version ||
    browser.consentSha256 !== consent.sha256
  ) {
    throw new ConvexError("The consent wording has changed. Read it again.");
  }
  requireTypedName(typedName);
  return {
    person,
    session,
    assignment,
    version: { ...version, file },
    signVersion,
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
   * passwordSetFrom may not: one older than the log, reset from the command
   * line and then switched off and on, gets an invite. False means none found,
   * never that there was none: an account older than the audit log may have no
   * row. */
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

/** How many resets from the command line `anyoneSent` skips before it refuses. */
const MAX_COMMAND_LINE_RESETS = 1000;

/** A person's audit rows for one action, oldest first, before a range of time is
 * picked. */
type AuditTimes = IndexRangeBuilder<
  Doc<"auditLog">,
  DataModel["auditLog"]["indexes"]["by_target_action"],
  2
>;

/** Whether a person sent one of these resets. People can send one only to an
 * account that has had a password. The command line, which leaves no actor, can
 * send one to any account. */
async function anyoneSent(
  resets: AsyncIterable<Doc<"auditLog">>,
): Promise<boolean> {
  let skipped = 0;
  for await (const { actorId } of resets) {
    if (actorId !== undefined) return true;
    skipped += 1;
    // Never "no": what is left unread could say otherwise.
    if (skipped > MAX_COMMAND_LINE_RESETS) {
      throw new ConvexError(
        "This account has had too many password resets to sign here. Tell the office.",
      );
    }
  }
  return false;
}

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

  /** The person's audit rows for one action, oldest first. */
  const changes = (action: string, times: (q: AuditTimes) => IndexRange) =>
    ctx.db
      .query("auditLog")
      .withIndex("by_target_action", (q) =>
        times(q.eq("targetId", userId).eq("action", action)),
      );
  // Not an older password's row: that one is from before passwordSetAt.
  const set = await changes("user.password.set", (q) =>
    q.gte("at", passwordSetAt),
  ).first();
  const earlierSet = await changes("user.password.set", (q) =>
    q.lt("at", passwordSetAt),
  ).first();
  const earlierPasswordOnRecord =
    earlierSet !== null ||
    (await anyoneSent(
      changes("user.reset.send", (q) => q.lt("at", passwordSetAt)),
    ));
  // The row for this password names the link that was used. Older rows don't
  // name it, or don't say who sent it. Then the newest "sent" row says it, up to
  // when that link was made or, if that isn't known, when the password was set:
  // back then a new link stopped the older ones working. Of two rows in the same
  // millisecond, it is the one added last.
  const used = set?.after?.link;
  const sentBefore = used?.sentAt ?? passwordSetAt;
  const links = await Promise.all(
    LINK_SENT.map((action) =>
      changes(action, (q) => q.lte("at", sentBefore))
        .order("desc")
        .first(),
    ),
  );
  const [newest] = links
    .filter((sent) => sent !== null)
    .sort((a, b) => b.at - a.at || b._creationTime - a._creationTime);
  const linkSent = used?.sentBy
    ? { by: used.sentBy, at: used.sentAt }
    : newest
      ? { by: newest.actorId ?? ("command line" as const), at: newest.at }
      : null;
  const rename = await changes("user.name", (q) =>
    q.gte("at", assignment.assignedAt),
  ).first();
  return {
    sessionId: session._id,
    sessionStartedAt: session.createdAt,
    passwordSetAt,
    passwordSetFrom: set?.after?.purpose ?? null,
    earlierPasswordOnRecord,
    linkSent,
    nameDiffers: !plain(name) || plain(typedName) !== plain(name),
    nameChanged: rename !== null,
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

/** Refuses texts that the signature pages can't hold. Names the text, and never
 * repeats it. */
export async function requireOnPages(texts: PageTexts): Promise<void> {
  const problem = await whyNotOnPages(texts);
  if (!problem) return;
  if (problem.problem === "too many pages") {
    throw new ConvexError(
      "This can't be signed here, because the signed copy would be too long. Nothing was signed. Tell the office.",
    );
  }
  if (problem.field === "typedName") {
    throw new ConvexError(
      problem.why === "not one line"
        ? "Type your name instead of pasting it, with one ordinary space between its parts and none before or after."
        : "The name has a character that can't be printed. Type it without that, or ask the office for paper.",
    );
  }
  throw doesNotFit(problem.field);
}

const doesNotFit = (field: FieldName) =>
  new ConvexError(
    `This can't be signed here, because a text doesn't fit the signature page: "${FIELDS[field].label}". Nothing was signed. Tell the office.`,
  );

/** The signature somebody already gave for this assignment. Never look for one
 * before the session is checked. */
export async function ownRecord(
  ctx: Ctx,
  userId: Id<"adminUsers">,
  assignmentId: Id<"onboardingAssignments">,
): Promise<Doc<"signRecords"> | null> {
  return await ctx.db
    .query("signRecords")
    .withIndex("by_user_assignment", (q) =>
      q.eq("userId", userId).eq("assignmentId", assignmentId),
    )
    .unique();
}

/**
 * The signature behind the copy the caller asks for: their own, or anybody's with
 * the permission `OTHERS_COPIES`. Only for a task to sign, never a tax form. It
 * doesn't matter whether signing is on, or what became of the task or the document
 * since. Everything else gets one answer, so it never says whether somebody signed.
 */
export async function requireSignedCopy(
  ctx: Ctx,
  token: string,
  asked: string,
): Promise<{ actorId: Id<"adminUsers">; record: Doc<"signRecords"> }> {
  const { user, permissions } = await requireSessionEvenLocked(ctx, token);
  const everybodys = permissions.has(OTHERS_COPIES);
  // Too long to be an ID, so it isn't looked up.
  const assignmentId =
    asked.length > LONGEST_ID
      ? null
      : ctx.db.normalizeId("onboardingAssignments", asked);
  // Another spelling finds the row too.
  const assignment =
    assignmentId === asked ? await ctx.db.get(assignmentId) : null;
  const own = assignment?.userId === user._id;
  // A locked person gets only their own.
  if (!own && everybodys) await requireAccess(ctx, token, OTHERS_COPIES);
  const record =
    assignment?.kind === "sign" && (own || everybodys)
      ? await ownRecord(ctx, assignment.userId, assignment._id)
      : null;
  if (!record) {
    throw new ConvexError("There is no signed copy for you to open.");
  }
  return { actorId: user._id, record };
}

/** What a signature will hold, and the page's texts made from it. The one place
 * that works these out, so what is checked first is what is saved. */
async function forRecord(
  ctx: Ctx,
  ready: Omit<ReadyToSign, "consent">,
  consent: Wording,
) {
  const { person, session, assignment, version, signVersion } = ready;
  // For an account from before these limits. First, so the evidence never works
  // with a longer one.
  if ((person.name ?? "").length > MAX_NAME) throw doesNotFit("accountName");
  if (person.email.length > MAX_EMAIL) throw doesNotFit("accountEmail");
  const evidence = await signerEvidence(
    ctx,
    person,
    session,
    assignment,
    ready.typedName,
  );
  const correction = await correctionFor(ctx, assignment);
  const copies = {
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
  };
  const texts = pageTexts({
    ...copies,
    recordId: RECORD_ID_STAND_IN,
    signedAt: SIGNED_AT_STAND_IN,
    title: version.title,
    editionLabel: signVersion.editionLabel,
    editionDate: signVersion.editionDate,
    replaces: correction && {
      recordId: correction.old._id,
      signedAt: correction.old.signedAt,
    },
  });
  return { evidence, correction, copies, texts };
}

/**
 * Everything `saveSignature` checks, except the stored file and whether the texts
 * fit the pages: gives back what those two need. Or the time of the caller's own
 * earlier signature, if there is one. Saves nothing, and proves nothing about
 * later: `saveSignature` checks it all again.
 */
export async function prepareSignature(
  ctx: Ctx,
  asked: Omit<FromBrowser, "assignmentId"> & { assignmentId: string },
): Promise<
  | { signedAt: number }
  | { userId: Id<"adminUsers">; file: PinnedFile; texts: PageTexts }
> {
  const access = await requireSessionEvenLocked(ctx, asked.token);
  // Too long to be an ID, so it isn't looked up.
  if (asked.assignmentId.length > LONGEST_ID) throw new ConvexError(NOT_OPEN);
  const assignmentId = ctx.db.normalizeId(
    "onboardingAssignments",
    asked.assignmentId,
  );
  // Another spelling, or another table's: the same answer as one never there.
  if (!assignmentId || assignmentId !== asked.assignmentId) {
    throw new ConvexError(NOT_OPEN);
  }
  const saved = await ownRecord(ctx, access.user._id, assignmentId);
  if (saved) return { signedAt: saved.signedAt };

  const consent = await checkedWording();
  await savedConsent(ctx, consent);
  const browser = { ...asked, assignmentId };
  const ready = await requireAll(ctx, browser, consent, null);
  const { texts } = await forRecord(ctx, ready, consent);
  return { userId: ready.person._id, file: ready.version.file, texts };
}

/**
 * Saves a signature with its evidence, once, finishes the task and writes the
 * audit line, all or nothing. The caller's own record of this assignment, if there
 * is one, comes back as it is with `created` false, also when signing is off by
 * now, and nothing changes. Anybody else's assignment is refused just like one that
 * was never there.
 *
 * The mutation that calls this must let every error through: catching one would
 * keep what was saved before it.
 */
export async function saveSignature(
  ctx: MutationCtx,
  browser: FromBrowser,
  server: FromServer,
): Promise<{
  recordId: Id<"signRecords">;
  signedAt: number;
  created: boolean;
}> {
  const access = await requireSessionEvenLocked(ctx, browser.token);
  const saved = await ownRecord(ctx, access.user._id, browser.assignmentId);
  if (saved) {
    return { recordId: saved._id, signedAt: saved.signedAt, created: false };
  }

  const { version: consentVersion, wording } = await checkedWording();
  const ready = await requireReadyToSign(ctx, browser, {
    storedSha256: server.storedSha256,
    currentConsentId: await saveConsent(ctx, consentVersion, wording),
  });
  const { person, assignment, version } = ready;
  const { evidence, correction, copies, texts } = await forRecord(
    ctx,
    ready,
    ready.consent,
  );
  if ((await fingerprint(texts)) !== server.textsSha256) {
    throw new ConvexError("Something changed just now. Try again.");
  }
  await requireOnPages(texts);

  const signedAt = Date.now();
  const recordId = await ctx.db.insert("signRecords", {
    userId: person._id,
    assignmentId: assignment._id,
    versionId: version._id,
    signedAt,
    schemaVersion: 1,
    layoutVersion: texts.layoutVersion,
    textsSha256: server.textsSha256,
    ...copies,
    ...evidence,
    ...(correction && {
      replaces: correction.old._id,
      reason: correction.reason,
    }),
  });
  // The texts were checked with stand-ins for these two.
  if (!isRecordId(recordId) || !isPageTime(signedAt)) {
    throw new Error("The record's ID or time doesn't fit the page");
  }
  await finishAssignment(ctx, access, assignment, "sign");
  return { recordId, signedAt, created: true };
}

/** The older record this assignment was given to correct, and why, or nothing.
 * Refused unless that record is the same person's, for the same task. */
async function correctionFor(
  ctx: Ctx,
  assignment: Doc<"onboardingAssignments">,
): Promise<{ old: Doc<"signRecords">; reason: string } | undefined> {
  const correction = await ctx.db
    .query("signCorrections")
    .withIndex("by_assignment", (q) => q.eq("assignmentId", assignment._id))
    .unique();
  if (!correction) return;
  const old = await ctx.db.get(correction.oldRecordId);
  const version = old && (await ctx.db.get(old.versionId));
  if (
    old?.userId !== assignment.userId ||
    version?.taskId !== assignment.taskId
  ) {
    throw new ConvexError(CANT_SIGN_HERE);
  }
  return { old, reason: correction.reason };
}
