"use client";

import { useAction, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import {
  type ReactNode,
  type SubmitEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { Button, Icon } from "@/components/ds";
import { SHOP_TIME_ZONE } from "@/lib/invoice-dates";
import { api } from "../../../convex/_generated/api";
import type { PasswordRefused } from "../../../convex/accounts";
import { inHowLong } from "../../../convex/lib/accountLinks";
import {
  type AccountAction,
  accountRefusal,
  needsOwnPassword,
} from "../../../convex/lib/accountRules";
import {
  type Actor,
  NO_ROLE_LABEL,
  ROLE_LABELS,
  ROLES,
} from "../../../convex/lib/permissions";
import { useDateGate } from "./date-field";
import { formatDay } from "./figures";
import { closeAndFocus, useFocusOnOpen } from "./focus";
import { rolePasswordHint, useOwnPassword } from "./own-password";
import type { Person } from "./people";
import { trackAction } from "./unsaved-changes";
import { useRun } from "./use-run";

/** What became of an email with a link. */
export const EMAIL_SAID = {
  sent: (what: string) => `${what} emailed.`,
  unsure: () =>
    "We can't tell if the email went out. Ask them to check for it before you send another.",
  refused: (what: string) =>
    `${what} not sent: the email didn't go out. You can send it again.`,
};

/** "Dec 21, 2026, 3:04 PM", in the shop's time zone like every other date. */
function formatMoment(ms: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_TIME_ZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
}

const UNCLEAR =
  "We can't tell if that went through. Check this account before you try again.";

/** Whether a link is out, and until when. */
function linkNote({ status, hasPassword, linkExpiresAt }: Person): string {
  const until = linkExpiresAt && formatMoment(linkExpiresAt);
  if (status === "invited") {
    return until
      ? `The invite link works until ${until}.`
      : "No invite link works right now. Send a new one.";
  }
  if (status === "active" && !hasPassword) {
    return until
      ? `Account active, but they still have to choose a password. The link works until ${until}.`
      : "Account active, but they have no password. They can't sign in until somebody sends a reset and they choose one.";
  }
  return `Account ${status}.${until ? ` The reset link works until ${until}.` : ""}`;
}

/** Resolves to what came of it, or why the password was not taken. */
type Send = (password?: string) => Promise<string | PasswordRefused>;

/** The panel beside someone's account: send a link, turn it off or on. Which
 * of these show follows the same rules the server checks. */
export function AccountActions({
  token,
  actor,
  person,
  name,
  canChangeRole,
}: {
  token: string;
  actor: Actor & { id: string };
  person: Person;
  name: string;
  canChangeRole: boolean;
}) {
  const sendLink = useAction(api.people.sendLink);
  const setActive = useMutation(api.people.setActive);
  const turnOn = useAction(api.accounts.turnOn);
  const running = useRun();
  const { run, busy, error, note, clear } = running;
  const [asked, setAsked] = useState<AccountAction | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const may = (action: AccountAction) =>
    accountRefusal(action, actor, person.id) === null;
  const off = person.status === "deactivated";
  const shows = {
    invite: person.status === "invited" && may("invite"),
    reset: person.status === "active" && may("reset"),
    off: !off && may("off"),
    on: off && may("on"),
  };
  // Done, or somebody else did it: then there is nothing left to ask.
  const open = asked && shows[asked] ? asked : null;
  const over = asked !== null && open === null;
  useEffect(() => {
    if (!over) return;
    setAsked(null);
    if (document.activeElement === document.body) heading.current?.focus();
  }, [over]);

  // Null when it doesn't take their own password.
  const passwordHint = (action: AccountAction) =>
    action === "invite" || needsOwnPassword(actor.role, person.role)
      ? rolePasswordHint(actor.role, person.role, "their")
      : null;
  const theirs = { token, userId: person.id };

  const start = (doing: string, send: Send, password?: string) =>
    run(
      () => send(password),
      (said) => said,
      doing,
      UNCLEAR,
    );

  const emailLink =
    (what: string): Send =>
    async (password) => {
      const sent = await trackAction(() => sendLink({ ...theirs, password }));
      if ("password" in sent) return sent;
      const said = EMAIL_SAID[sent.email](what);
      // Shown like every other refusal.
      if (sent.email === "refused") throw new ConvexError(said);
      return said;
    };
  const reactivate: Send = async (password) => {
    const done = await trackAction(() => turnOn({ ...theirs, password }));
    if ("password" in done) return done;
    if (done.on === "already") return "This account was already active.";
    // Whoever can send a reset can send an invite too. The time is only true for
    // the person who turned the account on.
    const canSend = may("reset");
    const who = canSend ? "You" : "Somebody who can send password resets";
    switch (done.email) {
      case "sent":
        return "Account reactivated. We emailed them a link to choose a password.";
      case "unsure":
        return "Account reactivated. We can't tell if the email with the link went out. Ask them to check for it before another one is sent.";
      case "refused":
        return `Account reactivated, but they can't sign in yet: the email with the link didn't go out. ${who} can send it again.`;
      case "limited":
        return `Account reactivated, but they can't sign in yet. No link was sent, because too many went out in the last 24 hours. ${who} ${canSend ? `can send one ${inHowLong(done.retryAt, Date.now())}` : "has to send one later"}.`;
    }
  };
  const deactivate: Send = async (password) =>
    (await setActive({ ...theirs, active: false, password })) ??
    "They are signed out and can't sign in.";

  const ask = (action: AccountAction) => {
    if (busy) return;
    clear();
    setAsked(action);
  };
  const canLowerRole =
    canChangeRole && person.role !== null && person.role !== ROLES[0];
  const questions: Record<
    AccountAction,
    { title: string; text: ReactNode; yes: string; doing: string; send: Send }
  > = {
    invite: {
      title: `Send ${name} a new invite?`,
      text: `We'll email a link to ${person.email}. They use it to choose a password. The invite they have now stops working.`,
      yes: "Re-send invite",
      doing: "Sending…",
      send: emailLink("New invite"),
    },
    reset: {
      title: `Send ${name} a password reset?`,
      text: `We'll email a link to ${person.email}. They use it to choose a new password.`,
      yes: "Send reset",
      doing: "Sending…",
      send: emailLink("Reset link"),
    },
    off: {
      title: `Deactivate ${name}?`,
      text: `They are signed out right away and can't sign in. Links we emailed them stop working too.${canLowerRole ? " If they are leaving for good, change their role to a lower one too." : ""}`,
      yes: "Deactivate",
      doing: "Deactivating…",
      send: deactivate,
    },
    on: {
      title: `Reactivate ${name}?`,
      text: `Role: ${person.role === null ? NO_ROLE_LABEL : ROLE_LABELS[person.role]}.${person.offSince === null ? "" : ` Deactivated on ${formatDay(person.offSince)}.`} They need a new password to sign in. We'll send a link for that to ${person.email}.`,
      yes: "Reactivate",
      doing: "Reactivating…",
      send: reactivate,
    },
  };
  const question = open && questions[open];

  return (
    <aside className="adm-split__side admin-card" aria-label="Account actions">
      <h2
        className="admin-card__title adm-focus-start"
        ref={heading}
        tabIndex={-1}
      >
        Account
      </h2>
      <p className="admin-note admin-card__lede">{linkNote(person)}</p>
      {shows.reset && person.hasPassword && open !== "off" ? (
        <p className="admin-note admin-card__lede">
          Sending a reset doesn't sign anybody out. Their old password keeps
          working until they use the link. To shut somebody out right away,
          deactivate the account.
        </p>
      ) : null}
      {question ? (
        <Question
          key={open}
          title={question.title}
          yes={question.yes}
          passwordHint={passwordHint(open)}
          run={running}
          onYes={async (password) => {
            if (!(await start(question.doing, question.send, password))) return;
            flushSync(() => setAsked(null));
            heading.current?.focus();
          }}
          onCancel={() => {
            if (busy) return;
            clear();
            closeAndFocus(() => setAsked(null), `account-${open}`);
          }}
        >
          {question.text}
        </Question>
      ) : Object.values(shows).some(Boolean) ? (
        <div className="admin-actions admin-actions--stack">
          {/* These two ask only when it takes their own password. */}
          {(["invite", "reset"] as const).map((action) => {
            const { yes, doing, send } = questions[action];
            const asks = passwordHint(action) !== null;
            return shows[action] ? (
              <div key={action} id={`account-${action}`}>
                <Button
                  variant="secondary"
                  block
                  ariaBusy={busy}
                  harmless={asks}
                  onClick={() => (asks ? ask(action) : start(doing, send))}
                >
                  <Icon name="mail" /> {yes}
                </Button>
              </div>
            ) : null;
          })}
          {(["off", "on"] as const).map((action) =>
            shows[action] ? (
              <div key={action} id={`account-${action}`}>
                <Button
                  variant="secondary"
                  block
                  ariaBusy={busy}
                  harmless
                  onClick={() => ask(action)}
                >
                  {questions[action].yes}
                </Button>
              </div>
            ) : null,
          )}
        </div>
      ) : null}
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
      {/* Always here, so a screen reader hears what appears in it. */}
      <p className={note ? "admin-note" : "admin-sr-only"} role="status">
        {note}
      </p>
    </aside>
  );
}

/** Asks in place whether to go on, with their own password when that takes it. */
export function Question({
  title,
  yes,
  passwordHint,
  run,
  onYes,
  onCancel,
  children,
}: {
  title: string;
  yes: string;
  /** Why it takes their own password. Null when it doesn't. */
  passwordHint: string | null;
  run: Parameters<typeof useOwnPassword>[0]["run"];
  onYes: (password?: string) => Promise<void>;
  onCancel: () => void;
  children: ReactNode;
}) {
  const opened = useFocusOnOpen<HTMLHeadingElement>();
  const gate = useDateGate();
  const { busy } = run;
  const own = useOwnPassword({
    id: "question-own-password",
    hint: passwordHint,
    attempt: gate.attempt,
    run,
  });

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (busy || !gate.ready([own.check])) return;
    onYes(own.value);
  };

  return (
    <form
      className="admin-fields admin-fields--stack adm-account-ask"
      noValidate
      onSubmit={submit}
    >
      <h3
        className="admin-card__title adm-focus-start"
        ref={opened}
        tabIndex={-1}
      >
        {title}
      </h3>
      <p className="admin-note">{children}</p>
      {own.box}
      <div className="admin-actions admin-actions--flush">
        <Button variant="secondary" ariaDisabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" ariaBusy={busy}>
          {yes}
        </Button>
      </div>
    </form>
  );
}
