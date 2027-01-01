import { DAY, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, type Infer, v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type Access, roleOf, statusOf } from "./lib/access";
import {
  HOUR,
  LINK_HOURS,
  LINK_WINDOW_MS,
  type LinkPurpose,
  nextLinkAt,
} from "./lib/accountLinks";
import { writeAudit } from "./lib/audit";
import { NO_ROLE_MESSAGE, roleValidator } from "./lib/permissions";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./lib/server";

const passwordLimiter = new RateLimiter(components.rateLimiter, {
  // 10 attempts per 15 minutes per email address.
  adminLogin: { kind: "fixed window", rate: 10, period: 15 * MINUTE },
  // 5 per 15 minutes per account, for all of its sign-in links together.
  signInLink: { kind: "fixed window", rate: 5, period: 15 * MINUTE },
  // Emails with such a link, for all accounts that aren't owners together: 12
  // a day, from midnight to midnight UTC.
  signInLinkEmail: { kind: "fixed window", rate: 12, period: DAY, start: 0 },
  // For someone already signed in, per account: 5 wrong passwords per 15
  // minutes, and 20 checks per 15 minutes, right or wrong.
  passwordRecheck: { kind: "fixed window", rate: 5, period: 15 * MINUTE },
  passwordRecheckTotal: { kind: "fixed window", rate: 20, period: 15 * MINUTE },
});

/** Counts one try at signing in. Call it before looking at the password. Anyone
 * can use these up for any email, so someone already signed in is counted by
 * recheckPassword instead. */
export async function countPasswordTry(ctx: MutationCtx, email: string) {
  return await passwordLimiter.limit(ctx, "adminLogin", { key: email });
}

type PasswordRecheck =
  | { result: "right" | "wrong" }
  /** Not compared and not counted. `retryAt` is when to try again. */
  | { result: "limited"; retryAt: number };

/** Checks and counts the password a signed-in person gives again. `user` is the
 * account their session belongs to, never anything the browser sent. Every call
 * that asks for the password again uses this, so that all share both limits. A
 * right password uses one of the 20, none of the 5, and clears neither count.
 * Both counts are written each time a password is compared.
 *
 * It never throws for a wrong password or a limit. The caller must return those
 * too, not throw: throwing undoes the count. */
export async function recheckPassword(
  ctx: MutationCtx,
  user: Doc<"adminUsers">,
  password: string,
): Promise<PasswordRecheck> {
  const key = { key: user._id };
  // `check` only reads a limit; `limit` writes it, and uses up `count` (or 1).
  const reached = [
    await passwordLimiter.check(ctx, "passwordRecheck", key),
    await passwordLimiter.check(ctx, "passwordRecheckTotal", key),
  ].filter((limit) => !limit.ok);
  if (reached.length > 0) {
    const wait = Math.max(...reached.map(({ retryAfter }) => retryAfter));
    return { result: "limited", retryAt: Date.now() + wait };
  }
  await passwordLimiter.limit(ctx, "passwordRecheckTotal", key);
  const right = await isCurrentPassword(user, password);
  const count = right ? 0 : 1;
  await passwordLimiter.limit(ctx, "passwordRecheck", { ...key, count });
  return { result: right ? "right" : "wrong" };
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha256Hex(input: string | ArrayBuffer): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    typeof input === "string" ? new TextEncoder().encode(input) : input,
  );
  return toHex(new Uint8Array(digest));
}

export function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return toHex(bytes);
}

/** The same lengths as in the console (convex/people.ts). */
const MAX_NAME = 100;
export const MAX_EMAIL = 200;

/**
 * Create an account by hand, from the CLI or the local seed. Internal only —
 * there is deliberately no public registration path anywhere in the API; the
 * console invites people through people:invite. Defaults to owner because
 * this is how the first owner is bootstrapped. The account starts with no
 * password; a setup link is issued separately.
 */
