import { ConvexError, v } from "convex/values";
import { EMAIL } from "../src/lib/business";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalMutation,
  type MutationCtx,
  mutation,
  query,
} from "./_generated/server";
import {
  type EmailOutcome,
  type Link,
  linkEmail,
  sendLinkEmail,
} from "./accountEmails";
import {
  makeLink,
  ownPasswordRefusal,
  type PasswordRefused,
  requireOther,
} from "./accounts";
import {
  burnResetsSentBy,
  burnSetupTokens,
  linkWait,
  mintSetupToken,
  revokeSessions,
} from "./auth";
import { isEmail } from "./emailTemplates";
import { FIELD_MAX, isQuotePhone } from "./fieldLimits";
import {
  type Access,
  isInTeam,
  isKeptAccount,
  mayRunSigning,
  requireAccess,
  requireSession,
  requireSessionEvenLocked,
  roleOf,
  statusOf,
} from "./lib/access";
import { inHowLong } from "./lib/accountLinks";
import { writeAudit } from "./lib/audit";
import { requireDate } from "./lib/dates";
import { MAX_NAME, shownName } from "./lib/names";
import { workTypeValidator } from "./lib/onboarding";
import { mayDecideRefusal } from "./lib/onboardingClose";
import { giveDefaultList, type NotGiven } from "./lib/onboardingGiveList";
import { lockIsOn } from "./lib/onboardingLock";
import { isLockedNow, isLockedNowOrLater } from "./lib/onboardingLockNow";
import {
  NO_ROLE_LABEL,
  neverGranted,
  outranks,
  overrideRefusal,
  permissionValidator,
  ROLE_LABELS,
  type Role,
  roleChangeRefusal,
  roleRank,
  roleValidator,
} from "./lib/permissions";
import { limitProfileSave } from "./rateLimits";
import { hasResources } from "./resources";

/**
 * People: accounts, roles, supervisors and per-user overrides. Every change
 * here writes auditLog. Rules about who may do what are in lib/permissions.ts
 * and, for links and turning accounts off and on, in lib/accountRules.ts; this
 * file applies them to rows.
 */

/** The longest a name of MAX_NAME can be as typed, less its extra spaces: at
 * most five typed units become one, such as a two-unit alpha and three accents. */
const MAX_TYPED_NAME = MAX_NAME * 5;

/** Control and invisible characters, and those that only look like a space. */
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** Refuses text that would not read as what it is: hidden characters can turn
 * the line around, or leave a blank where someone's name should be. */
function refuseHidden(text: string, what: string) {
  if (HIDDEN.test(text)) {
    throw new ConvexError(
      `The ${what} has a hidden character in it. Type it instead of pasting it.`,
    );
  }
}

/** What names are written with. Symbols are left out because some draw as a
 * blank, and a name has to be readable in the record of who changed what. */
