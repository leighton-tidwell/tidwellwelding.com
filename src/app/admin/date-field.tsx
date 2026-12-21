"use client";

import { type ReactNode, useState } from "react";
import { Input } from "@/components/ds";
import { MAX_DAY, MIN_DAY } from "../../../convex/lib/dates";

export type DateFieldProps = {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  /** Why the value cannot be used, from convex/lib/dates.ts, or null. */
  problem: string | null;
  /** Show the problem now: the form was submitted with it still there. */
  reveal?: boolean;
  hint?: ReactNode;
  /** A date and a time ("datetime-local") instead of a date alone. */
  withTime?: boolean;
  /** Earliest and latest the picker offers. Defaults to the app's year range. */
  min?: string;
  max?: string;
  id?: string;
  required?: boolean;
};

/**
 * Every date box in the admin console. The rules live in convex/lib/dates.ts;
 * this decides when to say so. A date is typed a digit at a time and passes
 * through years like 0002 on the way to 2027, so the problem waits until the
 * box is left (or the form is submitted), then stays current while it is fixed.
 */
export default function DateField({
  label,
  value,
  onChange,
  problem,
  reveal = false,
  hint,
  withTime = false,
  min,
  max,
  id,
  required,
}: DateFieldProps) {
  const [left, setLeft] = useState(false);
  return (
    <Input
      id={id}
      label={label}
      type={withTime ? "datetime-local" : "date"}
      value={value}
      onChange={onChange}
      onBlur={() => setLeft(true)}
      min={min ?? (withTime ? `${MIN_DAY}T00:00` : MIN_DAY)}
      max={max ?? (withTime ? `${MAX_DAY}T23:59` : MAX_DAY)}
      required={required}
      hint={hint}
      error={(left || reveal) && problem ? problem : undefined}
    />
  );
}