export const createAdminUser = internalMutation({
  args: {
    email: v.string(),
    role: v.optional(roleValidator),
    name: v.optional(v.string()),
    title: v.optional(v.string()),
    supervisorId: v.optional(v.id("adminUsers")),
  },
  handler: async (ctx, { email, role = "owner", ...profile }) => {
    if (email.length > MAX_EMAIL) {
      throw new ConvexError(
        `Keep the email under ${MAX_EMAIL + 1} characters.`,
      );
    }
    if (profile.name && profile.name.length > MAX_NAME) {
      throw new ConvexError(`Keep the name under ${MAX_NAME + 1} characters.`);
    }
    const existing = await ctx.db
      .query("adminUsers")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();
    if (existing) throw new ConvexError("An admin with that email exists.");
    const userId = await ctx.db.insert("adminUsers", {
      email,
      role,
      status: "invited",
      ...profile,
      createdAt: Date.now(),
    });
    await writeAudit(ctx, {
      action: "user.create",
      targetId: userId,
      after: { email, role, ...profile },
    });
    return userId;
  },
});

/**
 * Mint a one-time set-password link. Only the hash is persisted; the plaintext
 * is returned once, to the caller that emails or prints it.
 *
 * A new invite burns the older links. A reset burns nothing: until one is used,
 * nothing about the account changes.
 */
export async function mintSetupToken(
  ctx: MutationCtx,
  user: Pick<Doc<"adminUsers">, "_id" | "passwordSetAt">,
  purpose: LinkPurpose,
  sentBy: Id<"adminUsers"> | "command line",
): Promise<{ secret: string; tokenId: Id<"setupTokens"> }> {
  if (purpose === "invite") await burnSetupTokens(ctx, user._id);
  const secret = randomHex(32);
  const now = Date.now();
  const tokenId = await ctx.db.insert("setupTokens", {
    tokenHash: await sha256Hex(secret),
    userId: user._id,
    purpose,
    expiresAt: now + LINK_HOURS[purpose] * HOUR,
    createdAt: now,
    sentBy,
    ...(purpose === "reset" && { passwordSetAt: user.passwordSetAt }),
  });
  return { secret, tokenId };
}

/** Burn the open links to one account: all of them, or only its resets. */
export async function burnSetupTokens(
  ctx: MutationCtx,
  userId: Id<"adminUsers">,
  only?: "reset",
): Promise<void> {
  const rows = await ctx.db
    .query("setupTokens")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  await burn(
    ctx,
    rows.filter((row) => !only || row.purpose === only),
  );
}

/** The links one person sent, to anybody, over the last LINK_WINDOW_MS. No open
 * reset is older than that. */
function linksSentBy(ctx: QueryCtx, userId: Id<"adminUsers">) {
  return ctx.db
    .query("setupTokens")
    .withIndex("by_sender", (q) =>
      q.eq("sentBy", userId).gt("createdAt", Date.now() - LINK_WINDOW_MS),
    )
    .collect();
}

/** Burn the open resets one person sent, to anybody. */
export async function burnResetsSentBy(
  ctx: MutationCtx,
  userId: Id<"adminUsers">,
): Promise<void> {
  const rows = await linksSentBy(ctx, userId);
  await burn(
    ctx,
    rows.filter((row) => row.purpose === "reset"),
  );
}

async function burn(ctx: MutationCtx, rows: Doc<"setupTokens">[]) {
  const usedAt = Date.now();
  for (const row of rows) {
    if (row.usedAt === undefined) await ctx.db.patch(row._id, { usedAt });
  }
}

/** When this sender may send this person a link, or null when that is now.
 * Links from the command line count for nobody, and neither do emails that
 * surely never went out. */
export async function linkWait(
  ctx: QueryCtx,
  toUserId: Id<"adminUsers">,
  sentBy: Id<"adminUsers">,
  options?: { gap: boolean },
): Promise<number | null> {
  const now = Date.now();
  const toPerson = await ctx.db
    .query("setupTokens")
    .withIndex("by_user", (q) =>
      q.eq("userId", toUserId).gt("_creationTime", now - LINK_WINDOW_MS),
    )
    .collect();
  const times = (rows: Doc<"setupTokens">[]) =>
    rows
      .filter((row) => row.sentBy && row.sentBy !== "command line")
      .filter((row) => !row.notSent)
      .map((row) => row.createdAt);
  return nextLinkAt(
    times(toPerson),
    times(await linksSentBy(ctx, sentBy)),
    now,
    options,
  );
}

