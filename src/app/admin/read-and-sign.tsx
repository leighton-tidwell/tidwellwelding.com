"use client";

import { useAction, useConvex, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button, Checkbox, Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { BackLink } from "./back-link";
import { CheckStep, type Tries } from "./check-step";
import { formatClock, formatDay } from "./figures";
import { ScreenLink } from "./links";
import { NameStep, TickMissing } from "./name-step";
import { PdfButtons } from "./pdf-buttons";
import type { TaskPageProps } from "./required-task";
import { OfflineLine, State } from "./required-tasks";
import { countOf, LoadingState } from "./shell";
import { NOT_OPENED, NOT_SIGNED, type Refusal, tidyName } from "./sign-paper";
import { SignedCopy } from "./signed-copy";
import { signedNow } from "./signed-now";
import { TaskNote, TaskNoteInPlace } from "./task-note";
import { type PdfFault, usePdf } from "./use-pdf";
import { buttonState, useWork } from "./use-work";

/** The paper as the server sent it. */
export type Sent = Omit<FunctionReturnType<typeof api.papers.open>, "file">;

const STEPS = {
  1: "To sign here, agree to this first",
  2: "Read and add your name",
  3: "Check it, then sign",
};
type Step = keyof typeof STEPS;

/** What a tick beside the statement was for. */
const keyOf = ({ sha256, act, statement }: Sent) =>
  JSON.stringify([sha256, act, statement]);

/** For a paper that is signed, or signed for as received. */
export function ReadAndSign({
  token,
  task,
  back,
  next,
  onOpen,
}: TaskPageProps) {
  const open = task.state === "open";
  const [wasOpen, setWasOpen] = useState(open);
  if (open && !wasOpen) setWasOpen(true);
  /** The server's answer to the signature. The task itself can say so later. */
  const [signedAt, setSignedAt] = useState<number | null>(null);
  /** The task doesn't say what a signature on its paper means, the paper does. */
  const [act, setAct] = useState<Sent["act"] | null>(null);
  const signed = signedAt !== null || task.state === "done";
  return (
    <>
      <OfflineLine />
      {open && !signed ? (
        <Steps
          token={token}
          task={task}
          back={back}
          onOpen={onOpen}
          onSent={setAct}
          onSigned={setSignedAt}
        />
      ) : (
        <div className="ob-ended">
          {signed ? (
            <>
              <Signed
                heading={
                  act === "received" || task.kind === "acknowledge"
                    ? "Received"
                    : "Signed"
                }
                at={signedAt ?? task.closedAt}
                focus={wasOpen}
              />
              <SignedCopy token={token} task={task} />
              <div className="ob-buttons">
                {next && (
                  <ScreenLink
                    className="tsws-btn tsws-btn--primary tsws-btn--md"
                    to={next}
                    onOpen={() => onOpen(next)}
                  >
                    <Icon name="arrow-right" />
                    <span className="tsws-btn__label">Next task</span>
                  </ScreenLink>
                )}
                <BackLink back={back} />
              </div>
              <p>On a shared computer, sign out when you are done.</p>
            </>
          ) : (
            <>
              {wasOpen && (
                <TaskNoteInPlace title="This task was closed while you had it open.">
                  <p>
                    You didn't sign it here, and what you typed wasn't saved.
                  </p>
                </TaskNoteInPlace>
              )}
              <State task={task} />
              <BackLink back={back} />
            </>
          )}
        </div>
      )}
    </>
  );
}

function Signed({
  heading,
  at,
  focus,
}: {
  heading: string;
  at: number | null;
  /** They were on the page as it happened. */
  focus: boolean;
}) {
  const when = at === null ? "" : dayAndTime(at);
  return (
    <>
      <StepName focus={focus}>{heading}</StepName>
      <TaskNote tone="good" title="Your signature is saved.">
        {when && (
          <p>
            {when.charAt(0).toUpperCase()}
            {when.slice(1)}, Central time.
          </p>
        )}
      </TaskNote>
    </>
  );
}

/** What the person does with an open paper. It holds all they ticked and typed,
 * so that is gone once the paper closes. */
function Steps({
  token,
  task,
  back,
  onOpen,
  onSent,
  onSigned,
}: Pick<TaskPageProps, "token" | "task" | "back" | "onOpen"> & {
  onSent: (act: Sent["act"]) => void;
  onSigned: (at: number) => void;
}) {
  const consent = useQuery(api.signing.currentConsent, { token });
  const me = useQuery(api.people.me, { token });
  /** Whether signing is on. The server says so only for a paper to sign. */
  const on = useQuery(
    api.signing.isOn,
    task.kind === "sign" ? { token, assignmentId: task.assignmentId } : "skip",
  );
  const loading = on === undefined && task.kind === "sign";
  const { url } = useConvex();
  const openPaper = useAction(api.papers.open);
  const [step, setStep] = useState<Step>(1);
  /** They have been to another step, so a new one takes the focus. */
  const [moved, setMoved] = useState(false);
  /** The wording they ticked, not just that they did. */
  const [agreedTo, setAgreedTo] = useState<string | null>(null);
  const [reworded, setReworded] = useState(false);
  const [tickMissing, setTickMissing] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  /** The statement they ticked, not just that they did. */
  const [ticked, setTicked] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [refusedName, setRefusedName] = useState("");
  /** Why they have to do something with the paper first. */
  const [note, setNote] = useState<PdfFault | null>(null);
  /** The server's answer to Sign, which can come before `on` changes. */
  const [paused, setPaused] = useState<PdfFault | null>(null);
  const [wasOn, setWasOn] = useState(on);
  /** They had the steps on screen. */
  const [begun, setBegun] = useState(false);
  const [tries, setTries] = useState<Tries>({
    passwordOk: false,
    unclear: false,
  });
  const work = useWork();
  const tick = useRef<HTMLDivElement>(null);
  const paperCard = useRef<HTMLDivElement>(null);
  const pdf = usePdf(
    async () => {
      const { assignmentId } = task;
      // The server counts a password only for the file it sent last. Also when
      // no answer comes, it may have sent one.
      setTries((now) => ({ ...now, passwordOk: false }));
      try {
        return await openPaper({ token, assignmentId });
      } catch (err) {
        // It opens no paper that was signed meanwhile, here or in another tab.
        if (err instanceof ConvexError) {
          const signedAt = await signedNow(url, token, assignmentId);
          if (typeof signedAt === "number") onSigned(signedAt);
        }
        throw err;
      }
    },
    {
      title: task.title,
      onSent: ({ file: _, ...paper }) => {
        setSent(paper);
        onSent(paper.act);
        setNote(null);
      },
    },
  );

  const goTo = (next: Step) => {
    setStep(next);
    setMoved(true);
  };
  if (on !== wasOn) {
    setWasOn(on);
    if (on && wasOn === false) {
      setPaused(null);
      setMoved(true);
    }
  }
  if (!begun && !loading && on !== false) setBegun(true);
  if (consent && agreedTo !== null && agreedTo !== consent.sha256) {
    setAgreedTo(null);
    setReworded(true);
    if (step !== 1) goTo(1);
  }
  if (sent && ticked !== null && ticked !== keyOf(sent)) {
    setTicked(null);
    setNote({ title: "The document has changed. Read it and tick it again." });
    if (step === 3) goTo(2);
  }

  const askForPaper = (why: PdfFault) => {
    pdf.dropFault();
    setNote(why);
  };
  const stepBack = (to: Step) => {
    if (!work.busy) goTo(to);
  };
  const onRefused = (refusal: Refusal) => {
    if (refusal.at === "paused") return setPaused(refusal);
    if (refusal.at === "consent") {
      setAgreedTo(null);
      setReworded(true);
      return goTo(1);
    }
    if (refusal.at === "name") setRefusedName(refusal.title);
    else {
      setSent(null);
      setTicked(null);
      askForPaper(refusal);
    }
    goTo(2);
  };

  const goOn = () => {
    if (agreedTo !== null) return goTo(2);
    setTickMissing(true);
    tick.current?.querySelector("input")?.focus();
  };

  const card = (
    <div className="adm-split__side" ref={paperCard}>
      <PaperCard
        title={task.title}
        sent={sent}
        pdf={pdf}
        note={note}
        // A file sent now would make the password not count for this try.
        wait={work.busy}
      />
    </div>
  );
  if (loading) {
    return (
      <div className="adm-split ob-first">
        {card}
        <div className="adm-split__main">
          <LoadingState rows={3} />
        </div>
      </div>
    );
  }
  // While they wait for an answer, or have an unclear one, that comes first.
  const off = on === false && !work.busy && !tries.unclear;
  if (paused || off) {
    const started = moved || agreedTo !== null;
    const { title, help } = paused ?? {
      title: "Signing here is paused.",
      help: started ? NOT_SIGNED : undefined,
    };
    // Where nothing was on screen before it, it leaves the focus alone.
    const Note = begun ? TaskNoteInPlace : TaskNote;
    return (
      <div className="adm-split ob-first">
        {card}
        <div className="adm-split__main ob-ended">
          <Note title={title}>{help && <p>{help}</p>}</Note>
          <PreferPaper />
          <p>Pay you have earned doesn't depend on this.</p>
          <BackLink back={back} />
        </div>
      </div>
    );
  }
  if (step === 1) {
    return (
      <div className="adm-split ob-first">
        {card}
        <div className="adm-split__main">
          <StepHead key={step} step={step} focus={moved} />
          {reworded && (
            <TaskNote
              tone="problem"
              title="The wording about signing electronically has changed. Please read it and tick it again."
            />
          )}
          {consent === undefined ? (
            <LoadingState rows={3} />
          ) : (
            <>
              <p className="ob-legal">
                {/* Each sentence on a line of its own. No word changes. */}
                {consent.wording.replaceAll(". ", ".\n")}
              </p>
              <div ref={tick}>
                <Checkbox
                  label="I agree to sign electronically"
                  describedBy={tickMissing ? "consent-missing" : undefined}
                  checked={agreedTo !== null}
                  onChange={(checked) => {
                    setAgreedTo(checked ? consent.sha256 : null);
                    setTickMissing(false);
                    if (checked) setReworded(false);
                  }}
                />
                <TickMissing id="consent-missing" show={tickMissing} />
              </div>
              <div className="ob-buttons">
                <Button onClick={goOn} iconRight={<Icon name="arrow-right" />}>
                  Continue
                </Button>
              </div>
            </>
          )}
          <PreferPaper />
        </div>
      </div>
    );
  }
  const before = step === 3 ? 2 : 1;
  return (
    <>
      <StepHead key={step} step={step} focus={moved}>
        <Button
          variant="quiet"
          iconLeft={<Icon name="arrow-left" />}
          onClick={() => stepBack(before)}
          {...buttonState("back", { doing: work.doing, working: work.busy })}
        >
          Step {before}
        </Button>
      </StepHead>
      <div className="adm-split">
        {card}
        <div className="adm-split__main">
          {step === 3 && sent && consent && !me ? (
            <LoadingState rows={5} />
          ) : step === 3 && sent && consent && me ? (
            <CheckStep
              token={token}
              task={task}
              paper={sent}
              consent={consent}
              name={tidyName(name)}
              account={me}
              back={back}
              work={work}
              wait={pdf.doing !== null}
              tries={tries}
              onTries={setTries}
              onSigned={onSigned}
              onRefused={onRefused}
              onBack={() => stepBack(2)}
            />
          ) : (
            <NameStep
              paper={sent}
              ticked={ticked !== null}
              onTick={(checked) => {
                setTicked(checked && sent ? keyOf(sent) : null);
                if (checked) setNote(null);
              }}
              name={name}
              onName={(typed) => {
                setName(typed);
                setRefusedName("");
              }}
              refusedName={refusedName}
              onReview={() => goTo(3)}
              // Their profile is closed to them while they are locked.
              onProfile={
                me && !me.locked ? () => onOpen({ name: "profile" }) : undefined
              }
              onNoPaper={() => {
                askForPaper({ title: NOT_OPENED });
                paperCard.current?.querySelector("button")?.focus();
              }}
            />
          )}
          <PreferPaper />
        </div>
      </div>
    </>
  );
}

/** Text only: it sends nothing. */
const PreferPaper = () => (
  <p className="ob-prefer-paper">
    Prefer paper or don't want to sign? Ask the owner.
  </p>
);

function StepHead({
  step,
  focus,
  children,
}: {
  step: Step;
  focus: boolean;
  /** The button to the step before. */
  children?: ReactNode;
}) {
  return (
    <div className="ob-step">
      {children}
      <StepName focus={focus}>
        <span className="ob-step__count">Step {step} of 3</span>
        <span className="admin-sr-only">:</span> {STEPS[step]}
      </StepName>
    </div>
  );
}

function StepName({
  focus,
  children,
}: {
  focus: boolean;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Only as it opens: a new step has a new heading.
  const onOpen = useRef(focus);
  useEffect(() => {
    if (onOpen.current) heading.current?.focus();
  }, []);
  return (
    <h2 className="ob-step__name" ref={heading} tabIndex={-1}>
      {children}
    </h2>
  );
}

const dayAndTime = (at: number) =>
  `${formatDay(at) === formatDay(Date.now()) ? "today" : `on ${formatDay(at)}`} at ${formatClock(at)}`;

/** The paper itself. The site only knows that it sent it, not that anybody
 * read it. */
function PaperCard({
  title,
  sent,
  pdf,
  note,
  wait,
}: {
  title: string;
  sent: Sent | null;
  pdf: ReturnType<typeof usePdf>;
  note: PdfFault | null;
  wait: boolean;
}) {
  const fault = pdf.fault ?? note;
  return (
    <section className="admin-card ob-paper" aria-label="Document">
      <div className="ob-paper__what">
        <Icon name="file-text" />
        <div>
          <p className="ob-paper__title">{title}</p>
          {sent && <p>Edition {sent.editionLabel}</p>}
          <p>PDF{sent && `, ${countOf(sent.pages, "page")}`}</p>
        </div>
      </div>
      <p role="status">
        {sent
          ? `The site sent you this file ${dayAndTime(sent.releasedAt)}.`
          : "Open it before you sign."}
      </p>
      {fault && (
        <TaskNote tone="problem" title={fault.title}>
          {fault.help && <p>{fault.help}</p>}
        </TaskNote>
      )}
      <PdfButtons pdf={pdf} wait={wait} />
    </section>
  );
}
