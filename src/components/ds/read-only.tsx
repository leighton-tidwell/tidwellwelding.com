"use client";

import { createContext, type ReactNode } from "react";

/** Whether the boxes inside only show what they hold. A disabled box cuts off
 * long words and the keyboard cannot reach them, so they become plain text. */
export const ReadOnlyFields = createContext(false);

export function ReadOnlyField({
  label,
  className,
  children,
}: {
  label?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className ? `tsws-field ${className}` : "tsws-field"}>
      {label ? <span className="tsws-field__label">{label}</span> : null}
      <span className="tsws-field__text">{children || "None"}</span>
    </div>
  );
}
