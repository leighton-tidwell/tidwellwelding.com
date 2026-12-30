"use client";

import { useAction, useConvex, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button, Icon, Input } from "@/components/ds";
import { dayText } from "@/lib/signed-pdf/page-texts";
import { api } from "../../../convex/_generated/api";
import { BackLink } from "./back-link";
import { failureText } from "./failure-text";
import { useFailureInView } from "./focus";
import type { Sent } from "./read-and-sign";
import type { Task } from "./required-tasks";
import type { Back } from "./shell";
import {
  ACTS,
  type Refusal,
  refusalFor,
  sameName,
  sha256Hex,
} from "./sign-paper";
import { signedNow } from "./signed-now";
import { TaskNote } from "./task-note";
import { trackAction, useUnsavedChanges } from "./unsaved-changes";
import { useSlow } from "./use-slow";
import { buttonState, type useWork } from "./use-work";

/** What earlier tries to sign have shown. */
export type Tries = {
  /** The server still counts their password. */
  passwordOk: boolean;
  /** An answer didn't say whether it was signed. */
  unclear: boolean;
};

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

/** All of it once more, the password, and the button that signs. */
export function CheckStep({
  token,
  task,
  paper,
  consent,
  name,
  account,
  back,
  work,
  wait,
  tries,
  onTries,
  onSigned,
  onRefused,
  onBack,
}: {
  token: string;
  task: Task;
  paper: Sent;
  consent: { version: string; sha256: string };
  name: string;
  account: { name: string | null; email: string };
  back: Back;
  /** Held by the page, so its other buttons wait too. */
  work: ReturnType<typeof useWork>;
  /** The file is on its way again, so signing waits for it. */
  wait: boolean;
  tries: Tries;
  onTries: (tries: Tries) => void;
  onSigned: (at: number) => void;
  /** For what has to be put right elsewhere on the page. */
  onRefused: (refusal: Refusal) => void;
  onBack: () => void;
}) {
  const confirmPassword = useMutation(api.signing.confirmPassword);
  const sign = useAction(api.papers.sign);
  const { url } = useConvex();
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  /** A new object each time, so the box takes the focus each time. */
  const [passwordFault, setPasswordFault] = useState<{ text: string }>();
  const [fault, setFault] = useState<Refusal | null>(null);
  const passwordBox = useRef<HTMLDivElement>(null);
  const faultBox = useFailureInView<HTMLDivElement>(fault?.title ?? "");
  // Only for a signature on its way: leaving before that loses nothing.
  const { markEdited, sendEdits, dropEdits } = useUnsavedChanges();
  const slow = useSlow(work.busy);
  const onPage = useRef(false);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);
  useEffect(() => {
    if (passwordFault) passwordBox.current?.querySelector("input")?.focus();
  }, [passwordFault]);

  const press = () => {
    if (work.busy || wait) return;
    setFault(null);
    if (!tries.passwordOk && !password) {
      setPasswordFault({ text: "Type your password." });
      return;
    }
    setPasswordFault(undefined);
    let { passwordOk } = tries;
    let asked = false;
    const run = () =>
      work.run(
        async () => {
          const { assignmentId } = task;
          try {
            if (!passwordOk) {
              const answer = await confirmPassword({
                token,
                password,
                assignmentId,
              });
              if (!answer.ok) throw new ConvexError(answer.error ?? "");
              passwordOk = true;
              // The box goes now, so nothing is typed in it while the signature
              // is on its way. If the page asks again, it is empty and hidden.
              setPassword("");
              setShown(false);
              onTries({ ...tries, passwordOk });
            }
            const statementSha256 = await sha256Hex(paper.statement);
            // The paper can close while the password is checked.
            if (!onPage.current) return;
            asked = true;
            const { signedAt } = await trackAction(() =>
              sign({
                token,
                assignmentId,
                typedName: name,
                shownSha256: paper.sha256,
                consentVersion: consent.version,
                consentSha256: consent.sha256,
                act: paper.act,
                statementSha256,
              }),
            );
            onSigned(signedAt);
          } catch (err) {
            await refused(err);
            throw err;
          }
        },
        "",
        "sign",
      );
    const refused = async (err: unknown) => {
      // This try or one in another tab may have signed it all the same.
      const signedAt = await signedNow(url, token, task.assignmentId);
      if (typeof signedAt === "number") return onSigned(signedAt);
      const notSigned = signedAt === null;
      const refusal = refusalFor(failureText(err, ""), {
        notSigned,
        wasUnclear: tries.unclear,
      });
      onTries({
        passwordOk: passwordOk && refusal.at !== "password",
        unclear: tries.unclear || (asked && (!!refusal.unclear || !notSigned)),
      });
      if (!onPage.current) return;
      if (refusal.at === "password") {
        setPassword("");
        setPasswordFault({ text: refusal.title });
      } else if (refusal.at === "here") setFault(refusal);
      else onRefused(refusal);
    };
    markEdited();
    void sendEdits(run).finally(dropEdits);
  };

  const act = ACTS[paper.act];
  const accountName = account.name?.trim();
  return (
    <>
      <div className="admin-card ob-form">
        <dl className="ob-facts">
          <Fact name="Document">
            {task.title}, edition {paper.editionLabel}
            <p>Dated {dayText(new Date(paper.editionDate))}</p>
          </Fact>
          <Fact name="What you are saying">
            You <strong>{act.says}</strong> {act.after}
            <p>{paper.statement}</p>
          </Fact>
          <Fact name="How">
            Electronically, on this{" "}
            {/Mobi/.test(navigator.userAgent) ? "phone" : "computer"}
          </Fact>
          <Fact name="Name on your account">{accountName || "no name"}</Fact>
          <Fact name="Email on your account">{account.email}</Fact>
          <Fact name="Your signature">
            <span className="ob-sign">{name}</span>
          </Fact>
        </dl>
        {accountName && !sameName(name, accountName) && (
          <TaskNote title="This is not the name on your account.">
            <p>If it is right, go on. HR will see that they differ.</p>
          </TaskNote>
        )}
        {!tries.passwordOk && (
          <div ref={passwordBox}>
            <Input
              label="Your password"
              hint="So we know it's you. Asked again after 10 minutes."
              keepHint
              type={shown ? "text" : "password"}
              autoComplete="current-password"
              spellCheck={false}
              autoCapitalize="none"
              // Enter does nothing here: only the button signs.
              size="lg"
              value={password}
              onChange={(typed) => {
                setPassword(typed);
                setPasswordFault(undefined);
              }}
              error={passwordFault?.text}
              under={
                <Button
                  variant="quiet"
                  className="ob-show"
                  harmless
                  onClick={() => setShown(!shown)}
                >
                  {shown ? "Hide password" : "Show password"}
                </Button>
              }
            />
          </div>
        )}
      </div>
      {/* An earlier press may have signed it, and nobody can say yet. */}
      {!tries.unclear && (
        <p>Nothing is signed until you press the button below.</p>
      )}
      {fault && (
        <div ref={faultBox}>
          <TaskNote tone="problem" title={fault.title}>
            {fault.help && <p>{fault.help}</p>}
          </TaskNote>
          {fault.toList && (
            <div className="ob-buttons">
              <BackLink back={back} />
            </div>
          )}
        </div>
      )}
      <div className="ob-buttons">
        <Button
          onClick={press}
          iconLeft={
            work.busy ? (
              <span className="admin-spinner" aria-hidden="true" />
            ) : (
              <Icon name="pencil" />
            )
          }
          ariaBusy={work.busy}
          ariaDisabled={wait}
        >
          {act.sign}
        </Button>
        <Button
          variant="secondary"
          onClick={onBack}
          iconLeft={<Icon name="arrow-left" />}
          {...buttonState("back", { doing: work.doing, working: work.busy })}
        >
          Go back
        </Button>
      </div>
      <div role="status">
        {/* It can be saved already, with only the answer missing. */}
        {slow && <p>Waiting for confirmation. Keep this page open.</p>}
      </div>
    </>
  );
}
