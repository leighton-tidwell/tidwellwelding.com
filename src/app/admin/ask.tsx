"use client";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ds";
import { focusScreenHeading } from "./focus";
import { ReasonForm, type Why } from "./reason-form";

export type FormProps = {
  /** Runs the work, which resolves true once it is done. If not, `failure`
   * says why. */
  onSend: (
    work: () => Promise<boolean>,
    failure: { readonly current: string },
  ) => void;
  onCancel: () => void;
};

/** A question or a notice over the page. Without `no`, it only informs. */
export type Question = {
  text: string;
  /** What else to know before answering, under the question. */
  more?: string;
  yes: string;
  no?: string;
  onYes?: () => void;
  /** Runs on a no, and when the question is dropped unanswered. */
  onNo?: () => void;
  /** What a notice says instead once the session it was about has ended,
   * because the next person at this device may be the one who reads it. */
  afterwards?: string;
  /** Asks for a reason too. A yes sends it, and the question stays until the
   * server has taken it. */
  why?: Why;
  /** The same with boxes and buttons of its own, `no` among them. */
  form?: (props: FormProps) => ReactNode;
  /** Whether what it says is still so. Without this it stands until answered. */
  holds?: () => boolean;
  /** What takes its place when sending the reason failed, or nothing when the
   * question itself says so. */
  onFailed?: (failure: string) => Question | undefined;
};

/** Waiting to be answered, the oldest on screen. */
let waiting: readonly Question[] = [];
const watchers = new Set<() => void>();
/** The one whose reason is on its way to the server. */
let sending: Question | null = null;
/** What had the focus before the first of the questions now open. */
let asker: HTMLElement | null = null;

function setWaiting(next: readonly Question[]) {
  waiting = next;
  for (const changed of watchers) changed();
}

/**
 * Asks in the page instead of with `window.confirm`: a browser can mute its
 * own prompts, and then the button that asked would silently do nothing.
 * Asking the same thing again replaces the first, so it is never asked twice.
 */
export function ask(question: Question) {
  const focused = document.activeElement;
  if (!asker && focused instanceof HTMLElement && focused !== document.body) {
    asker = focused;
  }
  const same = waiting.find((q) => q.text === question.text);
  setWaiting([
    ...waiting.filter((q) => q !== same),
    // The first one is still owed its answer.
    same?.onNo && !question.onNo ? { ...question, onNo: same.onNo } : question,
  ]);
}

/** Puts another question where one is open, or none, without an answer to it:
 * neither `onYes` nor `onNo` runs. */
export function replaceQuestion(old: Question, next?: Question) {
  setWaiting(waiting.flatMap((q) => (q === old ? (next ?? []) : q)));
}

/** What gets the focus back once nothing is over the page, or null when nothing
 * is. */
export const focusUnderneath = () => (isAsking() ? asker : null);

/** For when that is gone: gives the focus to this instead. */
export function returnFocusTo(next: HTMLElement | null) {
  asker = next;
}

/** Whether anything is over the page now. */
export const isAsking = () => waiting.length > 0;

function keepOnly(keep: (question: Question) => boolean) {
  const dropped = waiting.filter((q) => !keep(q));
  if (dropped.length === 0) return;
  setWaiting(waiting.filter(keep));
  for (const question of dropped) question.onNo?.();
}

/** For when a session starts or ends: drops the questions. A notice stays until
 * it is read, in words that suit whoever reads it. */
export function dropQuestions() {
  keepOnly((q) => q.no === undefined);
  if (waiting.some((q) => q.afterwards)) {
    setWaiting(
      waiting.map(({ afterwards, ...q }) =>
        afterwards ? { ...q, text: afterwards } : q,
      ),
    );
  }
}

/** Drops the questions that no longer make sense, such as when a save finished
 * while its form was being asked about. The change that one is making itself
 * does not drop it. */
export const recheckQuestions = () =>
  keepOnly((q) => q === sending || (q.holds?.() ?? true));

/** Asks why before something is undone or put away. The question goes with the
 * screen that asked, or Back would leave it over another one. When that screen
 * goes while the reason is on its way, a failure is told in a notice instead,
 * which `failedAway` can word for whoever is on another screen by then. */
