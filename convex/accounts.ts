import { ConvexError, type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  emailOutcome,
  type Link,
  linkEmail,
  sendLinkEmail,
} from "./accountEmails";
import {
  linkWait,
  mintSetupToken,
  recheckPassword,
  reopenAccount,
} from "./auth";
import { type Access, requireAccess, roleOf, statusOf } from "./lib/access";
import type { LinkPurpose } from "./lib/accountLinks";
import {
  type AccountAction,
  accountRefusal,
  needsOwnPassword,
} from "./lib/accountRules";
import { writeAudit } from "./lib/audit";
import {
  type GivenList,
  giveDefaultList,
  notGivenValidator,
} from "./lib/onboardingGiveList";
import { action, internalMutation, type MutationCtx } from "./lib/server";

/** What people:sendLink, people:setActive and turnOn share, and turnOn itself.
 * Who may do what is in lib/accountRules.ts. */

/** Load the account somebody wants to do this to. */
export async function requireOther(
  ctx: MutationCtx,
  actor: Access,
  action: AccountAction,
  userId: Id<"adminUsers">,
): Promise<Doc<"adminUsers">> {
  const refusal = accountRefusal(
    action,
    { id: actor.user._id, permissions: actor.permissions },
    userId,
  );
  if (refusal) throw new ConvexError(refusal);
  const target = await ctx.db.get(userId);
  if (!target) throw new ConvexError("That person no longer exists.");
  return target;
}

const wrongPassword = v.object({ password: v.literal("wrong") });
/** `retryAt` is when the password can be given again. */
const passwordLimited = v.object({
  password: v.literal("limited"),
  retryAt: v.number(),
});
export type PasswordRefused = Infer<
  typeof wrongPassword | typeof passwordLimited
>;

/** Asks for the actor's own password when this account needs it. Null means go
 * on. Return anything else to the page and change nothing: throwing would undo
 * the count of wrong tries. */
export async function ownPasswordRefusal(
  ctx: MutationCtx,
  actor: Access,
  target: Doc<"adminUsers">,
  password: string | undefined,
): Promise<PasswordRefused | null> {
  if (!needsOwnPassword(actor.role, roleOf(target))) return null;
  if (!password) {
    throw new ConvexError(
      "Enter your password to do this. If there is no box for it, reload the page.",
    );
  }
  const check = await recheckPassword(ctx, actor.user, password);
  if (check.result === "limited") {
    return { password: "limited", retryAt: check.retryAt };
  }
  return check.result === "right" ? null : { password: "wrong" };
}

/** Make a link to somebody else's account and record who sent it. */
export async function makeLink(
  ctx: MutationCtx,
  actor: Access,
  target: Doc<"adminUsers">,
  purpose: LinkPurpose,
): Promise<Link> {
  const made = await mintSetupToken(ctx, target, purpose, actor.user._id);
  await writeAudit(ctx, {
    actorId: actor.user._id,
    action: `user.${purpose}.send`,
    targetId: target._id,
    after: {
      link: made.tokenId,
      role: roleOf(target),
      actorRole: actor.role,
    },
  });
  return linkEmail(target, made, purpose, actor.user);
}

const turnOnArgs = {
  token: v.string(),
  userId: v.id("adminUsers"),
  password: v.optional(v.string()),
};

/** It was on already, so nothing changed and nothing was sent. */
const alreadyOn = v.object({ on: v.literal("already") });
/** From their default list, for a caller who may see their tasks: how many they
 * got now, and what couldn't be given, which is left out when there is nothing. */
const listed = {
  given: v.optional(v.number()),
  notGiven: v.optional(v.array(notGivenValidator)),
};
/** It is on, but this person or the sender had too many links today. `retryAt`
 * is when the same sender can send one. */
const onWithoutLink = v.object({
  on: v.literal("now"),
  email: v.literal("limited"),
  retryAt: v.number(),
  ...listed,
});
const turnOnAnswer = v.union(
  alreadyOn,
  onWithoutLink,
  v.object({ on: v.literal("now"), email: emailOutcome, ...listed }),
  wrongPassword,
  passwordLimited,
);

export const prepareTurnOn = internalMutation({
  args: turnOnArgs,
  handler: async (
    ctx,
    { token, userId, password },
  ): Promise<
    | ({ link: Link } & Partial<GivenList>)
    | Infer<typeof alreadyOn | typeof onWithoutLink>
    | PasswordRefused
  > => {
    const actor = await requireAccess(ctx, token, "users.manage");
    const target = await requireOther(ctx, actor, "on", userId);
    if (statusOf(target) !== "deactivated") return { on: "already" };
    const refused = await ownPasswordRefusal(ctx, actor, target, password);
    if (refused) return refused;
    const { user, purpose } = await reopenAccount(ctx, target, actor);
    const { given, notGiven } = await giveDefaultList(ctx, actor, userId);
    const got = { given, ...(notGiven.length > 0 && { notGiven }) };
    // No 15 minutes between links here: the account has just lost any it had.
    // Sending one later is subject to them, so `retryAt` is too.
    const sender = actor.user._id;
    const retryAt = await linkWait(ctx, userId, sender);
    const full = await linkWait(ctx, userId, sender, { gap: false });
    if (retryAt !== null && full !== null) {
      return { on: "now", email: "limited", retryAt, ...got };
    }
    return { link: await makeLink(ctx, actor, user, purpose), ...got };
  },
});

/**
 * Turn an account on. Its old password never comes back with it: it always
 * needs a new one, from a link emailed to its own address. When that email
 * can't go out the account is still on, and people:sendLink sends another. They
 * also get what is on their default list and they never had.
 */
export const turnOn = action({
  args: turnOnArgs,
  returns: turnOnAnswer,
  handler: async (ctx, args): Promise<Infer<typeof turnOnAnswer>> => {
    const done = await ctx.runMutation(internal.accounts.prepareTurnOn, args);
    if (!("link" in done)) return done;
    const { link, ...got } = done;
    return { on: "now", email: await sendLinkEmail(ctx, link), ...got };
  },
});