const NAME_CHARS = /^[\p{L}\p{M}\p{N} .,'’‘"“”()&/-]+$/u;

/** Latin next to Greek or Cyrillic, where "А" and "A" look the same: one
 * account could be named to read exactly like another. */
const mixesAlphabets = (name: string) =>
  /\p{Script=Latin}/u.test(name) &&
  /[\p{Script=Greek}\p{Script=Cyrillic}]/u.test(name);

/** A name as it is stored: look-alike forms of a letter, such as full-width
 * ones, become the plain letter, and every kind of space a plain one. */
function tidyName(typed: string, missing: string): string {
  const oneSpace = (text: string) => text.replace(/\p{Zs}+/gu, " ").trim();
  const tooLong = `Keep the name under ${MAX_NAME + 1} characters.`;
  // Before normalizing, which takes seconds on a very long run of accents.
  const short = oneSpace(typed);
  if (short.length > MAX_TYPED_NAME) throw new ConvexError(tooLong);
  const name = oneSpace(short.normalize("NFKC"));
  if (!name) throw new ConvexError(missing);
  if (name.length > MAX_NAME) throw new ConvexError(tooLong);
  refuseHidden(name, "name");
  return name;
}

/** A name that someone who manages accounts may give. */
function requireName(typed: string, missing: string): string {
  const name = tidyName(typed, missing);
  if (!/\p{L}/u.test(name) || !NAME_CHARS.test(name)) {
    throw new ConvexError(
      "Use letters in the name. Numbers, spaces and . , ' - ( ) & / are fine too.",
    );
  }
  if (mixesAlphabets(name)) {
    throw new ConvexError(
      "The name mixes two alphabets that look alike. Type it in one.",
    );
  }
  return name;
}

/** Letters that look like another one, by the letter they are compared as:
 * those on any keyboard, and the Greek, Cyrillic and other letters most like
 * Latin ones. Escaped, because in print they can't be told apart. Not every
 * look-alike there is. */
const LOOK_ALIKES = new Map(
  Object.entries({
    a: "\u0430\u03b1\u0251",
    b: "\u0432\u03b2",
    c: "\u0441",
    d: "\u0501\u0111\u00f0\u0256",
    e: "\u0435\u03b5",
    h: "\u043d\u03b7\u04bb",
    i: "l1\u0131\u0456\u03b9\u04cf",
    j: "\u0458",
    k: "\u043a\u03ba",
    m: "\u043c\u03bc",
    n: "\u03bd",
    o: "0\u043e\u03bf\u0585",
    p: "\u0440\u03c1",
    s: "\u0455",
    t: "\u0442\u03c4",
    x: "\u0445\u03c7",
    y: "\u0443\u03c5",
    z: "\u03b6",
  }).flatMap(([plain, others]) =>
    [...others].map((other) => [other, plain] as const),
  ),
);

/** A name as the eye takes it, only to compare it with another: case, spaces,
 * punctuation, accents and look-alike letters don't count. Nor do letters that
 * draw as an apostrophe or a blank, which someone who manages accounts can set.
 * Letters such as ø and ł aren't accented ones: they stay their own. */
const readsAs = (name: string) =>
  [
    ...name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]|[\p{Lm}\ua78c\u{13441}\u{13442}]/gu, ""),
  ]
    .map((letter) => LOOK_ALIKES.get(letter) ?? letter)
    .join("");

/** How names begin that screens show for an account without a name, for nobody
 * and for a deleted account. */
const PLACEHOLDER = /^(unnamed|unknown|removed)/;

/** Words that mean nobody, such as those screens show when there is no name to
 * show, "Admin", and the roles, which a resource's list of people shows as
 * "Owners". */
const STAND_INS = new Set(
  [
    "Admin",
    "Imported",
    "No crew",
    "No one",
    "No supervisor",
    "Nobody",
    "None",
    "Not set",
    "Someone",
    "Someone else",
    "Unassigned",
    NO_ROLE_LABEL,
    ...Object.values(ROLE_LABELS).flatMap((label) => [label, `${label}s`]),
  ].map(readsAs),
);

/** Suffixes with no name before them. In a list, they read as part of the name
 * before them. */
const ONLY_SUFFIX = /^\P{L}*(?:(?:jr|sr|iii?|iv)(?:\P{L}+|$))+$/iu;

/** All that your own name may hold: a letter, and only plain and accented Latin
 * letters, digits, spaces, dots, apostrophes and hyphens. The letters are
 * listed, because \p{Script=Latin} has rare ones that draw like another letter
 * or a mark. */