/**
 * The row a token belongs to, or null. Not a gate: the row may have expired, and
 * its account may be deactivated. requireSession (lib/access.ts) checks both.
 */
export async function findSession(
  ctx: Pick<QueryCtx, "db">,
  token: string,
): Promise<Doc<"adminSessions"> | null> {
  const tokenHash = await sha256Hex(token);
  return await ctx.db
    .query("adminSessions")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .unique();
}

/** How many sign-ins are stored without a hash, counting no further than 100. A
 * number only, because the production deploy reads it in a public log. */
export const sessionsWithoutHash = internalQuery({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("adminSessions")
      // A missing hash sorts before every string.
      .withIndex("by_tokenHash", (q) => q.lt("tokenHash", ""))
      .take(100);
    return rows.length;
  },
});

/** Ends every sign-in and every sign-in link of an account. With the links goes
 * the wait before the next one can be asked for. */
export async function revokeSessions(
  ctx: MutationCtx,
  userId: Id<"adminUsers">,
): Promise<void> {
  const sessions = await ctx.db
    .query("adminSessions")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  for (const s of sessions) await ctx.db.delete(s._id);
  for (const l of await linksOf(ctx, userId)) await ctx.db.delete(l._id);
}

/** How long one request holds the account's place while its email is sent. */
export const LINK_CLAIM_MS = 2 * MINUTE;

export async function linksOf(ctx: QueryCtx, userId: Id<"adminUsers">) {
  return await ctx.db
    .query("signInLinks")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
}

/** Only an active account with a password gets a sign-in link. */
export function mayHaveLink(user: Doc<"adminUsers">): boolean {
  return (
    statusOf(user) === "active" &&
    user.passwordHash !== undefined &&
    user.passwordSetAt !== undefined
  );
}

/** Whether this code is from a link of this account that is still good. */
async function isLinkOf(
  ctx: QueryCtx,
  user: Doc<"adminUsers">,
  code: string,
): Promise<boolean> {
  // The form of every code that signInLink:send makes.
  if (!/^[0-9a-f]{64}$/.test(code)) return false;
  const tokenHash = await sha256Hex(code);
  const link = await ctx.db
    .query("signInLinks")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .unique();
  return link?.userId === user._id && link.expiresAt > Date.now();
}

/**
 * Ask for a sign-in link by email. The answer is null for every email, and it
 * never waits for the email: `signInLink.send` makes the code and sends it.
 *
 * The new row holds the account's place, so requests at the same moment send
 * one email. A request that gets none writes nothing.
 */
export const requestSignInLink = mutation({
  args: { email: v.string() },
  returns: v.null(),
  handler: async (ctx, { email }) => {
    const user = await ctx.db
      .query("adminUsers")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();
    if (!user || !mayHaveLink(user)) return null;

    const now = Date.now();
    const links = await linksOf(ctx, user._id);
    if (links.some((link) => link.nextEmailAt > now)) return null;
    // Last, so that a request refused above takes no place. Owners are outside
    // this count.
    if (user.role !== "owner") {
      const place = await passwordLimiter.limit(ctx, "signInLinkEmail");
      if (!place.ok) return null;
    }

    for (const link of links) {
      if (link.expiresAt <= now) await ctx.db.delete(link._id);
    }
    const linkId = await ctx.db.insert("signInLinks", {
      userId: user._id,
      expiresAt: now + LINK_CLAIM_MS,
      nextEmailAt: now + LINK_CLAIM_MS,
    });
    await ctx.scheduler.runAfter(0, internal.signInLink.send, { linkId });
    return null;
  },
});

