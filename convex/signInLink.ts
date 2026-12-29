import { v } from "convex/values";
import { Resend as ResendSdk } from "resend";
import { SITE_URL } from "../src/lib/business";
import { internal } from "./_generated/api";
import {
  LINK_CLAIM_MS,
  linksOf,
  mayHaveLink,
  randomHex,
  sha256Hex,
} from "./auth";
import { buildSignInLinkEmail, SIGN_IN_LINK_SUBJECT } from "./emailTemplates";
import { internalAction, internalMutation } from "./lib/server";
import { FROM, resend } from "./quotes";

/** Sends the link that auth:requestSignInLink was asked for. In a file of its
 * own because people.ts, whose emails are like this one, needs auth.ts. */

const HOUR = 60 * 60 * 1000;
const LINK_TTL_MS = 12 * HOUR;
/** One account gets at most one of these emails in this time. */
const EMAIL_EVERY_MS = 4 * HOUR;

/** Gives the place that a request holds its link, and says who gets the email.
 * Null when the place is gone, such as after a password reset: then nothing may
 * be sent. */
export const store = internalMutation({
  args: { linkId: v.id("signInLinks"), tokenHash: v.string() },
  returns: v.union(v.null(), v.object({ email: v.string(), name: v.string() })),
  handler: async (ctx, { linkId, tokenHash }) => {
    const now = Date.now();
    const held = await ctx.db.get(linkId);
    if (!held || held.tokenHash || held.expiresAt <= now) return null;
    const user = await ctx.db.get(held.userId);
    if (!user || !mayHaveLink(user)) return null;

    for (const link of await linksOf(ctx, user._id)) {
      if (link.expiresAt <= now) await ctx.db.delete(link._id);
    }
    await ctx.db.patch(linkId, {
      tokenHash,
      expiresAt: now + LINK_TTL_MS,
      nextEmailAt: now + LINK_CLAIM_MS,
    });
    return { email: user.email, name: user.name ?? user.email };
  },
});

/** An accepted email starts the wait. After a refused one the link is no good
 * to anyone, so it ends. Neither does anything once the link is gone. */
export const settle = internalMutation({
  args: { linkId: v.id("signInLinks"), accepted: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { linkId, accepted }) => {
    const link = await ctx.db.get(linkId);
    if (!link) return null;
    if (!accepted) {
      await ctx.db.patch(linkId, {
        tokenHash: undefined,
        expiresAt: link.nextEmailAt,
      });
      return null;
    }
    const user = await ctx.db.get(link.userId);
    if (user && mayHaveLink(user)) {
      await ctx.db.patch(linkId, { nextEmailAt: Date.now() + EMAIL_EVERY_MS });
    }
    return null;
  },
});

/** An action, so that the code only ever exists in memory and in the email. */
export const send = internalAction({
  args: { linkId: v.id("signInLinks") },
  returns: v.null(),
  handler: async (ctx, { linkId }) => {
    if (!process.env.RESEND_API_KEY) {
      console.warn("RESEND_API_KEY is unset. Skipping the sign-in link email.");
      return null;
    }
    const code = randomHex(32);
    const person = await ctx.runMutation(internal.signInLink.store, {
      linkId,
      tokenHash: await sha256Hex(code),
    });
    if (!person) return null;

    const base = process.env.ADMIN_SITE_URL ?? SITE_URL;
    const { html, text } = buildSignInLinkEmail({
      name: person.name,
      // After the "#", so the code reaches no server with the page's address.
      link: `${base}/admin#link=${code}`,
    });
    // Test mode redirects to Resend's sink, the same as the other emails.
    const testMode = process.env.RESEND_TEST_MODE !== "false";
    const to = testMode ? "delivered@resend.dev" : person.email;
    const subject = SIGN_IN_LINK_SUBJECT;
    const sdk = new ResendSdk(process.env.RESEND_API_KEY);
    // Stays undefined when nobody can tell, such as after a lost connection.
    // The email may still arrive then, so its link stays good.
    let accepted: boolean | undefined;
    try {
      await resend.sendEmailManually(
        ctx,
        { from: FROM, to, subject },
        async (emailId) => {
          const { data, error } = await sdk.emails.send({
            from: FROM,
            to,
            subject,
            html,
            text,
            headers: { "Idempotency-Key": emailId },
          });
          if (error) {
            // Null when there was no answer at all.
            const status = error.statusCode ?? 0;
            if (status >= 400 && status < 500) accepted = false;
            throw new Error(`Resend send failed: ${error.message}`);
          }
          if (!data) throw new Error("Resend send returned no data");
          accepted = true;
          return data.id;
        },
      );
    } finally {
      if (accepted !== undefined) {
        await ctx.runMutation(internal.signInLink.settle, { linkId, accepted });
      }
    }
    return null;
  },
});