const OWN_NAME =
  /^(?=.*\p{L})[A-Za-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u0137\u0139-\u017f\u01a0\u01a1\u01af\u01b0\u01cd-\u01dc\u01e6-\u01ed\u01f8-\u021b\u1e00-\u1e99\u1e9e\u1ea0-\u1ef90-9 .'\u2018\u2019-]+$/u;

/** Refuses a name that would pass its owner off as someone else, as nobody or
 * as two people. Records show names as they are now, so a taken name would
 * change who seems to have done past work too. Deactivated accounts count:
 * they are still in those records. */
async function requireOwnName(
  ctx: MutationCtx,
  userId: Id<"adminUsers">,
  name: string,
) {
  if (!OWN_NAME.test(name)) {
    throw new ConvexError(
      "Use letters from A to Z, with or without accents. Numbers, spaces and . ' - are fine too. If your name needs anything else, ask someone who manages accounts to set it.",
    );
  }
  const wanted = readsAs(name);
  const users = await ctx.db.query("adminUsers").collect();
  if (
    PLACEHOLDER.test(wanted) ||
    STAND_INS.has(wanted) ||
    ONLY_SUFFIX.test(name) ||
    users.some((u) => u._id !== userId && readsAs(u.name ?? "") === wanted)
  ) {
    throw new ConvexError(
      "That name is taken or too close to another one. Ask someone who manages accounts to set it.",
    );
  }
}

/** The phone to store: as typed, less the space around it. An empty one clears
 * it. The stored one always passes, because an invite takes numbers that the
 * rule here refuses. */
function requirePhone(
  typed: string,
  stored: string | undefined,
): string | undefined {
  const phone = typed.trim();
  if (phone === (stored ?? "").trim()) return stored;
  if (!phone) return undefined;
  if (phone.length > FIELD_MAX.phone) {
    throw new ConvexError(
      `Keep the phone number under ${FIELD_MAX.phone + 1} characters.`,
    );
  }
  refuseHidden(phone, "phone number");
  if (!isQuotePhone(phone)) throw new ConvexError("Enter a 10-digit number.");
  return phone;
}

/** Runs the checks for one box of someone's own profile. A refusal then says
 * which box it is about, so the page can show it there. */
async function checkBox<T>(
  field: "name" | "phone",
  check: () => T | Promise<T>,
): Promise<T> {
  try {
    return await check();
  } catch (err) {
    if (err instanceof ConvexError && typeof err.data === "string") {
      throw new ConvexError({ field, message: err.data });
    }
    throw err;
  }
}

async function audit(
  ctx: MutationCtx,
  actor: Access | null,
  action: string,
  targetId: Id<"adminUsers">,
  before?: unknown,
  after?: unknown,
) {
  await writeAudit(ctx, {
    actorId: actor?.user._id,
    action,
    targetId,
    before,
    after,
  });
}

/** Load someone the actor is allowed to act on: not themselves, and ranked
 * below them. */
async function requireSubordinate(
  ctx: MutationCtx,
  actor: Access,
  userId: Id<"adminUsers">,
): Promise<Doc<"adminUsers">> {
  const target = await ctx.db.get(userId);
  if (!target) throw new ConvexError("That person no longer exists.");
  if (target._id === actor.user._id) {
    throw new ConvexError("You cannot change your own account here.");
  }
  if (!outranks(actor.role, roleOf(target))) {
    throw new ConvexError("You can only change people below you.");
  }
  return target;
}

/** The signed-in user, for the console to decide what to show. Null rather
 * than an error once the session is gone (signed out, deactivated, role
 * changed), so the console can drop back to the sign-in screen. */
export const me = query({
  args: {
    token: v.string(),
    /** Not read. */
    asked: v.optional(v.number()),
  },
  handler: async (ctx, { token }) => {
    const access = await requireSessionEvenLocked(ctx, token).catch(() => null);
    if (!access) return null;
    return {
      id: access.user._id,
      email: access.user.email,
      name: access.user.name ?? null,
      role: access.role,
      permissions: [...access.permissions].sort(),
      /** Whether the Resources screen has anything for them. */
      seesResources: await hasResources(ctx, access),
      /** Whether open tasks lock the console for them. */
      locked: await isLockedNow(ctx, access.user),
      /** Whether they are one of the two accounts that run signing now. */
      runsSigning: await mayRunSigning(ctx, access.user),
    };
  },
});

/** Refuses unless the session still counts, and says nothing else. The server
 * asks before it gives a browser the cookie for files. */
export const signedIn = query({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, { token }) => {
    await requireSessionEvenLocked(ctx, token);
    return null;
  },
});

/** The signed-in person's own details. Null without a session, like `me`. Of
 * anyone else it gives only the supervisor's name. */
export const myProfile = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const access = await requireSession(ctx, token).catch(() => null);
    if (!access) return null;
    const { user, role } = access;
    const supervisor = user.supervisorId
      ? await ctx.db.get(user.supervisorId)
      : null;
    return {
      name: user.name ?? null,
      phone: user.phone || null,
      email: user.email,
      role,
      title: user.title || null,
      supervisorName: supervisor ? shownName(supervisor) : null,
      hiredAt: user.hiredAt ?? null,
    };
  },
});

