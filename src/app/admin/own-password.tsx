"use client";

import { useEffect, useState } from "react";
import { Input } from "@/components/ds";
import type { PasswordRefused } from "../../../convex/accounts";
import { inHowLong } from "../../../convex/lib/accountLinks";
import {
  needsOwnPassword,
  roleNeedsPassword,
} from "../../../convex/lib/accountRules";
import type { Role } from "../../../convex/lib/permissions";

export const isRefused = (result: unknown): result is PasswordRefused =>
  typeof result === "object" && result !== null && "password" in result;

export const refusedText = (refused: PasswordRefused) =>
  refused.password === "limited"
    ? `Too many password checks. Try again ${inHowLong(refused.retryAt, Date.now())}.`
    : "That is not your password. Nothing was changed.";

/** Why a role takes your own password, or null when it doesn't. */
export function rolePasswordHint(
  mine: Role,
  given: Role | null,
  whose: "this" | "their" = "this",
): string | null {
  if (!roleNeedsPassword(mine, given)) return null;
  return needsOwnPassword(mine, given)
    ? `Needed because ${whose} role is the same as yours or higher.`
    : `Needed because ${whose} role can manage accounts.`;
}

/** The box for your own password, for a form that asks for it only sometimes. */
export function useOwnPassword({
  id,
  hint,
  attempt,
  run: { busy, refused, clear },
  email,
}: {
  id: string;
  /** Why it is needed. Null shows no box and sends no password. */
  hint: string | null;
  /** From the form's useDateGate. */
  attempt: number;
  /** From the form's useRun. */
  run: { busy: boolean; refused: string; clear: () => void };
  /** Your own, for a form with other text boxes: a browser that fills in the
   * password then doesn't put your email in one of those. */
  email?: string;
}) {
  const [password, setPassword] = useState("");
  const problem = hint && !password ? "Enter your password." : null;

  // Any other failure leaves the focus where it was.
  useEffect(() => {
    if (refused) document.getElementById(id)?.focus();
  }, [refused, id]);

  return {
    /** For the form's gate. */
    check: { id, problem },
    value: hint ? password : undefined,
    empty: () => setPassword(""),
    box: hint ? (
      <>
        {email ? (
          <input
            type="text"
            autoComplete="username"
            value={email}
            readOnly
            hidden
          />
        ) : null}
        <Input
          id={id}
          label="Your own password"
          type="password"
          value={password}
          onChange={(next) => {
            if (!busy) clear();
            setPassword(next);
          }}
          autoComplete="current-password"
          required
          hint={hint}
          error={refused || (attempt > 0 ? (problem ?? undefined) : undefined)}
        />
      </>
    ) : null,
  };
}