/**
 * Take the password away at once, the hash and not just the marker. Every live
 * session and every open link goes with it. Answers with the account as it is
 * now, for a new link to be made from.
 */
export async function clearCredentials(
  ctx: MutationCtx,
  user: Doc<"adminUsers">,
): Promise<Doc<"adminUsers">> {
  const none = {
    passwordHash: undefined,
    passwordSalt: undefined,
    passwordSetAt: undefined,
  };
  await ctx.db.patch(user._id, none);
  await revokeSessions(ctx, user._id);
  await burnSetupTokens(ctx, user._id);
  return { ...user, ...none };
}

/**
 * Turn an account on without the password, sign-ins and links it had. The
 * caller sends it a new link: a reset, or its setup link when it never had a
 * password. No `actor` means the command line.
 */
export async function reopenAccount(
  ctx: MutationCtx,
  target: Doc<"adminUsers">,
  actor?: Access,
): Promise<{ user: Doc<"adminUsers">; purpose: LinkPurpose }> {
  // The audit log knows of a password that was taken away since.
  const hadPassword =
    target.passwordSetAt !== undefined ||
    (await ctx.db
      .query("auditLog")
      .withIndex("by_target_action", (q) =>
        q.eq("targetId", target._id).eq("action", "user.password.set"),
      )
      .first()) !== null;
  const status = hadPassword ? "active" : "invited";
  const user = { ...(await clearCredentials(ctx, target)), status } as const;
  await ctx.db.patch(user._id, { status });
  await writeAudit(ctx, {
    actorId: actor?.user._id,
    action: "user.status",
    targetId: user._id,
    before: statusOf(target),
    after: { status, role: roleOf(user), actorRole: actor?.role },
  });
  await ctx.runMutation(internal.accountEmails.sendNotices, {
    userId: user._id,
    event: "on",
  });
  return { user, purpose: hadPassword ? "reset" : "invite" };
}

/** An account that is off gets no link by itself: restoreAccount turns it on. */
function refuseOff(user: Doc<"adminUsers">) {
  if (statusOf(user) === "deactivated") {
    throw new ConvexError("That account is off. Use restoreAccount.");
  }
}

/** CLI form of an invite: prints the link instead of emailing it. */
export const issueSetupToken = internalMutation({
  args: { userId: v.id("adminUsers") },
  returns: v.string(),
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user) throw new ConvexError("No such admin user.");
    refuseOff(user);
    if (user.passwordSetAt !== undefined) {
      throw new ConvexError(
        "That account already has a password. Use issuePasswordReset.",
      );
    }
    const { secret } = await mintSetupToken(
      ctx,
      user,
      "invite",
      "command line",
    );
    await writeAudit(ctx, { action: "user.invite.send", targetId: userId });
    return secret;
  },
});

const PBKDF2_ITERATIONS = 150_000;
const MIN_PASSWORD_LENGTH = 12;
const LINK_REFUSED = "That link is invalid or has expired.";

async function derivePasswordHash(
  password: string,
  saltHex: string,
): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const saltBytes = saltHex.match(/.{2}/g);
  if (!saltBytes) throw new Error("Password salt is empty");
  const salt = Uint8Array.from(saltBytes.map((h) => Number.parseInt(h, 16)));
  const bits = await globalThis.crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: salt as unknown as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    key,
    256,
  );
  return toHex(new Uint8Array(bits));
}

/**
 * Why a setup link cannot be used — or that it can — so the page can say which
 * of these actually happened instead of a form that will only fail on submit.
 *
 * Deliberately says nothing about *whose* token it is: no email, no role, not
 * who sent it, nor that the account is off. A link that reached the wrong
 * person must not reveal whose account it belongs to. setPassword makes the
 * same check again inside the transaction that burns the token.
 */
const setupTokenState = v.union(
  v.object({ state: v.literal("valid") }),
  v.object({ state: v.literal("unknown") }),
  v.object({ state: v.literal("spent") }),
  v.object({ state: v.literal("expired") }),
);

