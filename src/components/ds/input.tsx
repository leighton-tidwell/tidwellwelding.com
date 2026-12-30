"use client";

import {
  type ChangeEvent,
  type CSSProperties,
  type HTMLInputTypeAttribute,
  type ReactNode,
  useContext,
  useId,
  useState,
} from "react";
import { ReadOnlyField, ReadOnlyFields } from "./read-only";

export type InputProps = {
  label?: ReactNode;
  hint?: ReactNode;
  /** The id of a note elsewhere that is about this box too. */
  describedBy?: string;
  error?: ReactNode;
  /** Keeps the hint under an error, for a hint that helps to put it right. */
  keepHint?: boolean;
  required?: boolean;
  size?: "sm" | "md" | "lg";
  /** Renders a textarea. */
  multiline?: boolean;
  rows?: number;
  /** Leading adornment inside the plate, e.g. "$" or an <Icon />. */
  adornment?: ReactNode;
  value?: string;
  defaultValue?: string;
  /** Receives the string value first; the raw event second. */
  onChange?: (
    value: string,
    event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => void;
  placeholder?: string;
  type?: HTMLInputTypeAttribute;
  name?: string;
  id?: string;
  disabled?: boolean;
  autoComplete?: string;
  inputMode?:
    | "text"
    | "tel"
    | "email"
    | "numeric"
    | "decimal"
    | "search"
    | "url";
  /** Off for what isn't prose, such as a password that is shown. */
  spellCheck?: boolean;
  autoCapitalize?: "none";
  maxLength?: number;
  /** Bounds for date and number inputs; a date picker stops at them. */
  min?: string;
  max?: string;
  onKeyUp?: () => void;
  onBlur?: () => void;
  /** Shown right under the box, above the hint or error. */
  under?: ReactNode;
  className?: string;
  style?: CSSProperties;
};

export default function Input({
  label,
  hint,
  describedBy,
  error,
  keepHint = false,
  required = false,
  size = "md",
  multiline = false,
  rows = 4,
  adornment,
  value,
  defaultValue,
  onChange,
  placeholder,
  type = "text",
  name,
  id,
  disabled = false,
  autoComplete,
  inputMode,
  spellCheck,
  autoCapitalize,
  maxLength,
  min,
  max,
  onKeyUp,
  onBlur,
  under,
  className,
  style,
}: InputProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const [focused, setFocused] = useState(false);
  const readOnly = useContext(ReadOnlyFields);

  if (readOnly) {
    return (
      <ReadOnlyField label={label} className={className}>
        {value ? (
          <>
            {adornment}
            {value}
          </>
        ) : null}
      </ReadOnlyField>
    );
  }

  const hintShown = Boolean(hint) && (!error || keepHint);

  const controlClasses = [
    "tsws-control",
    focused ? "tsws-control--focused" : null,
    error ? "tsws-control--error" : null,
    disabled ? "tsws-control--disabled" : null,
    size !== "md" ? `tsws-control--${size}` : null,
  ]
    .filter(Boolean)
    .join(" ");

  const shared = {
    id: fieldId,
    className: "tsws-control__input",
    name,
    placeholder,
    disabled,
    required,
    maxLength,
    value,
    defaultValue,
    "aria-invalid": error ? true : undefined,
    "aria-describedby":
      [
        error ? `${fieldId}-error` : null,
        hintShown ? `${fieldId}-hint` : null,
        describedBy,
      ]
        .filter(Boolean)
        .join(" ") || undefined,
    onFocus: () => setFocused(true),
    onKeyUp,
    onBlur: () => {
      setFocused(false);
      onBlur?.();
    },
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange?.(event.target.value, event),
  };

  return (
    <div
      className={className ? `tsws-field ${className}` : "tsws-field"}
      style={style}
    >
      {label ? (
        <label className="tsws-field__label" htmlFor={fieldId}>
          {label}
          {required ? (
            <span className="tsws-field__req" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      ) : null}
      <div className={controlClasses}>
        {adornment ? (
          <span className="tsws-control__adorn" aria-hidden="true">
            {adornment}
          </span>
        ) : null}
        {multiline ? (
          <textarea {...shared} rows={rows} />
        ) : (
          <input
            {...shared}
            type={type}
            autoComplete={autoComplete}
            inputMode={inputMode}
            spellCheck={spellCheck}
            autoCapitalize={autoCapitalize}
            min={min}
            max={max}
          />
        )}
        <span className="tsws-control__seam" aria-hidden="true" />
      </div>
      {under}
      {error ? (
        <div className="tsws-field__error" id={`${fieldId}-error`} role="alert">
          {error}
        </div>
      ) : null}
      {hintShown ? (
        <div className="tsws-field__hint" id={`${fieldId}-hint`}>
          {hint}
        </div>
      ) : null}
    </div>
  );
}

export { Input };
