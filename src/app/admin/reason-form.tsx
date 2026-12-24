"use client";

import { useId, useState } from "react";
import { Button, Input, Select } from "@/components/ds";
import {
  ARCHIVE_REASONS,
  type ArchiveReason,
  MAX_REASON_CHARS,
  saysWhy,
} from "../../../convex/lib/reason";
import { useDateGate } from "./date-field";
import { useWork } from "./use-work";

export const reasonProblem = (reason: string) =>
  saysWhy(reason)
    ? null
    : reason.trim()
      ? "That is too short to explain it. Say why in a few words."
      : "Enter a reason.";

/** Who reads the reason for a change to someone's hours: it is kept on their
 * timesheet, not in a record's History. */
export const TIMESHEET_READERS =
  "The worker can read it, and so can anyone who can open their timesheet.";

/** The box for a change that has to say why in the person's own words. */
export function ReasonInput({
  id,
  label,
  example,
  value,
  onChange,
  reveal,
  readers = "Anyone who can open this record can read it.",
}: {
  id: string;
  label: string;
  /** What a good reason looks like here. */
  example: string;
  value: string;
  onChange: (value: string) => void;
  /** True once the person tried to go on without one. */
  reveal: boolean;
  /** Who will be able to read it, as a sentence. */
  readers?: string;
}) {
  return (
    <Input
      id={id}
      label={label}
      value={value}
      onChange={onChange}
      required
      maxLength={MAX_REASON_CHARS}
      hint={`Required. Say why, like: ${example}. Saved with your name and the time. ${readers}`}
      error={reveal ? (reasonProblem(value) ?? undefined) : undefined}
    />
  );
}

/** What a question that needs a reason does with it. `send` rejects when the
 * server refuses, and `fallback` is for a fault it did not word for people. */
export type Why = { fallback: string } & (
  | { kind: "pick"; send: (reason: ArchiveReason) => Promise<unknown> }
  | {
      kind: "words";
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
  /** Runs the work, which resolves true once it is done. */
  onSend: (work: () => Promise<boolean>) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const gate = useDateGate();
  const { busy, error, run } = useWork();
  const [pick, setPick] = useState<ArchiveReason["kind"] | "">("");
  const [words, setWords] = useState("");
  const boxes = { pick: `${id}-pick`, words: `${id}-words` };
  const needsWords = why.kind === "words" || pick === "other";
  const pickProblem = why.kind === "pick" && !pick ? "Pick a reason." : null;
  const wordsProblem = needsWords ? reasonProblem(words) : null;
  const reveal = gate.attempt > 0;

  const send = () => {
    if (
      !gate.ready([
        { id: boxes.pick, problem: pickProblem },
        { id: boxes.words, problem: wordsProblem },
      ])
    ) {
      return;
    }
    onSend(() =>
      run(async () => {
        if (why.kind === "words") await why.send(words);
        else if (pick) await why.send({ kind: pick, note: words });
      }, why.fallback),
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
            onChange={(value) => setPick(value as ArchiveReason["kind"])}
            required
            error={reveal ? (pickProblem ?? undefined) : undefined}
          />
          <Input
            id={boxes.words}
            label="Note"
            value={words}
            onChange={setWords}
            required={needsWords}
            maxLength={MAX_REASON_CHARS}
            hint={
              needsWords
                ? "Required for Other. Saved with your name and the time. Anyone who can open this record can read it."
                : "Optional. Saved with your name and the time. Anyone who can open this record can read it."
            }
            error={reveal ? (wordsProblem ?? undefined) : undefined}
          />
        </>
      ) : (
        <ReasonInput
          id={boxes.words}
          label="Reason"
          example={why.example}
          value={words}
          onChange={setWords}
          reveal={reveal}
        />
      )}
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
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
          {yes}
        </Button>
      </div>
    </form>
  );
}
