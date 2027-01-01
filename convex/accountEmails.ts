import { type Infer, v } from "convex/values";
import { SITE_URL } from "../src/lib/business";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import {
  buildAccountNoticeEmail,
  buildSetPasswordEmail,
} from "./emailTemplates";
import { statusOf } from "./lib/access";
import type { LinkPurpose } from "./lib/accountLinks";
import { writeAudit } from "./lib/audit";
import { emailSdk } from "./lib/email";
import { shownName } from "./lib/names";
import { roleRank } from "./lib/permissions";
import { internalAction, internalMutation } from "./lib/server";
import { SHOP_TIME_ZONE } from "./lib/timesheet";
import { FROM, resend } from "./quotes";

/** Sends the emails about an account. */

/** "refused": it surely didn't go out. "unsure": nobody can tell, such as after
 * a lost connection, so it may still arrive. */
export const emailOutcome = v.union(
  v.literal("sent"),
  v.literal("unsure"),
  v.literal("refused"),
);
export type EmailOutcome = Infer<typeof emailOutcome>;

/** A made link and what its email says. It holds the plaintext, so it is only
 * ever handed from a mutation to the action that called it. */
export type Link = {
  userId: Id<"adminUsers">;
  tokenId: Id<"setupTokens">;
  email: string;
  name: string;
  link: string;
  purpose: LinkPurpose;
  /** Whether the account has a password that still works. */
  hasPassword: boolean;
  askedBy: string;
};

export function linkEmail(
  to: Pick<Doc<"adminUsers">, "_id" | "email" | "name" | "passwordSetAt">,
  { secret, tokenId }: { secret: string; tokenId: Id<"setupTokens"> },
  purpose: LinkPurpose,
  askedBy: Doc<"adminUsers">,
): Link {
  // ADMIN_SITE_URL points local stacks at their own web server.
  const base = process.env.ADMIN_SITE_URL ?? SITE_URL;
  return {
    userId: to._id,
    tokenId,
    email: to.email,
    name: to.name ?? to.email,
    link: `${base}/admin/set-password?token=${secret}`,
    purpose,
    hasPassword: to.passwordSetAt !== undefined,
    askedBy: shownName(askedBy),
  };
}

/** Never throws, because what the email is about has already been saved. */
export async function sendAccountEmail(
  ctx: ActionCtx,
  email: { to: string; subject: string; html: string; text: string },
): Promise<EmailOutcome> {
  const sdk = emailSdk("the account email");
  if (!sdk) return "refused";
  // Test mode redirects to Resend's sink until RESEND_TEST_MODE=false, the
  // same as the quote emails.
  const testMode = process.env.RESEND_TEST_MODE !== "false";
  const message = {
    from: FROM,
    to: testMode ? "delivered@resend.dev" : email.to,
    subject: email.subject,
  };
  let outcome: EmailOutcome = "refused";
  try {
    await resend.sendEmailManually(ctx, message, async (emailId) => {
      outcome = "unsure";
      const { data, error } = await sdk.emails.send({
        ...message,
        html: email.html,
        text: email.text,
        headers: { "Idempotency-Key": emailId },
      });
      if (error) {
        // Null when there was no answer at all.
        const status = error.statusCode ?? 0;
        if (status >= 400 && status < 500) outcome = "refused";
        throw new Error(`Resend send failed: ${error.message}`);
      }
      if (!data) throw new Error("Resend send returned no data");
      outcome = "sent";
      return data.id;
    });
  } catch (error) {
    console.error("An account email failed.", error);
  }
  return outcome;
}

/** Email the link, and write down what came of it. */
export async function sendLinkEmail(
  ctx: ActionCtx,
  link: Link,
): Promise<EmailOutcome> {
  const outcome = await sendAccountEmail(ctx, {
    to: link.email,
    ...buildSetPasswordEmail(link),
  });
  try {
    await ctx.runMutation(internal.accountEmails.linkEmailed, {
      tokenId: link.tokenId,
      outcome,
    });
  } catch (error) {
    // A refused link that couldn't be closed still counts, so "send it again"
    // would be wrong: the error goes on.
    if (outcome === "refused") throw error;
    // Otherwise only the record is missing, so the sender still hears the answer.
    console.error("What came of an account email was not saved.", error);
  }
  return outcome;
}

