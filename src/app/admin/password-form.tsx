"use client";

import { useId, useState } from "react";
import { Input } from "@/components/ds";
import { SendButtons } from "./reason-form";
import { useWork } from "./use-work";

/** An answer the screen shows itself, once the question is gone. */
export type Answered = {
  show: () => void;
  /** Why it was not done, or may not have been. It is told in a notice when the
   * screen that asked is gone too. */
  failure?: string;
};

/** What a question that needs the person's own password does with it. */
export type AsksPassword = {
  /** What the button says while it runs. */
  saving: string;
  /** Resolves with what is wrong with the password, or with the answer. A fault is an
   * answer too, so it never rejects. */
  send: (password: string) => Promise<string | Answered>;
};

/** What the box says about a password the server didn't take, or null. */
export const passwordProblem = ({ result }: { result: string }) =>
  result === "wrong"
    ? "That password is not right. Try again."
    : result === "limited"
      ? "Too many password tries. Try again later."
      : null;

/** The box and buttons of such a question (ask.tsx). */
export function PasswordForm({
  asks,
  yes,
  no,
  onSend,
  onCancel,
}: {
  asks: AsksPassword;
  yes: string;
  no: string;
  /** Runs the work, which resolves false when the question stays: the password
   * wasn't taken and has to be typed again, or nothing was sent. `failure` says why
   * then. */
  onSend: (
    work: () => Promise<false | Answered>,
    failure: { readonly current: string },
  ) => void;
  onCancel: () => void;
}) {
  const box = useId();
  const { busy, error, setError, failure, run } = useWork();
  const [password, setPassword] = useState("");

  const refuse = (why: string) => {
    failure.current = why;
    setError(why);
    setPassword("");
    document.getElementById(box)?.focus();
    return false as const;
  };
  const send = () => {
    if (busy) return;
    if (!password) return refuse("Type your password.");
    onSend(async () => {
      let said: string | Answered = "";
      const ran = await run(async () => {
        said = await asks.send(password);
      }, "Not sent. Try again.");
      if (!ran) return false;
      return typeof said === "string" ? refuse(said) : said;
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
        label="Your password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(next) => {
          setPassword(next);
          setError("");
        }}
        required
        error={error || undefined}
      />
      <SendButtons
        busy={busy}
        yes={yes}
        no={no}
        saving={asks.saving}
        onCancel={onCancel}
      />
    </form>
  );
}
