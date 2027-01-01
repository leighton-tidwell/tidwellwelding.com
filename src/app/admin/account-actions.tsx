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
import { Button, Icon, Input } from "@/components/ds";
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
import { cannotFocus, closeAndFocus, useFocusOnOpen } from "./focus";
import { moreGivenNote, type OpenOnboarding } from "./given-tasks";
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

const refusedText = (refused: PasswordRefused) =>
  refused.password === "limited"
    ? `Too many password checks. Try again ${inHowLong(refused.retryAt, Date.now())}.`
    : "That is not your password. Nothing was changed.";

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

/** Whether the focus is in a box or list outside this part of the page by now. A
 * late answer must not take the focus or move the page then. */
function typesOutside(part: Element | null | undefined): boolean {
  const at = document.activeElement;
  return !!at?.matches("input, textarea, select") && !part?.contains(at);
}

/** What can ask before it happens. A reset asks only when it needs their own
 * password. */
type Asked = Exclude<AccountAction, "invite">;
/** It happened, but somebody still has to send the link. `note` is the rest. */
type NoLink = { noLink: string; note: ReactNode };
/** What came of it. */
type Said = { note: ReactNode };
/** Resolves to what came of it, or why the password was not taken. */
type Send = (password?: string) => Promise<Said | NoLink | PasswordRefused>;

/** The panel beside someone's account: send a link, turn it off or on. Which
 * of these show follows the same rules the server checks. */