export const list = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    await requireAccess(ctx, token, "users.read");
    const users = await ctx.db.query("adminUsers").collect();
    const now = Date.now();
    return await Promise.all(
      users.map(async (u) => {
        const overrides = await ctx.db
          .query("permissionOverrides")
          .withIndex("by_user", (q) => q.eq("userId", u._id))
          .collect();
        const tokens = await ctx.db
          .query("setupTokens")
          .withIndex("by_user", (q) => q.eq("userId", u._id))
          .collect();
        const status = statusOf(u);
        const turnedOff =
          status === "deactivated"
            ? await ctx.db
                .query("auditLog")
                .withIndex("by_target_action", (q) =>
                  q.eq("targetId", u._id).eq("action", "user.status"),
                )
                .order("desc")
                .first()
            : null;
        const open = tokens
          .filter((t) => t.usedAt === undefined && t.expiresAt > now)
          .map((t) => t.expiresAt);
        return {
          id: u._id,
          email: u.email,
          name: u.name ?? null,
          title: u.title ?? null,
          role: roleOf(u),
          status,
          /** An account that was turned back on has none until its link is used. */
          hasPassword: u.passwordSetAt !== undefined,
          /** Null when it is on, or when the audit log doesn't say. */
          offSince: turnedOff?.at ?? null,
          supervisorId: u.supervisorId ?? null,
          /** Null when nobody has said. */
          workType: u.workType ?? null,
          /** The end of the open link that lasts longest. */
          linkExpiresAt: open.length > 0 ? Math.max(...open) : null,
          overrides: overrides
            .filter((o) => o.expiresAt === undefined || o.expiresAt > now)
            .map((o) => ({
              id: o._id,
              permission: o.permission,
              effect: o.effect,
              reason: o.reason,
              expiresAt: o.expiresAt ?? null,
            })),
        };
      }),
    );
  },
});

/* ------------------------------------------------------------- invites --- */

const inviteArgs = {
  token: v.string(),
  email: v.string(),
  name: v.string(),
  role: roleValidator,
  title: v.optional(v.string()),
  phone: v.optional(v.string()),
  supervisorId: v.optional(v.id("adminUsers")),
  hiredAt: v.optional(v.number()),
  workType: v.optional(workTypeValidator),
};

/** Refuses while this person, or the sender, has had too many links. */
async function requireLinkAllowed(
  ctx: MutationCtx,
  actor: Access,
  userId: Id<"adminUsers">,
) {
  const at = await linkWait(ctx, userId, actor.user._id);
  if (at !== null) {
    throw new ConvexError(
      `Not sent: there is a limit on how often links can go out. You can send the next one ${inHowLong(at, Date.now())}.`,
    );
  }
}

/** The only roles that can be invited or given with no work type stored. */
const mayLackWorkType = (role: Role) =>
  role === "owner" || role === "developer";

export const prepareInvite = internalMutation({
  args: inviteArgs,
  handler: async (
    ctx,
    { token, ...args },
  ): Promise<Link & { notGiven: NotGiven[] }> => {
    const actor = await requireAccess(ctx, token, "users.invite");
    const email = args.email.trim().toLowerCase();
    if (!isEmail(email)) throw new ConvexError("Enter a valid email address.");
    const name = requireName(args.name, "Enter their name.");
    refuseHidden(args.title ?? "", "title");
    refuseHidden(args.phone ?? "", "phone number");
    // Inviting straight into a role above employee is assigning a role.
    if (args.role !== "employee") {
      const refusal = roleChangeRefusal(actor, null, args.role);
      if (refusal) throw new ConvexError(refusal);
    }
    // Optional in the arguments, so a page opened before the form had this
    // choice gets this message and not a validation error.
    if (!args.workType && !mayLackWorkType(args.role)) {
      throw new ConvexError(
        "Choose a work type: Contractor or On payroll. If you don't see that choice, reload the page.",
      );
    }
    const existing = await ctx.db
      .query("adminUsers")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();
    if (existing) throw new ConvexError("Someone already has that email.");
    if (args.supervisorId) {
      if (!actor.permissions.has("supervision.manage")) {
        throw new ConvexError("You cannot set supervisors.");
      }
      await assertSupervisor(ctx, args.supervisorId);
    }

    // No form sends a hire date yet; the rule is here for when one does.
    // People were hired before the shop's own records begin, hence 1950.
    if (args.hiredAt !== undefined) {
      requireDate(args.hiredAt, "The hire date", { minYear: 1950 });
    }

    const profile = { ...args, email, name };
    const userId = await ctx.db.insert("adminUsers", {
      ...profile,
      status: "invited",
      createdAt: Date.now(),
    });
    await audit(ctx, actor, "user.invite", userId, undefined, profile);
    await requireLinkAllowed(ctx, actor, userId);
    const notGiven = await giveDefaultList(ctx, actor, userId);
    const user = { ...profile, _id: userId };
    const made = await mintSetupToken(ctx, user, "invite", actor.user._id);
    return { ...linkEmail(user, made, "invite", actor.user), notGiven };
  },
});

