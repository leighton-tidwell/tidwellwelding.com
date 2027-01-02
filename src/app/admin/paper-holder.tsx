"use client";

import { useAction, useQuery } from "convex/react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button, Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatClock, formatDay } from "./figures";
import { Note } from "./note";
import { type HrState, OnboardingState } from "./onboarding-state";
import { canSign, Field, nameIn, needsAnotherGiver, type Paper } from "./paper";
import { NO_OWNER, nameId, type PaperProps } from "./paper-common";
import { GiveAgain } from "./paper-give";
import { Dotted, Email, ScreenBoundary } from "./shell";
import { useOpenPdf } from "./use-open-pdf";

type Holder = Paper["holders"][number];
/** How many people show before "Show all". */
const AT_FIRST = 10;

const when = (ms: number) => `${formatDay(ms)}, ${formatClock(ms)}`;

/** Everybody who has the document or had it, and how far they are. The server leaves out
 * what an account may not know, so nothing here asks who is looking. */
export function WhoHasIt(props: PaperProps) {
  const { holders, active, withdrawnAt } = props.paper;
  const [all, setAll] = useState(false);
  const people = useRef<HTMLUListElement>(null);
  if (holders.length > 0) {
    // Who still has to sign first. The rest stays in the order of the server.
    const toDo = holders.filter(({ state }) => state === "toDo");
    const rest = holders.filter(({ state }) => state !== "toDo");
    const shown = [...toDo, ...rest].slice(0, all ? undefined : AT_FIRST);
    const showAll = () => {
      flushSync(() => setAll(true));
      // The button is gone, so the focus goes to the first one that is new.
      const next = people.current?.children[AT_FIRST];
      if (next instanceof HTMLElement) next.focus();
    };
    return (
      <Card>
        <ul ref={people} className="ob-people">
          {shown.map((holder) => (
            <li
              key={holder.assignmentId}
              className="adm-stack"
              tabIndex={all ? -1 : undefined}
            >
              <HasIt {...props} holder={holder} />
            </li>
          ))}
        </ul>
        {shown.length < holders.length ? (
          <div className="admin-actions admin-actions--flush">
            <Button variant="secondary" onClick={showAll} harmless>
              Show all {holders.length}
            </Button>
          </div>
        ) : null}
      </Card>
    );
  }
  if (!active || withdrawnAt || !needsAnotherGiver(props.paper)) return null;
  return (
    <Card>
      <p>
        Nobody has it yet. Only an owner or developer can give it to someone.
      </p>
    </Card>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <section className="admin-card">
      <h2 className="admin-card__title">Who has it</h2>
      <div className="adm-stack">{children}</div>
    </section>
  );
}

function HasIt({ holder, ...props }: PaperProps & { holder: Holder }) {
  const { token, paper } = props;
  const { name, email, message, state, problem, copy } = holder;
  const open = state === "toDo";
  const next = nextWords(paper, holder);
  const noCopyYet = copy === "making" || copy === "stopped";
  return (
    <>
      {open && problem && !paper.withdrawnAt ? (
        <Problem holder={holder} problem={problem} />
      ) : null}
      <Field label="Person">
        <span id={nameId(holder.assignmentId)}>{name}</span>
        {email ? (
          <span className="admin-note">
            <Email address={email} />
          </span>
        ) : null}
      </Field>
      <div className="ob-state">
        <OnboardingState viewer="hr" state={stateOf(paper, holder)} />
        <p className="admin-note">
          <Dotted parts={timesOf(holder)} />
        </p>
      </div>
      {open && paper.runsSigning === "nobody" ? (
        <Note icon="info" title="Nobody can close this task right now">
          <p>{NO_OWNER}</p>
        </Note>
      ) : null}
      {message ? (
        <div className="admin-origin">
          <Field label="What they told you">
            “I don't want to sign”
            {message.text ? (
              <span className="admin-quote-desc">“{message.text}”</span>
            ) : null}
            {message.textRemoved ? (
              <span className="admin-note">This text was removed.</span>
            ) : null}
          </Field>
          <p className="admin-note">
            <Dotted
              parts={[
                when(message.at),
                message.handled &&
                  `Dealt with by ${nameIn(message.handled)}, ${when(message.handled.at)}`,
              ]}
            />
          </p>
        </div>
      ) : null}
      {next ? <p className="admin-note">{next}</p> : null}
      <GiveAgain {...props} holder={holder} />
      {copy ? (
        <SignedCopy
          token={token}
          assignmentId={holder.assignmentId}
          copy={copy}
        />
      ) : null}
      {holder.mayReadOpenings && !noCopyYet ? (
        <ScreenBoundary
          fallback={(retry) => (
            <div className="admin-gate__error" role="alert">
              <p>We couldn't get who opened it. Try again.</p>
              <Button variant="secondary" size="sm" onClick={retry}>
                Try again
              </Button>
            </div>
          )}
        >
          <OpenedBy token={token} assignmentId={holder.assignmentId} />
        </ScreenBoundary>
      ) : null}
    </>
  );
}

