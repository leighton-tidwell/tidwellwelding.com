"use client";

import { useId, useState } from "react";
import { Button, Input } from "@/components/ds";
import { MAX_REASON_CHARS, saysWhy } from "../../../convex/lib/reason";
import type { FormProps } from "./ask";
import { useDateGate } from "./date-field";
import { formatDay } from "./figures";
import { useSlow } from "./use-slow";
import { useWork } from "./use-work";

const NO_ANSWER =
  "We didn't get an answer. Check the connection, then try again. Doing it twice won't save it twice.";
const LEAVE_OUT =
  "Leave out medical details and Social Security, tax or card numbers.";

const usedBy = (reason: string) => reason.trim().length;

function tooLong(reason: string): string | null {
  const over = usedBy(reason) - MAX_REASON_CHARS;
  if (over <= 0) return null;
  const chars = over === 1 ? "1 character" : `${over} characters`;
  return `${chars} too many. The most is ${MAX_REASON_CHARS}.`;
}

function problemOf(reason: string): string | null {
  if (reason.trim() === "") return "Say why.";
  if (!saysWhy(reason)) return "Too short. Say why in a few words.";
  return tooLong(reason);
}

/** Read out as the end comes near, and not at every letter. */
function warningOf(reason: string): string {
  const left = MAX_REASON_CHARS - usedBy(reason);
  if (left < 0) return `Too long. The most is ${MAX_REASON_CHARS} characters.`;
  const mark = [0, 10, 50].find((most) => left <= most);
  return mark === undefined ? "" : `${mark} characters left at most.`;
}

/** The box and buttons of "Close this task" (ask.tsx). It stays, with what was
 * typed, until the server has taken the reason. */
export function CloseTaskForm({
  isTaxForm,
  close,
  onSend,
  onCancel,
}: {
  isTaxForm: boolean;
  /** Rejects when the server refuses. */
  close: (reason: string) => Promise<unknown>;
} & FormProps) {
  const box = useId();
  const gate = useDateGate();
  const { busy, error, failure, setError, run } = useWork();
  const slow = useSlow(busy);
  const [reason, setReason] = useState("");
  const [typedAt, setTypedAt] = useState(0);
  const [today] = useState(() => formatDay(Date.now()));
  const problem = problemOf(reason);
  const over = tooLong(reason);
  const shown = gate.attempt > typedAt ? problem : null;

  const send = () => {
    if (busy) return;
    if (!gate.ready([{ id: box, problem }])) return;
    onSend(async () => {
      const done = await run(() => close(reason), NO_ANSWER);
      if (!done) document.getElementById(box)?.focus();
      return done;
    }, failure);
  };

  return (
    <form
      className="admin-fields admin-fields--stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <Input
        id={box}
        label="Why are you closing it?"
        value={reason}
        onChange={(next) => {
          setTypedAt(gate.attempt);
          setError("");
          setReason(next);
        }}
        multiline
        rows={3}
        required
        // No maxLength: that would cut off the end of a pasted one unsaid.
        under={
          <>
            {over && shown ? null : (
              <p className="admin-note">
                {over ?? `${usedBy(reason)} of ${MAX_REASON_CHARS}`}
              </p>
            )}
            <span className="admin-sr-only" role="status">
              {warningOf(reason)}
            </span>
          </>
        }
        hint={
          <>
            {LEAVE_OUT}{" "}
            {isTaxForm
              ? "Say why they don't need it here. Don't type a tax number."
              : `For example: Signed on paper on ${today}, kept in the office file.`}
          </>
        }
        keepHint
        error={shown || error || undefined}
      />
      <p className="admin-note">
        They see that it was closed, by you and when. Not why.
      </p>
      {/* The page says this too (SlowSave), but nothing under a dialog is read. */}
      <div role="status">
        {slow ? (
          <p className="admin-note">Not saved yet. Keep this page open.</p>
        ) : busy ? (
          <span className="admin-sr-only">Saving…</span>
        ) : null}
      </div>
      <div className="admin-actions admin-actions--flush">
        <Button
          variant="secondary"
          ariaDisabled={busy}
          onClick={() => {
            // While it saves there is nothing left to cancel.
            if (!busy) onCancel();
          }}
        >
          Keep the task
        </Button>
        <Button type="submit" ariaBusy={busy}>
          {busy ? "Saving…" : "Close this task"}
        </Button>
      </div>
    </form>
  );
}