type SetupLink =
  | { state: "valid"; row: Doc<"setupTokens">; user: Doc<"adminUsers"> }
  | { state: "unknown" | "spent" | "expired" };

/** The one rule for whether a set-password link may be used now. */
async function findSetupLink(ctx: QueryCtx, token: string): Promise<SetupLink> {
  const tokenHash = await sha256Hex(token);
  const row = await ctx.db
    .query("setupTokens")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .unique();
  const user = row && (await ctx.db.get(row.userId));
  // An account that is gone or off reads the same as a link never issued.
  if (!row || !user || statusOf(user) === "deactivated") {
    return { state: "unknown" };
  }
  // Before "expired": a burned link is burned, however old it is.
  if (row.usedAt !== undefined) return { state: "spent" };
  if (row.expiresAt <= Date.now()) return { state: "expired" };
  // Only for the password the account had when the link was made. An invite, or
  // a link that doesn't say, is for an account without one.
  if (row.passwordSetAt !== user.passwordSetAt) return { state: "spent" };
  return { state: "valid", row, user };
}

export const checkSetupToken = query({
  args: { token: v.string() },
  returns: setupTokenState,
  handler: async (ctx, { token }): Promise<Infer<typeof setupTokenState>> => {
    const { state } = await findSetupLink(ctx, token);
    return { state };
  },
});

/** Consume a one-time link and set the password. Everything happens in one
 * transaction, so of two uses one wins, and the old password works right up to
 * the new one. */
export const setPassword = mutation({
  args: { token: v.string(), password: v.string() },
  returns: v.null(),
  handler: async (ctx, { token, password }) => {
    const link = await findSetupLink(ctx, token);
    if (link.state !== "valid") throw new ConvexError(LINK_REFUSED);
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new ConvexError(
        `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`,
      );
    }

    const { row, user } = link;
    const passwordSalt = randomHex(16);
    const passwordHash = await derivePasswordHash(password, passwordSalt);
    await ctx.db.patch(user._id, {
      passwordHash,
      passwordSalt,
      passwordSetAt: Date.now(),
      status: "active",
    });
    await revokeSessions(ctx, user._id);
    await burnSetupTokens(ctx, user._id);
    // The person holding the link is the one acting, so they are the actor.
    await writeAudit(ctx, {
      actorId: user._id,
      action: "user.password.set",
      targetId: user._id,
      before: { status: statusOf(user) },
      after: {
        purpose: row.purpose,
        status: "active",
        // The link that was used. signerEvidence (lib/signing.ts) reads it. One
        // from before setupTokens.sentBy doesn't say who sent it.
        link: { id: row._id, sentBy: row.sentBy, sentAt: row.createdAt },
      },
    });
    await ctx.runMutation(internal.accountEmails.sendNotices, {
      userId: user._id,
      event: "password",
    });
    return null;
  },
});