export function AccountActions({
  token,
  actor,
  person,
  name,
  canChangeRole,
  onOpenOnboarding,
}: {
  token: string;
  actor: Actor & { id: string };
  person: Person;
  name: string;
  canChangeRole: boolean;
  onOpenOnboarding: OpenOnboarding;
}) {
  const sendLink = useAction(api.people.sendLink);
  const setActive = useMutation(api.people.setActive);
  const turnOn = useAction(api.accounts.turnOn);
  const { run, busy, error, note, clear } = useRun();
  // Whether the error is about their own password, and so belongs at its box.
  const [atBox, setAtBox] = useState(false);
  // Red like an error, but the question closes: the account is on.
  const [noLink, setNoLink] = useState("");
  const wrong = error || noLink;
  const [asked, setAsked] = useState<Asked | null>(null);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const said = useRef<HTMLDivElement>(null);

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

  const ownPassword = needsOwnPassword(actor.role, person.role);
  // The box for their own password goes when the other role is lowered.
  const wrongAtEnd = open && ownPassword && atBox ? "" : wrong;
  // What came of it is said at the end of the panel, which can be out of view.
  // The question going and the account's new status move it again, in either
  // order, so it is kept in view until they do something themselves.
  const saying = busy ? "" : wrongAtEnd || note;
  const following = useRef(false);
  useEffect(() => {
    if (!saying) return;
    following.current = true;
    const stop = () => {
      following.current = false;
    };
    const acts = ["keydown", "pointerdown", "wheel"];
    for (const act of acts) window.addEventListener(act, stop, true);
    return () => {
      stop();
      for (const act of acts) window.removeEventListener(act, stop, true);
    };
  }, [saying]);
  // Each time this is drawn.
  useEffect(() => {
    const [side, text] = [panel.current, said.current];
    if (!following.current || !side || !text || typesOutside(side)) return;
    text.scrollIntoView({ block: "nearest" });
    // One taller than the panel shows from its start.
    const above =
      text.getBoundingClientRect().top - side.getBoundingClientRect().top;
    if (above < 0) side.scrollTop += above;
  });
  // Somebody else turned it off again, so there is no link to send.
  useEffect(() => {
    if (off) setNoLink("");
  }, [off]);
  const theirs = { token, userId: person.id };

  const start = (doing: string, send: Send, password?: string) =>
    run(
      async () => {
        setAtBox(false);
        setNoLink("");
        const result = await send(password);
        if ("password" in result) {
          setAtBox(true);
          throw new ConvexError(refusedText(result));
        }
        if ("noLink" in result) setNoLink(result.noLink);
        return result.note;
      },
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
      return { note: said };
    };
  const reactivate: Send = async (password) => {
    const done = await trackAction(() => turnOn({ ...theirs, password }));
    if ("password" in done) return done;
    if (done.on === "already") {
      return { note: "This account was already turned on." };
    }
    const note = moreGivenNote(done, onOpenOnboarding);
    // Whoever can send a reset can send an invite too. The time is only true for
    // the person who turned the account on.
    const canSend = may("reset");
    const who = canSend ? "You" : "Somebody who can send password resets";
    switch (done.email) {
      case "sent":
        return {
          note: (
            <>
              Account reactivated. We emailed them a link to choose a password.
              {note}
            </>
          ),
        };
      case "unsure":
        return {
          note: (
            <>
              Account reactivated. We can't tell if the email with the link went
              out. Ask them to check for it before another one is sent.
              {note}
            </>
          ),
        };
      case "refused":
        return {
          noLink: `Account reactivated, but they can't sign in yet: the email with the link didn't go out. ${who} can send it again.`,
          note,
        };
      case "limited":
        return {
          noLink: `Account reactivated, but they can't sign in yet. No link was sent, because too many went out in the last 24 hours. ${who} ${canSend ? `can send one ${inHowLong(done.retryAt, Date.now())}` : "has to send one later"}.`,
          note,
        };
    }
  };
  const deactivate: Send = async (password) =>
    (await setActive({ ...theirs, active: false, password })) ?? {
      note: "They are signed out and can't sign in.",
    };
  const resetPassword = emailLink("Reset link");

  const ask = (action: Asked) => {
    if (busy) return;
    clear();
    setNoLink("");
    setAsked(action);
  };
  const canLowerRole =
    canChangeRole && person.role !== null && person.role !== ROLES[0];
  const questions: Record<
    Asked,
    { title: string; text: ReactNode; yes: string; doing: string; send: Send }
  > = {
    reset: {
      title: `Send ${name} a password reset?`,
      text: `We'll email a link to ${person.email}. They use it to choose a new password.`,
      yes: "Send reset",
      doing: "Sending…",
      send: resetPassword,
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
    <aside
      className="adm-split__side admin-card"
      aria-label="Account actions"
      ref={panel}
    >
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
          asksPassword={ownPassword}
          passwordError={atBox ? error : ""}
          busy={busy}
          onType={() => {
            if (!busy) clear();
          }}
          onYes={async (password) => {
            if (!(await start(question.doing, question.send, password))) return;
            // The answer can come late, when they already type somewhere else.
            const at = document.activeElement;
            flushSync(() => setAsked(null));
            // Without scrolling, or what came of it goes out of view again.
            if (cannotFocus(at))
              heading.current?.focus({ preventScroll: true });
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
          {shows.invite ? (
            <Button
              variant="secondary"
              block
              ariaBusy={busy}
              onClick={() => start("Sending…", emailLink("New invite"))}
            >
              <Icon name="mail" /> Re-send invite
            </Button>
          ) : null}
          {shows.reset ? (
            <div id="account-reset">
              <Button
                variant="secondary"
                block
                ariaBusy={busy}
                harmless={ownPassword}
                onClick={() =>
                  ownPassword ? ask("reset") : start("Sending…", resetPassword)
                }
              >
                <Icon name="mail" /> Send reset
              </Button>
            </div>
          ) : null}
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
      {wrongAtEnd ? (
        <p
          className="admin-gate__error"
          role="alert"
          ref={note ? undefined : said}
        >
          {wrongAtEnd}
        </p>
      ) : null}
      {/* Always here, so a screen reader hears what appears in it. */}
      <div
        className={note ? "admin-note" : "admin-sr-only"}
        role="status"
        ref={note ? said : undefined}
      >
        {note}
      </div>
    </aside>
  );
}

const PASSWORD_BOX = "account-own-password";

/** Asks in place whether to go on, with their own password when that takes it. */
function Question({
  title,
  yes,
  asksPassword,
  passwordError,
  busy,
  onType,
  onYes,
  onCancel,
  children,
}: {
  title: string;
  yes: string;
  asksPassword: boolean;
  passwordError: string;
  busy: boolean;
  onType: () => void;
  onYes: (password?: string) => Promise<void>;
  onCancel: () => void;
  children: ReactNode;
}) {
  const opened = useFocusOnOpen<HTMLHeadingElement>();
  const gate = useDateGate();
  const [password, setPassword] = useState("");
  const missing = asksPassword && !password ? "Enter your password." : null;

  // Any other failure leaves the focus where it was.
  useEffect(() => {
    const box = document.getElementById(PASSWORD_BOX);
    if (passwordError && !typesOutside(box?.closest("form"))) box?.focus();
  }, [passwordError]);
  // The box goes when the other role is lowered, and the focus with it.
  useEffect(() => {
    if (!asksPassword && document.activeElement === document.body)
      opened.current?.focus({ preventScroll: true });
  }, [asksPassword, opened]);

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (busy || !gate.ready([{ id: PASSWORD_BOX, problem: missing }])) return;
    onYes(asksPassword ? password : undefined);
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
      {asksPassword ? (
        <Input
          id={PASSWORD_BOX}
          label="Your own password"
          type="password"
          value={password}
          onChange={(next) => {
            onType();
            setPassword(next);
          }}
          autoComplete="current-password"
          required
          hint="Needed because their role is the same as yours or higher."
          error={
            passwordError ||
            (gate.attempt > 0 ? (missing ?? undefined) : undefined)
          }
        />
      ) : null}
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
