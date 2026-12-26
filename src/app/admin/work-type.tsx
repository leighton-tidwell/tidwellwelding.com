"use client";

import { type ReactNode, useId } from "react";
import type { WorkType } from "../../../convex/lib/onboarding";

/** How someone works for the shop, in the words the console uses. */
export const WORK_TYPE_LABELS: Record<WorkType, string> = {
  employee: "On payroll",
  contractor: "Contractor",
};

const CHOICES: { value: WorkType; about: string }[] = [
  { value: "contractor", about: "Bills us for the work" },
  { value: "employee", about: "An employee of the shop" },
];

/** The two work types as radio cards. With "" neither is chosen: nothing is
 * stored, and the choice says so instead of guessing. */
export function WorkTypeChoice({
  id,
  legend,
  hint,
  error,
  value,
  onChange,
}: {
  /** Takes the focus when the choice is what is wrong. */
  id: string;
  legend: ReactNode;
  hint: string;
  error?: string;
  value: WorkType | "";
  onChange: (value: WorkType) => void;
}) {
  const name = useId();
  return (
    <fieldset
      id={id}
      className="adm-plain-group adm-choice"
      tabIndex={-1}
      aria-describedby={error ? `${id}-error ${id}-hint` : `${id}-hint`}
    >
      <legend>{legend}</legend>
      <p className="admin-note" id={`${id}-hint`}>
        {hint}
      </p>
      <div className="adm-choice__cards">
        {CHOICES.map((choice) => (
          <label
            key={choice.value}
            className="adm-option adm-radio adm-choice__card"
          >
            <input
              type="radio"
              name={name}
              value={choice.value}
              checked={value === choice.value}
              onChange={() => onChange(choice.value)}
            />
            <span className="adm-option__label">
              {WORK_TYPE_LABELS[choice.value]}{" "}
              <span className="admin-note adm-choice__about">
                {choice.about}
              </span>
            </span>
          </label>
        ))}
      </div>
      {error ? (
        <div className="tsws-field__error" id={`${id}-error`} role="alert">
          {error}
        </div>
      ) : null}
    </fieldset>
  );
}