const LINK_LIMITED =
  "Too many sign-in attempts. Wait 15 minutes, then try again here or from the same link.";

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** Length-independent equality so a wrong hash cannot be found byte by byte. */
function constantTimeEquals(a: string, b: string): boolean {
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

/** Whether this is the account's password now. It counts nothing: count the try
 * first, as login does. For someone signed in, use recheckPassword, which counts
 * too. */
async function isCurrentPassword(
  user: Doc<"adminUsers">,
  password: string,
): Promise<boolean> {
  // passwordSetAt is the "this account has a live password" marker. Checking
  // it here is defense in depth alongside issuePasswordReset wiping the hash:
  // a credential left behind by any path must not authenticate.
  const { passwordHash: hash, passwordSalt: salt, passwordSetAt } = user;
  if (!hash || !salt || passwordSetAt === undefined) return false;
  return constantTimeEquals(await derivePasswordHash(password, salt), hash);
}

const loginAnswer = v.object({
  ok: v.boolean(),
  token: v.optional(v.string()),
  expiresAt: v.optional(v.number()),
  error: v.optional(v.string()),
  /** Which tries are used up: those of the email, or those of its links. */
  limited: v.optional(v.union(v.literal("email"), v.literal("link"))),
});

/**
 * Password login. Failure is a RETURNED value, not a thrown error: a Convex
 * mutation that throws rolls back every write it made, including the rate
 * limiter's counter, which would make failed attempts free. Returning the
 * failure lets the attempt commit and actually be counted.
 *
 * Every failure mode — unknown email, no password set yet, or a wrong password
 * — returns the same message, so the endpoint is not an account-existence
 * oracle.
 *
 * `link` is the code from a sign-in link. A good one for this account counts
 * the try on its own; with any other the try counts as if there were none.
 */
export const login = mutation({
  args: {
    email: v.string(),
    password: v.string(),
    link: v.optional(v.string()),
  },
  returns: loginAnswer,
  handler: async (
    ctx,
    { email, password, link },
  ): Promise<Infer<typeof loginAnswer>> => {
    const user = await ctx.db
      .query("adminUsers")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();

    // Throttle before touching credentials, so brute force is capped no matter
    // how cheap the guess is.
    if (user && link !== undefined && (await isLinkOf(ctx, user, link))) {
      const key = { key: user._id };
      const limit = await passwordLimiter.limit(ctx, "signInLink", key);
      if (!limit.ok) {
        return { ok: false, limited: "link", error: LINK_LIMITED };
      }
    } else {
      const limit = await countPasswordTry(ctx, email);
      if (!limit.ok) {
        return {
          ok: false,
          limited: "email",
          error: "Too many sign-in attempts. Try again later.",
        };
      }
    }

    const deny = { ok: false, error: "Email or password is incorrect." };

    if (!user || user.status === "deactivated") return deny;
    if (!(await isCurrentPassword(user, password))) return deny;
    // Checked only after the password, so it reveals nothing to a guesser.
    if (!user.role) return { ok: false, error: NO_ROLE_MESSAGE };

    const token = randomHex(32);
    const now = Date.now();
    const expiresAt = now + SESSION_TTL_MS;
    await ctx.db.insert("adminSessions", {
      tokenHash: await sha256Hex(token),
      userId: user._id,
      expiresAt,
      createdAt: now,
    });
    return { ok: true, token, expiresAt };
  },
});

/** Sign out by destroying the session row. */
export const logout = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, { token }) => {
    const session = await findSession(ctx, token);
    if (session) await ctx.db.delete(session._id);
    return null;
  },
});

/**
 * CLI form of a reset, for when nobody who could send one from the console is
 * able to sign in, or an account has to be shut at once. Unlike the console's
 * (people:sendLink) it takes the password away and ends every session before
 * the link is used. Prints the link.
 */
export const issuePasswordReset = internalMutation({
  args: { userId: v.id("adminUsers") },
  returns: v.string(),
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    if (!user) throw new ConvexError("No such admin user.");
    refuseOff(user);
    const cleared = await clearCredentials(ctx, user);
    const { secret } = await mintSetupToken(
      ctx,
      cleared,
      "reset",
      "command line",
    );
    await writeAudit(ctx, { action: "user.reset.send", targetId: userId });
    return secret;
  },
});

/**
 * CLI way to turn an account on, for when nobody who could do it from the
 * console is able to sign in. Like there (accounts:turnOn), the old password
 * is gone. Prints the link that sets a new one.
 */
export const restoreAccount = internalMutation({
  args: { userId: v.id("adminUsers") },
  returns: v.string(),
  handler: async (ctx, { userId }) => {
    const target = await ctx.db.get(userId);
    if (!target) throw new ConvexError("No such admin user.");
    if (statusOf(target) !== "deactivated") {
      throw new ConvexError("That account is on. Use issuePasswordReset.");
    }
    const { user, purpose } = await reopenAccount(ctx, target);
    const { secret } = await mintSetupToken(ctx, user, purpose, "command line");
    await writeAudit(ctx, {
      action: `user.${purpose}.send`,
      targetId: userId,
    });
    return secret;
  },
});