export function useAskWhy() {
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      recheckQuestions();
    };
  }, []);
  return useCallback(
    ({
      failedAway,
      ...question
    }: Omit<Question, "no" | "afterwards" | "onFailed"> & {
      failedAway?: (failure: string) => string;
    } & ({ why: Why } | { form: NonNullable<Question["form"]> })) =>
      ask({
        ...question,
        no: "Cancel",
        holds: () => here.current && (question.holds?.() ?? true),
        onFailed: (failure) =>
          here.current
            ? undefined
            : {
                text:
                  failedAway?.(failure) ??
                  `“${question.yes}” may not have gone through. Open it again to check.`,
                yes: "OK",
                afterwards:
                  "A change made here before signing out may not have been saved.",
              },
      }),
    [],
  );
}

/** Shows what `ask` was given. The console renders it once, over any screen. */
export function Questions() {
  const question = useSyncExternalStore(
    (changed) => {
      watchers.add(changed);
      return () => watchers.delete(changed);
    },
    () => waiting[0],
    () => undefined,
  );
  useEffect(() => {
    if (question) return;
    // The browser gives the focus back itself after one question it closed,
    // but not after two in a row, nor after one that was dropped.
    if (asker && document.activeElement === document.body) {
      if (asker.isConnected) asker.focus();
      // It is gone, or hidden, like a section in the phone menu now closed.
      if (document.activeElement === document.body) focusScreenHeading();
    }
    asker = null;
  }, [question]);
  return question ? (
    <QuestionDialog key={question.text} question={question} />
  ) : null;
}

function QuestionDialog({ question }: { question: Question }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const words = useRef<HTMLHeadingElement & HTMLParagraphElement>(null);
  // Also when the same thing is asked again just as the dialog closed.
  useEffect(() => {
    if (dialog.current?.open !== false) return;
    dialog.current.showModal();
    // A notice opens by itself, maybe while they type. With the focus on its
    // button, the next space or Enter would close it unread.
    // A form of its own starts at its heading too, with more than one line to
    // read before the box.
    if (question.no === undefined || question.form) words.current?.focus();
  }, [question]);
  const { text, more, yes, no, why, form, onYes, onNo } = question;
  // Over a form it is a heading; on its own it is all there is to read.
  const hasForm = Boolean(why || form);
  const Words = hasForm ? "h2" : "p";

  // Not left to the close event: it comes a moment later, and by then the same
  // thing may be asked again and must not be taken as answered.
  function answer(agreed: boolean) {
    if (!waiting.includes(question)) return;
    setWaiting(waiting.filter((q) => q !== question));
    // This gives the focus back, so it goes before `onYes`, which may move it.
    dialog.current?.close();
    if (agreed) onYes?.();
    else onNo?.();
  }

  const send: FormProps["onSend"] = async (work, failure) => {
    // A second press would end the wait for the first, and let Escape close it.
    if (sending === question) return;
    sending = question;
    const done = await work();
    // Another one can be on its way by now, for the next person signed in.
    if (sending === question) sending = null;
    if (done) {
      answer(true);
      return;
    }
    const notice = question.onFailed?.(failure.current);
    if (notice) replaceQuestion(question, notice);
    else recheckQuestions();
  };

  return (
    <dialog
      ref={dialog}
      className="adm adm-ask"
      role={hasForm ? undefined : "alertdialog"}
      aria-labelledby="adm-ask-text"
      aria-describedby={more ? "adm-ask-more" : undefined}
      // Escape closes it too, which is a no. Taken from the key press and not
      // the close event alone, or a save could sign them out in between.
      onCancel={() => {
        if (sending !== question) answer(false);
      }}
      onClose={(event) => {
        if (event.currentTarget.open) return;
        // Too late for a no. Its answer has to have somewhere to show.
        if (sending === question) event.currentTarget.showModal();
        else answer(false);
      }}
    >
      <Words
        id="adm-ask-text"
        className="adm-focus-start"
        ref={words}
        // Only on a notice: in a question a browser would pick the words, as the
        // first thing that can take the focus, and not the safe answer.
        tabIndex={no === undefined || form ? -1 : undefined}
      >
        {text}
      </Words>
      {more ? (
        <p id="adm-ask-more" className="adm-ask__more">
          {more}
        </p>
      ) : null}
      {form ? (
        form({
          onSend: send,
          onCancel: () => answer(false),
        })
      ) : why && no ? (
        <ReasonForm
          why={why}
          yes={yes}
          no={no}
          onSend={send}
          onCancel={() => answer(false)}
        />
      ) : (
        // The safe answer is first, so it is the one that gets the focus.
        <div className="admin-actions">
          {no ? <Button onClick={() => answer(false)}>{no}</Button> : null}
          <Button
            variant={no ? "secondary" : "primary"}
            onClick={() => answer(true)}
          >
            {yes}
          </Button>
        </div>
      )}
    </dialog>
  );
}
