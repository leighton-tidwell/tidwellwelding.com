"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ds";

/** A question or a notice over the page. Without `no`, it only informs. */
type Question = {
  text: string;
  yes: string;
  no?: string;
  onYes?: () => void;
};

/** Waiting to be answered, the oldest on screen. */
let waiting: readonly Question[] = [];
const watchers = new Set<() => void>();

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
  setWaiting([...waiting.filter((q) => q.text !== question.text), question]);
}

/** Drops what is still being asked, for when somebody else signs in. */
export function dropQuestions() {
  if (waiting.length > 0) setWaiting([]);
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
