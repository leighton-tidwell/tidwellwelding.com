import { ConvexHttpClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Button } from "@/components/ds";
import { NAME } from "@/lib/business";
import { api } from "../../../../convex/_generated/api";
import { LINK_HOURS } from "../../../../convex/lib/accountLinks";
import { monogram } from "../monogram";
import SetPasswordForm from "./set-password-form";
import "../tokens.css";
import "../admin.css";

export const metadata: Metadata = {
  title: "Set your password | TSWS",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Landing page for the one-time invite or reset link. The token in the URL is
 * single-use, and works only for the password the account had when it was made.
 * A replacement link is sent from the People screen, or minted from the Convex
 * CLI (auth:issuePasswordReset, or auth:restoreAccount for an account that is
 * off).
 *
 * The token is checked here, on the server, so a spent link renders as spent in
 * the first HTML the browser receives. Checking it in the client meant the form
 * painted first and flashed before the query came back.
 *
 * Every failure used to render one "this link is used up" screen. That hid a
 * real outage: a Worker built against the wrong Convex deployment made a valid
 * token look spent, with no exception to find in `wrangler tail`. So an
 * expired link, a cut-off one and a backend we cannot reach each get their own
 * screen, and the last names the step and the kind of error instead of blaming
 * the link. A used, replaced or unknown link shares one screen.
 */

function Gate({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action: { href: string; label: string };
}) {
  return (
    <div className="adm admin-gate">
      <div className="admin-gate__plate">
        <p className="admin-gate__ws">
          <span className="adm-ws__mark" aria-hidden="true">
            {monogram(NAME)}
          </span>
          {NAME}
        </p>
        <h1 className="admin-gate__title">{title}</h1>
        <p className="admin-gate__sub">{children}</p>
        <Button href={action.href} block>
          {action.label}
        </Button>
      </div>
    </div>
  );
}

const SIGN_IN = { href: "/admin", label: "Go to sign in" };

function UnknownLink() {
  return (
    <Gate title="We don't recognize that link" action={SIGN_IN}>
      This address does not match any setup link we issued. It may have been
      copied incompletely — check the whole link from your email, or ask for a
      fresh one.
    </Gate>
  );
}

export default async function SetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;

  // No token at all: usually a link that got truncated by a mail client, or
  // someone typing the path by hand. Nothing was ever checked, so do not
  // imply the link was used.
  if (!token) {
    return (
      <Gate title="That link is incomplete" action={SIGN_IN}>
        This page needs the full setup link from your email, including the part
        after <code>?token=</code>. Copy the whole address and try again.
      </Gate>
    );
  }

  // Our links hold exactly one token.
  if (typeof token !== "string") return <UnknownLink />;

  let result: FunctionReturnType<typeof api.auth.checkSetupToken>;
  const address = process.env.NEXT_PUBLIC_CONVEX_URL;
  let failed = address ? "address invalid" : "address missing";
  try {
    const convex = new ConvexHttpClient(address as string);
    failed = "query failed";
    result = await convex.query(api.auth.checkSetupToken, { token });
  } catch (error) {
    // The one case that is not about the link. Log it loudly: this is the only
    // trace of a misconfigured deployment that will reach `wrangler tail`.
    const kind = error instanceof Error ? error.name : typeof error;
    console.error("[set-password] checkSetupToken failed", failed, kind);
    return (
      <Gate
        title="We can't reach the backend right now"
        action={{
          href: `/admin/set-password?token=${encodeURIComponent(token)}`,
          label: "Try again",
        }}
      >
        This is not a problem with your link — the server could not check it.
        Try again in a moment, and if it keeps happening the site needs looking
        at.
      </Gate>
    );
  }

  if (result.state === "valid") {
    return <SetPasswordForm token={token} />;
  }

  // A whole link that is unknown gets the same answer as a used one. A cut-off
  // link gets its own.
  const whole = /^[0-9a-f]{64}$/.test(token);
  if (result.state === "spent" || (result.state === "unknown" && whole)) {
    return (
      <Gate title="This link can't be used anymore" action={SIGN_IN}>
        Each link works only once, and a newer link can replace an older one. If
        you already chose a password, sign in below. Otherwise ask for a new
        link.
      </Gate>
    );
  }

  if (result.state === "expired") {
    return (
      <Gate title="This link has expired" action={SIGN_IN}>
        A link to reset a password works for {LINK_HOURS.reset} hours, and one
        to set up an account for {LINK_HOURS.invite} hours. This one has run
        out. Ask for a new link.
      </Gate>
    );
  }

  return <UnknownLink />;
}