const sendLinkArgs = {
  token: v.string(),
  userId: v.id("adminUsers"),
  /** The sender's own, for a reset to somebody of the same or a higher role.
   * Pages from before it send none and are told to reload. */
  password: v.optional(v.string()),
};

/**
 * Re-send an invite to someone who has not set a password yet, which stops the
 * older one working, or send a reset to someone who has. A reset changes
 * nothing until its link is used (auth:setPassword).
 */
export const prepareLink = internalMutation({
  args: sendLinkArgs,
  handler: async (
    ctx,
    { token, userId, password },
  ): Promise<Link | PasswordRefused> => {
    const actor = await requireAccess(ctx, token, "users.invite");
    const target = await requireOther(ctx, actor, "invite", userId);
    const status = statusOf(target);
    if (status === "deactivated") {
      throw new ConvexError("Reactivate this account before you send a link.");
    }
    const purpose = status === "invited" ? "invite" : "reset";
    await requireOther(ctx, actor, purpose, userId);
    await requireLinkAllowed(ctx, actor, userId);
    if (purpose === "reset") {
      const refused = await ownPasswordRefusal(ctx, actor, target, password);
      if (refused) return refused;
    }
    return await makeLink(ctx, actor, target, purpose);
  },
});

/** `emailed` is for pages from before `email`. */
type Sent = { emailed: boolean; email: EmailOutcome };

// Actions so the plaintext link only ever exists in memory: a mutation would
// have to persist it in a scheduled job's arguments to email it.
export const invite = action({
  args: inviteArgs,
  handler: async (ctx, args): Promise<Sent & { notGiven?: NotGiven[] }> => {
    const { notGiven, ...link } = await ctx.runMutation(
      internal.people.prepareInvite,
      args,
    );
    const email = await sendLinkEmail(ctx, link);
    return {
      ...{ emailed: email === "sent", email },
      ...(notGiven.length > 0 && { notGiven }),
    };
  },
});

export const sendLink = action({
  args: sendLinkArgs,
  handler: async (ctx, args): Promise<Sent | PasswordRefused> => {
    const link = await ctx.runMutation(internal.people.prepareLink, args);
    if ("password" in link) return link;
    const email = await sendLinkEmail(ctx, link);
    return { emailed: email === "sent", email };
  },
});

/* ------------------------------------------------------ status and role --- */

/** Turns an account off. accounts:turnOn turns one on, because that sends an
 * email. `active` is still here for pages from before that. */
export const setActive = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    active: v.boolean(),
    /** As in sendLinkArgs. */
    password: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { token, userId, active, password },
  ): Promise<PasswordRefused | null> => {
    const actor = await requireAccess(ctx, token, "users.manage");
    const target = await requireOther(ctx, actor, "off", userId);
    if (active) throw new ConvexError("Reload the page and try again.");
    const before = statusOf(target);
    if (before === "deactivated") return null;
    const refused = await ownPasswordRefusal(ctx, actor, target, password);
    if (refused) return refused;
    await ctx.db.patch(userId, { status: "deactivated" });
    await revokeSessions(ctx, userId);
    await burnSetupTokens(ctx, userId);
    await burnResetsSentBy(ctx, userId);
    await audit(ctx, actor, "user.status", userId, before, {
      status: "deactivated",
      role: roleOf(target),
      actorRole: actor.role,
    });
    await ctx.runMutation(internal.accountEmails.sendNotices, {
      userId,
      event: "off",
    });
    return null;
  },
});

