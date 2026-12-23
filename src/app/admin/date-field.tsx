"use client";

import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Input, ReadOnlyField, ReadOnlyFields } from "@/components/ds";
import { fromDateInputValue } from "@/lib/invoice-dates";
import { MAX_DAY, MIN_DAY } from "../../../convex/lib/dates";
import { formatDay } from "./figures";

/**
 * A browser hands back "" for a date that is half typed ("03/__/2027"), the
 * same as for an empty box, so an unfinished date would pass as "no date" and
 * could clear a saved one. The box's own validity is what tells them apart.
 */
function isUnfinished(id: string): boolean {
  const box = document.getElementById(id);
  return box instanceof HTMLInputElement && box.validity.badInput;
}

export type DateCheck = {
  /** The `id` of the DateField. */
  id: string;
  /** Why its value cannot be used, from convex/lib/dates.ts, or null. */
  problem: string | null;
};

/**
 * The check a form runs before it saves. `ready` returns false while any of
 * the given boxes has a problem or a half-typed date, shows every problem and
 * moves the focus to the first one. Pass `attempt` to each DateField as
 * `reveal`.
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
      (box) => box.problem !== null || isUnfinished(box.id),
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
  /** `attempt` from useDateGate: above 0 once Save or Download found a
   * problem, so the problem shows without waiting for the box to be left. */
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
};

/**
 * Every date box in the admin console. The rules live in convex/lib/dates.ts;
 * this decides when to say so. A date is typed a digit at a time and passes
 * through years like 0002 on the way to 2027, so the problem waits until the
 * box is left, or its Save or Download button is pressed (`useDateGate`), then
 * stays current while it is fixed. A form holding one needs `noValidate`, or
 * the browser's own bubble runs first.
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
}: DateFieldProps) {
  const [left, setLeft] = useState(false);
  const [unfinished, setUnfinished] = useState(false);

  // Read again on each failed Save or Download; `reveal` counts them.
  useEffect(() => {
    if (reveal > 0) setUnfinished(isUnfinished(id));
  }, [reveal, id]);

  const day = withTime ? null : fromDateInputValue(value);
  if (useContext(ReadOnlyFields) && day !== null) {
    return <ReadOnlyField label={label}>{formatDay(day)}</ReadOnlyField>;
  }

  const shown = unfinished
    ? withTime
      ? "Enter a full date and time."
      : "Enter a full date, like 03/14/2027."
    : problem;

  return (
    <Input
      id={id}
      describedBy={describedBy}
      label={label}
      type={withTime ? "datetime-local" : "date"}
      value={value}
      onChange={(next) => {
        setUnfinished(isUnfinished(id));
        onChange(next);
      }}
      onBlur={() => {
        setLeft(true);
        setUnfinished(isUnfinished(id));
      }}
      min={min ?? (withTime ? `${MIN_DAY}T00:00` : MIN_DAY)}
      max={max ?? (withTime ? `${MAX_DAY}T23:59` : MAX_DAY)}
      required={required}
      hint={hint}
      error={(left || reveal > 0) && shown ? shown : undefined}
    />
  );
}
