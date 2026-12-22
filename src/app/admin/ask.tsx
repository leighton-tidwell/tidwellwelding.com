"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ds";

/** A question or a notice over the page. Without `no`, it only informs. */
type Question = {
  text: string;
  yes: string;
  no?: string;
  onYes?: () => void;
  /** Whether what it says is still so. Without this it stands until answered. */
  holds?: () => boolean;
};

/** Waiting to be answered, the oldest on screen. */
let waiting: readonly Question[] = [];
const watchers = new Set<() => void>();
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
  setWaiting([...waiting.filter((q) => q.text !== question.text), question]);
}

/** Whether anything is over the page now. */
export const isAsking = () => waiting.length > 0;

function keepOnly(keep: (question: Question) => boolean) {
  const kept = waiting.filter(keep);
  if (kept.length < waiting.length) setWaiting(kept);
}

/** Drops the questions, for when a session starts or ends. A notice stays
 * until it is read. */
export const dropQuestions = () => keepOnly((q) => q.no === undefined);

/** Drops the questions whose reason has ended, such as a save that finished
 * while its form was being asked about. */
export const recheckQuestions = () => keepOnly((q) => q.holds?.() ?? true);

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
    if (document.activeElement === document.body) asker?.focus();
    asker = null;
  }, [question]);
  return question ? (
    <QuestionDialog key={question.text} question={question} />
  ) : null;
}

function QuestionDialog({ question }: { question: Question }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const { text, yes, no, onYes } = question;
  return (
    <dialog
      ref={dialog}
      className="adm adm-ask"
      role="alertdialog"
      aria-labelledby="adm-ask-text"
      // Closing first gives the focus back, so `onYes` may move it on. Escape
      // closes with no value, which is a no.
      onClose={(event) => {
        const agreed = event.currentTarget.returnValue === "yes";
        setWaiting(waiting.filter((q) => q !== question));
        if (agreed) onYes?.();
      }}
    >
      <p id="adm-ask-text">{text}</p>
      {/* The safe answer is first, so it is the one that gets the focus. */}
      <div className="admin-actions">
        {no ? (
          <Button onClick={() => dialog.current?.close()}>{no}</Button>
        ) : null}
        <Button
          variant={no ? "secondary" : "primary"}
          onClick={() => dialog.current?.close("yes")}
        >
          {yes}
        </Button>
      </div>
    </dialog>
  );
}
