"use client";

import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { Button, Input, ReadOnlyField, ReadOnlyFields } from "@/components/ds";
import { fromDateInputValue } from "@/lib/invoice-dates";
import { MAX_DAY, MIN_DAY } from "../../../convex/lib/dates";
import { formatDay } from "./figures";

/**
 * What a form holds for a date that is half typed ("03/__/2027"). The browser
 * gives "" for it, the same as for an empty box, so it would pass as "no date":
 * the form would look saved, and a save could clear the date it had. This is
 * not a date either, so `dayProblem` and `dayTimeProblem` refuse it.
 */
export const HALF_TYPED = "half-typed";

export type DateCheck = {
  /** The `id` of the DateField. */
  id: string;
  /** Why its value cannot be used, from convex/lib/dates.ts, or null. */
  problem: string | null;
};

/** Asked again at the save: a key still held down has not told the form yet. */
function isHalfTyped(id: string): boolean {
  const box = document.getElementById(id);
  return box instanceof HTMLInputElement && box.validity.badInput;
}

/**
 * The check a form runs before it saves. `ready` returns false while any of
 * the given boxes has a problem, shows every problem and moves the focus to the
 * first one. Pass `attempt` to each DateField as `reveal`.
 */
export function useDateGate() {
  const [attempt, setAttempt] = useState(0);
  const firstWrong = useRef<string | null>(null);
  // The problem is drawn by now, and it is under the box: a focus alone would
  // leave it behind the bar at the bottom of a phone.
  useEffect(() => {
    if (attempt === 0 || !firstWrong.current) return;
    const box = document.getElementById(firstWrong.current);
    (box?.closest(".tsws-field") ?? box)?.scrollIntoView({ block: "nearest" });
  }, [attempt]);
  const ready = useCallback((boxes: DateCheck[]) => {
    const first = boxes.find(
      (box) => box.problem !== null || isHalfTyped(box.id),
    );
    if (!first) return true;
    firstWrong.current = first.id;
    setAttempt((n) => n + 1);
    document.getElementById(first.id)?.focus();
    return false;
  }, []);
  /** For a form that stays open, empty, after it saved. */
  const reset = useCallback(() => setAttempt(0), []);
  return { attempt, ready, reset };
}

export type DateFieldProps = {
  /** Required, so the form's check can find the box and focus it. */
  id: string;
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  /** Why the value cannot be used, from convex/lib/dates.ts, or null. */
  problem: string | null;
  /** `attempt` from useDateGate: above 0 once Save, Download or Update status
   * found a problem, so it shows without waiting for the box to be left. */
  reveal?: number;
  hint?: ReactNode;
  /** The id of a note elsewhere that is about this box too. */
  describedBy?: string;
  /** A date and a time ("datetime-local") instead of a date alone. */
  withTime?: boolean;
  /** Earliest and latest the picker offers. Defaults to the app's year range. */
  min?: string;
  max?: string;
  required?: boolean;
  /** For a box that may be left empty: what that means, such as "No end date".
   * An empty date box can look filled in, as Safari shows today's date in it. */
  empty?: string;
  /** What the button that empties it says. A phone's picker may not have one. */
  remove?: string;
};

/**
 * Every date box in the admin console. The rules live in convex/lib/dates.ts;
 * this decides when to say so. A date is typed a digit at a time and passes
 * through years like 0002 on the way to 2027, so a problem waits until the box
 * is left, or its Save, Download or Update status button is pressed
 * (`useDateGate`). While it is being fixed the message stays, and goes once the
 * date is right. A form holding one needs `noValidate`, or the browser's own
 * bubble runs first.
 */
export default function DateField({
  id,
  label,
  value,
  onChange,
  problem,
  reveal = 0,
  hint,
  describedBy,
  withTime = false,
  min,
  max,
  required,
  empty,
  remove,
}: DateFieldProps) {
  const [left, setLeft] = useState(false);
  // While the box is typed in, the message there was when that began, or null.
  const [typing, setTyping] = useState<{ error: string | null } | null>(null);
  const [revealed, setRevealed] = useState(reveal);
  if (revealed !== reveal) {
    setRevealed(reveal);
    setTyping(null);
  }
  if (typing?.error && !problem) setTyping({ error: null });
  const error = typing ? typing.error : left || reveal > 0 ? problem : null;
  const emptyNote = useRef<HTMLParagraphElement>(null);
  // Enter can save while a digit is still held down, before `read` has run. The
  // form needs to know what stopped it, or it has no message to show. Before the
  // next key comes up, as `read` would take that for more typing.
  useLayoutEffect(() => {
    if (reveal > 0 && value !== HALF_TYPED && isHalfTyped(id)) {
      onChange(HALF_TYPED);
    }
  }, [reveal, value, id, onChange]);

  const day = withTime ? null : fromDateInputValue(value);
  if (useContext(ReadOnlyFields) && (day !== null || empty)) {
    return (
      <ReadOnlyField label={label}>
        {day === null ? empty : formatDay(day)}
      </ReadOnlyField>
    );
  }

  const isEmpty = value === "";
  /** The keys count too: half a date typed in an empty box is no change to the
   * browser. */
  const read = () => {
    const box = document.getElementById(id) as HTMLInputElement;
    const next = box.validity.badInput ? HALF_TYPED : box.value;
    if (next === value) return;
    setTyping((now) => now ?? { error });
    onChange(next);
  };

  return (
    <Input
      id={id}
      describedBy={
        [empty && isEmpty ? `${id}-empty` : null, describedBy]
          .filter(Boolean)
          .join(" ") || undefined
      }
      label={label}
      className={empty && isEmpty ? "admin-date--empty" : undefined}
      type={withTime ? "datetime-local" : "date"}
      // The browser keeps the half that is typed, and calls it "" as well.
      value={value === HALF_TYPED ? "" : value}
      onChange={read}
      onKeyUp={read}
      onBlur={() => {
        read();
        setTyping(null);
        setLeft(true);
      }}
      min={min ?? (withTime ? `${MIN_DAY}T00:00` : MIN_DAY)}
      max={max ?? (withTime ? `${MAX_DAY}T23:59` : MAX_DAY)}
      required={required}
      hint={hint}
      error={error ?? undefined}
      under={
        empty ? (
          <div className="admin-date__under">
            {isEmpty ? (
              <p
                className="admin-note"
                id={`${id}-empty`}
                ref={emptyNote}
                tabIndex={-1}
              >
                {empty}
              </p>
            ) : null}
            {day !== null && remove ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setTyping(null);
                  flushSync(() => onChange(""));
                  // Read out from here, in place of the button that is gone. In
                  // the box, the focus would open a phone's picker again.
                  emptyNote.current?.focus();
                }}
              >
                {remove}
              </Button>
            ) : null}
          </div>
        ) : undefined
      }
    />
  );
}
