"use client";

import { type RefObject, useId, useState } from "react";
import { Button, Input, Select } from "@/components/ds";
import {
  ARCHIVE_REASONS,
  type ArchiveReason,
  MAX_REASON_CHARS,
  saysWhy,
} from "../../../convex/lib/reason";
import { useDateGate } from "./date-field";
import { useSlow } from "./use-slow";
import { useWork } from "./use-work";

const charsLeft = (reason: string) => MAX_REASON_CHARS - reason.trim().length;

const count = (chars: number) =>
  chars === 1 ? "1 character" : `${chars} characters`;

const lengthProblem = (reason: string) =>
  charsLeft(reason) < 0
    ? `Too long. Keep it to ${MAX_REASON_CHARS} characters.`
    : null;

export const reasonProblem = (reason: string, missing = "Enter a reason.") =>
  saysWhy(reason)
    ? lengthProblem(reason)
    : reason.trim()
      ? "Too short. Say why in a few words."
      : missing;

/** What the box says about the reason for a change to someone's hours. It is
 * kept on their timesheet, not in a record's History. */
export const TIMESHEET_READERS =
  "Saved with your name on their timesheet. Write it as if the worker will read it.";

const recordReaders = (noun: string) =>
  `Saved with your name. Anyone who can open this ${noun} can read it.`;

/** The box for a change that has to say why in the person's own words. What is
 * wrong shows once they try to go on, and goes as soon as they type: a message
 * that changed under their hands would be read out at every step. */
export function ReasonInput({
  id,
  label,
  value,
  onChange,
  required = true,
  problem = reasonProblem(value),
  attempt,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  /** Why it can't be sent like this, or null. */
  problem?: string | null;
  /** `attempt` from useDateGate: how often they tried to go on. */
  attempt: number;
  hint: string;
}) {
  const [typedAt, setTypedAt] = useState(0);
  const left = charsLeft(value);
  return (
    <Input
      id={id}
      label={label}
      value={value}
      onChange={(next) => {
        setTypedAt(attempt);
        onChange(next);
      }}
      multiline
      rows={2}
      required={required}
      // No maxLength: that would cut off the end of a pasted one unsaid.
      under={
        <>
          {left <= 50 ? (
            <p className="admin-note" aria-hidden="true">
              {left < 0 ? `${count(-left)} too many` : `${count(left)} left`}
            </p>
          ) : null}
          <span className="admin-sr-only" role="status">
            {left < 0 ? lengthProblem(value) : null}
          </span>
        </>
      }
      hint={hint}
      keepHint
      error={attempt > typedAt ? (problem ?? undefined) : undefined}
    />
  );
}

/** What was picked and typed, for the screen that asked: it outlives the
 * question when somebody else's change closes that. */
export type ReasonDraft = { pick: ArchiveReason["kind"] | ""; words: string };
export const NO_DRAFT: ReasonDraft = { pick: "", words: "" };
export const isDrafted = ({ pick, words }: ReasonDraft) =>
  pick !== "" || words.trim() !== "";

/** What a question that needs a reason does with it. `send` rejects when the
 * server refuses, and `fallback` is for a fault it did not word for people. */
export type Why = {
  /** "quote", "customer": whoever can open it can read the reason. */
  noun: string;
  fallback: string;
  draft: RefObject<ReasonDraft>;
} & (
  | { kind: "pick"; send: (reason: ArchiveReason) => Promise<unknown> }
  | {
      kind: "words";
      /** What a good reason looks like here. */
      example: string;
      send: (reason: string) => Promise<unknown>;
    }
);

const PICKS = Object.entries(ARCHIVE_REASONS).map(([value, label]) => ({
  value: value as ArchiveReason["kind"],
  label,
}));

/** The boxes and buttons of such a question (ask.tsx). It stays, with what was
 * typed, until the server has taken the reason. */
export function ReasonForm({
  why,
  yes,
  no,
  onSend,
  onCancel,
}: {
  why: Why;
  yes: string;
  no: string;
  /** Runs the work, which resolves true once it is done. If not, `failure`
   * says why. */
  onSend: (
    work: () => Promise<boolean>,
    failure: { readonly current: string },
  ) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const gate = useDateGate();
  const { busy, error, failure, run } = useWork();
  const [draft, setDraft] = useState(() => why.draft.current);
  // A note asked for only since Other was picked has not been tried without.
  const [pickedAt, setPickedAt] = useState(0);
  const { pick, words } = draft;
  const change = (next: Partial<ReasonDraft>) => {
    why.draft.current = { ...draft, ...next };
    setDraft(why.draft.current);
  };
  const boxes = { pick: `${id}-pick`, words: `${id}-words` };
  const pickProblem = why.kind === "pick" && !pick ? "Pick a reason." : null;
  const wordsProblem =
    why.kind === "words"
      ? reasonProblem(words)
      : pick === "other"
        ? reasonProblem(words, "Enter a note.")
        : lengthProblem(words);

  const send = () => {
    if (
      !gate.ready([
        { id: boxes.pick, problem: pickProblem },
        { id: boxes.words, problem: wordsProblem },
      ])
    ) {
      return;
    }
    onSend(
      () =>
        run(async () => {
          if (why.kind === "words") await why.send(words);
          else if (pick) await why.send({ kind: pick, note: words });
        }, why.fallback),
      failure,
    );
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
      {why.kind === "pick" ? (
        <>
          <Select
            id={boxes.pick}
            label="Reason"
            options={PICKS}
            placeholder="Pick a reason"
            value={pick}
            onChange={(value) => {
              setPickedAt(gate.attempt);
              change({ pick: value as ArchiveReason["kind"] });
            }}
            required
            error={gate.attempt > 0 ? (pickProblem ?? undefined) : undefined}
          />
          <ReasonInput
            id={boxes.words}
            label={pick === "other" ? "Note" : "Note (optional)"}
            value={words}
            onChange={(next) => change({ words: next })}
            required={pick === "other"}
            problem={gate.attempt > pickedAt ? wordsProblem : null}
            attempt={gate.attempt}
            hint={recordReaders(why.noun)}
          />
        </>
      ) : (
        <ReasonInput
          id={boxes.words}
          label="Reason"
          value={words}
          onChange={(next) => change({ words: next })}
          attempt={gate.attempt}
          hint={`For example: ${why.example}. ${recordReaders(why.noun)}`}
        />
      )}
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
      <SendButtons busy={busy} yes={yes} no={no} onCancel={onCancel} />
    </form>
  );
}

/** The end of a form in a question: both buttons, and what it says while it is on its
 * way to the server. */
export function SendButtons({
  busy,
  yes,
  no,
  onCancel,
  saving = "Saving…",
}: {
  busy: boolean;
  yes: string;
  no: string;
  onCancel: () => void;
  saving?: string;
}) {
  const slow = useSlow(busy);
  return (
    <>
      {/* The page says this too (SlowSave), but nothing under a dialog is read. */}
      <div role="status">
        {slow ? (
          <p className="admin-note">Not saved yet. Keep this page open.</p>
        ) : busy ? (
          <span className="admin-sr-only">{saving}</span>
        ) : null}
      </div>
      <div className="admin-actions admin-actions--flush">
        <Button
          ariaDisabled={busy}
          onClick={() => {
            // While it saves there is nothing left to cancel.
            if (!busy) onCancel();
          }}
          variant="secondary"
        >
          {no}
        </Button>
        <Button type="submit" ariaBusy={busy}>
          {busy ? saving : yes}
        </Button>
      </div>
    </>
  );
}