function Problem({
  holder: { name, mayClose },
  problem,
}: {
  holder: Holder;
  problem: NonNullable<Holder["problem"]>;
}) {
  const { title, text } = {
    accountOff: {
      title: "This account isn't active",
      text: `${name} can't sign in now, so they can't sign it.`,
    },
    noLongerFits: {
      title: "No longer fits",
      text: `Their role or work type has changed, so ${name} can't sign it.`,
    },
    approveAgain: {
      title: "It has to be approved again",
      text: `The words for signing electronically have changed since it was approved, so ${name} can't sign it.`,
    },
  }[problem];
  return (
    <Note icon="triangle-alert" title={title}>
      <p>
        {text}
        {mayClose ? " You can still close the task." : null}
      </p>
    </Note>
  );
}

function stateOf({ act }: Paper, holder: Holder): HrState {
  const { state, refused, closed, reason } = holder;
  if (state === "signed") {
    return { kind: act === "agreed" ? "agreed" : "received" };
  }
  if (state === "closed" && closed) {
    return { kind: "closed", by: nameIn(closed), on: when(closed.at), reason };
  }
  if (!refused || refused.earlier) return { kind: "to-do" };
  return { kind: refused.said === "refused" ? "refused" : "said-no" };
}

function timesOf({ state, givenAt, signedAt, refused }: Holder) {
  const said = refused?.said === "refused" ? "Refused" : "Said no";
  // While it is open, a refusal of this same task is its state. Later it is history.
  const now = state === "toDo" && refused && !refused.earlier;
  return [
    state === "toDo" && `Given ${when(givenAt)}`,
    state === "signed" && signedAt && `Signed ${when(signedAt)}`,
    now && refused.said === "wontSign" && `Told us ${when(refused.at)}`,
    refused && !now && `${said} earlier, ${formatDay(refused.at)}`,
  ];
}

/** What can happen next, in one or two sentences, or null when the state says it all. */
function nextWords(paper: Paper, holder: Holder): string | null {
  const { name, state, refused, mayClose, otherDecides } = holder;
  if (state === "toDo" && mayClose) {
    if (!refused) {
      return paper.active && canSign(paper, holder)
        ? `${name} gets it under their tasks.`
        : null;
    }
    const still = refused.earlier ? "can" : "can still";
    return `${canSign(paper, holder) ? `${name} ${still} sign it here. ` : ""}Only you can close this task or give it again.`;
  }
  // Nobody can give one again that is no longer in use, so nothing comes next.
  const ended = state === "closed" && paper.active && !paper.withdrawnAt;
  if (!refused || !otherDecides || !(state === "toDo" || ended)) return null;
  const before = refused.earlier || ended;
  const no =
    refused.said === "refused"
      ? before
        ? "refused it before"
        : "refused to sign it"
      : before
        ? "said before that they don't want to sign it"
        : "said they don't want to sign it";
  return `${name} ${no}, so the other account that runs signing decides what happens next.`;
}

const OPEN_COPY = "Open the signed copy";

function SignedCopy({
  token,
  assignmentId,
  copy,
}: {
  token: string;
  assignmentId: Id<"onboardingAssignments">;
  copy: NonNullable<Holder["copy"]>;
}) {
  const openSigned = useAction(api.papers.openSigned);
  const { open, busy, problem } = useOpenPdf();
  if (copy === "no") {
    return (
      <p className="admin-note">
        You can't open signed copies with this account.
      </p>
    );
  }
  if (copy === "making" || copy === "stopped") {
    return (
      <Note icon="clock" title="The copy isn't ready yet">
        <p>
          {copy === "making"
            ? "The signature is saved. The site makes the copy by itself, and tries again if it has to."
            : "The signature is saved. The copy isn't ready, and the site has stopped trying. Tell whoever looks after the site."}
        </p>
      </Note>
    );
  }
  const get = async () => {
    const got = await openSigned({ token, assignmentId });
    return got.state === "ready" ? got.file : null;
  };
  return (
    <>
      <div className="admin-actions admin-actions--flush">
        <Button
          variant="secondary"
          iconLeft={<Icon name="external-link" />}
          ariaBusy={busy}
          ariaDescribedBy={nameId(assignmentId)}
          onClick={() =>
            open(get, {
              blocked: `Your browser blocked the new tab. Allow new tabs for this site, then press “${OPEN_COPY}” again.`,
              notYet: "The copy isn't ready yet. Try again later.",
              failed: "The signed copy didn't open. Try again.",
            })
          }
        >
          {OPEN_COPY}
          <span className="admin-sr-only"> (opens a new tab)</span>
        </Button>
      </div>
      {problem ? (
        <p className="admin-gate__error" role="alert">
          {problem}
        </p>
      ) : null}
    </>
  );
}

function OpenedBy(one: { token: string; assignmentId: string }) {
  const opened = useQuery(api.paperState.openedCopy, one);
  if (!opened) return null;
  if (opened.rows.length === 0) {
    return <Field label="Opened by">Nobody else yet</Field>;
  }
  return (
    <div className="admin-field">
      <span className="admin-field__label">Opened by</span>
      <ul className="ob-opened">
        {opened.rows.map(({ by, at }) => (
          <li key={`${at} ${by}`}>
            {by}, {when(at)}
          </li>
        ))}
      </ul>
      {opened.more ? (
        <p className="admin-note">These are the newest 10. There are more.</p>
      ) : null}
    </div>
  );
}