/** Accounts made before invites asked for a name have none, and the trail says
 * who did what by name. So people who manage accounts may also use this on
 * their own account. */
export const setName = mutation({
  args: { token: v.string(), userId: v.id("adminUsers"), name: v.string() },
  handler: async (ctx, { token, userId, name }) => {
    const actor = await requireAccess(ctx, token, "users.manage");
    const target =
      userId === actor.user._id
        ? actor.user
        : await requireSubordinate(ctx, actor, userId);
    const after = requireName(name, "Enter a name.");
    if (target.name === after) return;
    await ctx.db.patch(userId, { name: after });
    await audit(ctx, actor, "user.name", userId, target.name, after);
  },
});

/** Records it, and gives them what is on their new default list and they never
 * had. What they had to do already, may do and are paid stay as they were. While
 * the onboarding lock is on, only the account that decides about a refused task
 * sets On payroll for somebody with a required task to do, and nobody sets it for
 * an owner or developer (docs/onboarding-lock.md). */
export const setWorkType = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    workType: workTypeValidator,
  },
  handler: async (ctx, { token, userId, workType }) => {
    const actor = await requireAccess(ctx, token, "users.manage");
    const target = await requireSubordinate(ctx, actor, userId);
    const before = target.workType ?? null;
    if (before === workType) return;
    if (workType === "employee" && !mayDecideRefusal(actor)) {
      // The lock is never for these two roles, so their tasks say nothing about
      // the role they had or get next.
      const role = roleOf(target);
      if (role && mayLackWorkType(role) && (await lockIsOn(ctx))) {
        throw new ConvexError(
          "An owner or developer can't be set to On payroll while the onboarding lock is on. Change their role first.",
        );
      }
      if (await isLockedNowOrLater(ctx, target)) {
        throw new ConvexError(
          "Only the owner can set this person to On payroll, because they still have required tasks.",
        );
      }
    }
    await ctx.db.patch(userId, { workType });
    await audit(ctx, actor, "user.workType", userId, before, workType);
    return { notGiven: await giveDefaultList(ctx, actor, userId) };
  },
});

/** Anyone signed in may change their own name and phone, and nothing else. A
 * field that is left out stays as it is; an empty phone clears it. */
export const updateMyProfile = mutation({
  args: {
    token: v.string(),
    name: v.optional(v.string()),
    phone: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await requireSession(ctx, args.token);
    const { user } = actor;
    // Both are checked before either is saved, the name first. The stored name
    // always passes, because older ones may fail today's rule. The space around
    // it doesn't count, because a page may send it back trimmed.
    const name = await checkBox("name", async () => {
      if (args.name === undefined || args.name.trim() === user.name?.trim()) {
        return user.name;
      }
      const typed = tidyName(args.name, "Enter your name.");
      if (typed !== user.name) await requireOwnName(ctx, user._id, typed);
      return typed;
    });
    const phone = await checkBox("phone", () =>
      args.phone === undefined
        ? user.phone
        : requirePhone(args.phone, user.phone),
    );
    if (name === user.name && phone === user.phone) return;
    await limitProfileSave(ctx, user._id);
    if (name !== user.name) {
      await ctx.db.patch(user._id, { name });
      await audit(ctx, actor, "user.name", user._id, user.name, name);
    }
    if (phone !== user.phone) {
      await ctx.db.patch(user._id, { phone });
      await audit(ctx, actor, "user.phone", user._id, user.phone, phone);
    }
  },
});

