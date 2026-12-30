"use client";

import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button, Input } from "@/components/ds";
import { NAME } from "@/lib/business";
import { api } from "../../../../convex/_generated/api";
import { monogram } from "../monogram";
import "../tokens.css";
import "../admin.css";

const MIN_LENGTH = 12;

export default function SetPasswordForm({ token }: { token: string }) {
  const setPassword = useMutation(api.auth.setPassword);
  const [password, setPassword_] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // The form that had the focus is gone, so its answer takes it.
  useEffect(() => {
    if (done) heading.current?.focus();
  }, [done]);

  const passwordProblem =
    password.length < MIN_LENGTH
      ? `Use at least ${MIN_LENGTH} characters.`
      : "";
  const confirmProblem = !confirm
    ? "Enter the same password again."
    : password !== confirm
      ? "Those two passwords do not match."
      : "";

  const submit = async () => {
    if (busy) return;
    setError("");

    if (passwordProblem || confirmProblem) {
      setTried(true);
      document
        .getElementById(passwordProblem ? "new-password" : "confirm-password")
        ?.focus();
      return;
    }

    setBusy(true);
    try {
      await setPassword({ token, password });
      setDone(true);
    } catch (err) {
      // The server's own refusal means nothing was saved. Anything else, such
      // as a lost connection, may have come after the password was saved.
      setError(
        err instanceof ConvexError
          ? "This link can't be used anymore. Nothing was saved. Ask for a new one."
          : "We can't tell if it was saved. Try signing in with the new password.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="adm admin-gate">
        <div className="admin-gate__plate">
          <p className="admin-gate__ws">
            <span className="adm-ws__mark" aria-hidden="true">
              {monogram(NAME)}
            </span>
            {NAME}
          </p>
          <h1 className="admin-gate__title" ref={heading} tabIndex={-1}>
            You are set
          </h1>
          <p className="admin-gate__sub">
            Your password is saved. This link will not work again.
          </p>
          <Button href="/admin" block>
            Go to the console
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="adm admin-gate">
      <form
        className="admin-gate__plate"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="admin-gate__ws">
          <span className="adm-ws__mark" aria-hidden="true">
            {monogram(NAME)}
          </span>
          {NAME}
        </p>
        <h1 className="admin-gate__title">Pick a password</h1>
        <p className="admin-gate__sub">
          This link works once. The password you save here replaces any you had
          before and signs you out on every device.
        </p>

        <div className="admin-gate__fields">
          <Input
            id="new-password"
            label="New password"
            required
            error={(tried && passwordProblem) || undefined}
            type="password"
            value={password}
            onChange={setPassword_}
            autoComplete="new-password"
            hint={`At least ${MIN_LENGTH} characters.`}
          />
          <Input
            id="confirm-password"
            label="Confirm password"
            required
            error={(tried && confirmProblem) || undefined}
            type="password"
            value={confirm}
            onChange={setConfirm}
            autoComplete="new-password"
          />
          <Button type="submit" block ariaBusy={busy}>
            {busy ? "Saving…" : "Save password"}
          </Button>
          <span className="admin-sr-only" role="status">
            {busy ? "Saving…" : ""}
          </span>
        </div>

        {error ? (
          <p className="admin-gate__error" role="alert">
            {error}{" "}
            <Link href="/admin" style={{ color: "inherit" }}>
              Back to sign in
            </Link>
          </p>
        ) : null}
      </form>
    </div>
  );
}