/** Writes down what came of the email with this link. Without such a row, nobody
 * knows. Nobody ever got a refused link: it burns only itself, and counts toward
 * no limit, so another can be sent at once. */
export const linkEmailed = internalMutation({
  args: { tokenId: v.id("setupTokens"), outcome: emailOutcome },
  returns: v.null(),
  handler: async (ctx, { tokenId, outcome }) => {
    const row = await ctx.db.get(tokenId);
    if (!row) return null;
    if (outcome === "refused") {
      await ctx.db.patch(tokenId, {
        notSent: true,
        usedAt: row.usedAt ?? Date.now(),
      });
    }
    await writeAudit(ctx, {
      ...(row.sentBy !== "command line" && { actorId: row.sentBy }),
      action: `user.${row.purpose ?? "invite"}.email`,
      targetId: row.userId,
      after: { link: tokenId, outcome },
    });
    return null;
  },
});

/** How long to wait before a notice that didn't go out is tried again. */
const TRY_AGAIN_MS = [60 * 1000, 10 * 60 * 1000];

// These two are not in emailTemplates.ts, because the public quote page loads
// that file.
const accountEvent = v.union(
  v.literal("password"),
  v.literal("off"),
  v.literal("on"),
);
const WHEN = new Intl.DateTimeFormat("en-US", {
  timeZone: SHOP_TIME_ZONE,
  dateStyle: "medium",
  timeStyle: "short",
});

/**
 * Tell people that something happened to an HR, owner or developer account: the
 * account itself, also when it is off, and every active owner and developer.
 * The emails go out after the change is saved, so a failed one never holds the
 * change up.
 *
 * Run it with ctx.runMutation, inside the change itself. It is no plain
 * function, because the schema loads auth.ts: importing this file there would
 * put the quote and AI code in the schema, and Convex refuses to deploy that.
 */
export const sendNotices = internalMutation({
  args: { userId: v.id("adminUsers"), event: accountEvent },
  returns: v.null(),
  handler: async (ctx, { userId, event }) => {
    const about = await ctx.db.get(userId);
    if (!about || roleRank(about.role ?? null) < roleRank("hr")) return null;
    if (!process.env.RESEND_API_KEY) {
      console.warn("RESEND_API_KEY is unset. Skipping the account notices.");
      return null;
    }
    const users = await ctx.db.query("adminUsers").collect();
    const others = users.filter(
      (user) =>
        user._id !== about._id &&
        statusOf(user) === "active" &&
        (user.role === "owner" || user.role === "developer"),
    );
    // Written now, so nothing that changes in the meantime takes a reader off.
    const notices = [about, ...others].map((to) => ({
      to: to.email,
      ...buildAccountNoticeEmail({
        to: to.name ?? to.email,
        own: to._id === about._id,
        account: `${shownName(about)} (${about.email})`,
        event,
        when: WHEN.format(Date.now()),
      }),
    }));
    await ctx.scheduler.runAfter(0, internal.accountEmails.deliverNotices, {
      notices,
      tries: 0,
    });
    return null;
  },
});

/** Sends the notices, and tries the ones that failed again later. One that may
 * have arrived is sent again too: twice is better than never. */
export const deliverNotices = internalAction({
  args: {
    notices: v.array(
      v.object({
        to: v.string(),
        subject: v.string(),
        html: v.string(),
        text: v.string(),
      }),
    ),
    tries: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { notices, tries }) => {
    const left: typeof notices = [];
    // One after the other, because Resend refuses too many at once.
    for (const notice of notices) {
      const outcome = await sendAccountEmail(ctx, notice);
      if (outcome !== "sent") left.push(notice);
    }
    const wait = TRY_AGAIN_MS[tries];
    if (left.length > 0 && wait !== undefined) {
      await ctx.scheduler.runAfter(
        wait,
        internal.accountEmails.deliverNotices,
        {
          notices: left,
          tries: tries + 1,
        },
      );
    }
    return null;
  },
});