/** Also gives them what is on their new default list and they never had. */
export const setRole = mutation({
  args: { token: v.string(), userId: v.id("adminUsers"), role: roleValidator },
  handler: async (ctx, { token, userId, role }) => {
    const actor = await requireAccess(ctx, token, "roles.assign");
    const target = await requireSubordinate(ctx, actor, userId);
    const before = roleOf(target);
    const refusal = roleChangeRefusal(actor, before, role);
    if (refusal) throw new ConvexError(refusal);
    if (isKeptAccount(target)) {
      throw new ConvexError("This account's role can't be changed here.");
    }
    if (before === role) return;
    if (!target.workType && !mayLackWorkType(role)) {
      const workType = "contractor";
      await ctx.db.patch(userId, { role, workType });
      await audit(ctx, actor, "user.workType", userId, null, workType);
    } else {
      await ctx.db.patch(userId, { role });
    }
    await revokeSessions(ctx, userId);
    // Sent for the role they had. An invite sets nothing but a password, so it
    // still works.
    await burnSetupTokens(ctx, userId, "reset");
    // A grant that the old or the new role may not hold does nothing while
    // that role lasts, so it must not start to work at a later role change.
    const overrides = await ctx.db
      .query("permissionOverrides")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const row of overrides) {
      if (row.effect !== "grant") continue;
      if (
        !neverGranted(before, row.permission) &&
        !neverGranted(role, row.permission)
      ) {
        continue;
      }
      await ctx.db.delete(row._id);
      await audit(ctx, actor, "override.remove", userId, overrideSnapshot(row));
    }
    await audit(ctx, actor, "user.role", userId, before, role);
    return { notGiven: await giveDefaultList(ctx, actor, userId) };
  },
});

async function assertSupervisor(ctx: MutationCtx, id: Id<"adminUsers">) {
  const supervisor = await ctx.db.get(id);
  if (!supervisor || statusOf(supervisor) === "deactivated") {
    throw new ConvexError("Pick a supervisor who is still on staff.");
  }
}

export const setSupervisor = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    supervisorId: v.union(v.id("adminUsers"), v.null()),
  },
  handler: async (ctx, { token, userId, supervisorId }) => {
    const actor = await requireAccess(ctx, token, "supervision.manage");
    // Who reports to whom decides team scope, so it is as guarded as a role.
    const target = await requireSubordinate(ctx, actor, userId);
    if (supervisorId) {
      await assertSupervisor(ctx, supervisorId);
      // A supervisor who already reports to them would close a loop.
      if (
        supervisorId === userId ||
        (await isInTeam(ctx, userId, supervisorId))
      ) {
        throw new ConvexError("That would make them their own supervisor.");
      }
    }
    const before = target.supervisorId ?? null;
    if (before === supervisorId) return;
    await ctx.db.patch(userId, { supervisorId: supervisorId ?? undefined });
    await audit(ctx, actor, "user.supervisor", userId, before, supervisorId);
  },
});

/* ----------------------------------------------------------- overrides --- */

export const setOverride = mutation({
  args: {
    token: v.string(),
    userId: v.id("adminUsers"),
    permission: permissionValidator,
    effect: v.union(v.literal("grant"), v.literal("deny")),
    reason: v.string(),
    expiresAt: v.optional(v.number()),
  },
  handler: async (ctx, { token, userId, ...rule }) => {
    const actor = await requireAccess(ctx, token, "overrides.manage");
    const target = await requireSubordinate(ctx, actor, userId);
    const refusal = overrideRefusal(
      actor,
      roleOf(target),
      rule.permission,
      rule.effect,
    );
    if (refusal) throw new ConvexError(refusal);
    const reason = rule.reason.trim();
    if (!reason) throw new ConvexError("Say why this override is needed.");
    if (rule.expiresAt !== undefined) {
      requireDate(rule.expiresAt, "The expiry date");
      if (rule.expiresAt <= Date.now()) {
        throw new ConvexError("Pick an expiry in the future.");
      }
    }
    // One override per permission per person: a new one replaces the old.
    const existing = (
      await ctx.db
        .query("permissionOverrides")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect()
    ).filter((o) => o.permission === rule.permission);
    for (const o of existing) {
      await assertCanUndo(ctx, actor, roleOf(target), o);
    }
    if (rule.effect === "deny" && isKeptAccount(target)) {
      throw new ConvexError(
        "This account's permissions can't be taken away here.",
      );
    }
    for (const o of existing) await ctx.db.delete(o._id);
    const after = { ...rule, reason, grantedBy: actor.user._id };
    await ctx.db.insert("permissionOverrides", {
      userId,
      ...after,
      createdAt: Date.now(),
    });
    await audit(
      ctx,
      actor,
      "override.set",
      userId,
      existing[0] ? overrideSnapshot(existing[0]) : undefined,
      after,
    );
  },
});

export const removeOverride = mutation({
  args: { token: v.string(), overrideId: v.id("permissionOverrides") },
  handler: async (ctx, { token, overrideId }) => {
    const actor = await requireAccess(ctx, token, "overrides.manage");
    const row = await ctx.db.get(overrideId);
    if (!row) return;
    const target = await requireSubordinate(ctx, actor, row.userId);
    await assertCanUndo(ctx, actor, roleOf(target), row);
    await ctx.db.delete(overrideId);
    await audit(
      ctx,
      actor,
      "override.remove",
      row.userId,
      overrideSnapshot(row),
    );
  },
});

/**
 * Undoing an override is held to the same rules as setting it: the actor must
 * hold the permission, and cannot undo one set by someone ranked above them,
 * or HR could lift an owner's deny.
 */
async function assertCanUndo(
  ctx: MutationCtx,
  actor: Access,
  targetRole: Role | null,
  existing: Doc<"permissionOverrides">,
) {
  const refusal = overrideRefusal(
    actor,
    targetRole,
    existing.permission,
    "undo",
  );
  if (refusal) throw new ConvexError(refusal);
  const setter = await ctx.db.get(existing.grantedBy);
  if (
    setter &&
    actor.role !== "developer" &&
    roleRank(roleOf(setter)) > roleRank(actor.role)
  ) {
    throw new ConvexError(
      "Someone above you set that override, so only they can change it.",
    );
  }
}

function overrideSnapshot(o: Doc<"permissionOverrides">) {
  return {
    permission: o.permission,
    effect: o.effect,
    reason: o.reason,
    grantedBy: o.grantedBy,
    expiresAt: o.expiresAt,
  };
}

/* ----------------------------------------------------------- migration --- */

/**
 * Gives a role to the bootstrap accounts that have none, and fills in missing
 * status. If no account would end up an owner, it writes nothing and fails.
 * The production deploy runs it right after `convex deploy` pushes the code
 * (.github/workflows/deploy-production.yml), because access is deny by default
 * and the accounts that predate roles carry none.
 *
 * Only two rows ever get a role here: the business's own address
 * (src/lib/business.ts) becomes owner, and ADMIN_DEVELOPER_EMAIL, an env var
 * on the Convex deployment, becomes developer. Any other account without a
 * role is left as it is, with no access, for an owner to assign one. A role
 * that is already set is never changed, so running it on every deploy is safe.
 * It returns counts, not addresses, because CI prints the result to a log.
 */
export const assignMissingRoles = internalMutation({
  args: {},
  handler: async (ctx) => {
    const bootstrap = new Map<string, "owner" | "developer">();
    const developerEmail = process.env.ADMIN_DEVELOPER_EMAIL?.trim();
    if (developerEmail)
      bootstrap.set(developerEmail.toLowerCase(), "developer");
    bootstrap.set(EMAIL.toLowerCase(), "owner");
    const roleAfter = (u: Doc<"adminUsers">) =>
      u.role ?? bootstrap.get(u.email.toLowerCase());

    const result = {
      owner: 0,
      developer: 0,
      statusFilled: 0,
      leftWithoutRole: 0,
    };
    const users = await ctx.db.query("adminUsers").collect();
    // Fail the deploy rather than pass with nobody able to run the console.
    // Nothing has been written yet, and the Worker step does not run.
    if (users.length > 0 && !users.some((u) => roleAfter(u) === "owner")) {
      throw new ConvexError(
        "No admin account is an owner after assigning roles. Check that the owner's account uses the address in src/lib/business.ts.",
      );
    }
    for (const user of users) {
      const role = roleAfter(user);
      const assigned = user.role
        ? undefined
        : bootstrap.get(user.email.toLowerCase());
      if (assigned) result[assigned]++;
      if (!role) result.leftWithoutRole++;
      if (!user.status) result.statusFilled++;
      if (!assigned && user.status) continue;
      const after = { role, status: user.status ?? statusOf(user) };
      await ctx.db.patch(user._id, after);
      await audit(ctx, null, "user.migrate", user._id, undefined, after);
    }
    return result;
  },
});
