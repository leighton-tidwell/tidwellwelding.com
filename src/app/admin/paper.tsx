"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { ReactNode } from "react";
import { api } from "../../../convex/_generated/api";
import { useAsking, useKept } from "./ask-again";
import { formatDay, formatEditionDay } from "./figures";
import { Note } from "./note";
import { WhoHasIt } from "./paper-holder";
import {
  type Back,
  Dotted,
  LoadingState,
  PageHeader,
  RecordGone,
} from "./shell";
import { FOR } from "./task-list";

export type Paper = NonNullable<
  FunctionReturnType<typeof api.paperState.document>
>;

/** One published document to sign: where it stands and who has it. */
export function PaperPage({
  token,
  id,
  back,
}: {
  token: string;
  id: string;
  back: Back;
}) {
  // Whether a copy has stopped depends on the time.
  const asking = useAsking();
  const paper = useKept(
    useQuery(api.paperState.document, asking ? { token, taskId: id } : "skip"),
  );
  if (paper === undefined) return <LoadingState rows={5} />;
  if (paper === null) return <RecordGone noun="document" back={back} />;
  const { title, editionLabel, editionDate, published } = paper;
  return (
    <>
      <PageHeader
        title={title}
        meta={
          <Dotted
            parts={[
              `Edition ${editionLabel}, ${formatEditionDay(editionDate)}`,
              published &&
                `Published ${formatDay(published.at)} by ${nameIn(published)}`,
            ]}
          />
        }
        back={back}
      />
      <div className="adm-paper adm-stack">
        <Notices paper={paper} />
        <WhoHasIt token={token} paper={paper} />
        <About paper={paper} />
      </div>
    </>
  );
}

/** What holds for the document as a whole, over everything else. */
function Notices({ paper }: { paper: Paper }) {
  const { active, holder, withdrawnAt, signingOn, runsSigning } = paper;
  const open = holder?.state === "toDo" ? holder : null;
  if (!holder && active && !withdrawnAt && runsSigning === "yes") {
    return <Note icon="circle-check" title="Published. Nobody has it yet." />;
  }
  return (
    <>
      {withdrawnAt ? (
        <Note
          icon="circle-slash-2"
          title={`Withdrawn on ${formatDay(withdrawnAt)}`}
        >
          <p>{withdrawnWords(holder)}</p>
        </Note>
      ) : null}
      {open && !withdrawnAt && !signingOn ? (
        <Note icon="pen-off" title="Signing is off">
          <p>
            {open.name} can't sign it now.
            {open.mayClose ? " You can still close the task." : null}
          </p>
        </Note>
      ) : null}
      {active ? null : <NotInUse paper={paper} />}
    </>
  );
}

function withdrawnWords(holder: Paper["holder"]): string {
  if (!holder)
    return "Nobody can get it or sign it any more. Nobody ever had it.";
  if (holder.state === "signed") {
    return "Nobody can get it or sign it any more. The signed copy stays.";
  }
  if (holder.state === "closed")
    return "Nobody can get it or sign it any more.";
  const close = " Close it, so that it doesn't wait for them.";
  return `Nobody can sign it any more. ${holder.name} still has an open task.${
    holder.mayClose ? close : ""
  }`;
}

function NotInUse({ paper }: { paper: Paper }) {
  const { stopped, holder } = paper;
  return (
    <Note icon="info" title="No longer in use">
      {stopped ? (
        <p>
          Stopped by {nameIn(stopped)}, {formatDay(stopped.at)}.
        </p>
      ) : null}
      <p>
        It can't be given to anyone new. Nothing was deleted.
        {holder?.state === "signed"
          ? " Signed copies stay and still open."
          : null}
        {holder && canSign(paper)
          ? ` ${holder.name} can still sign it. To stop that, ${
              holder.mayClose ? "close the task" : "ask the owner"
            }.`
          : null}
      </p>
    </Note>
  );
}

/** Who did something. The name goes with the account. */
export const nameIn = ({ by }: { by: string | null }): string =>
  by ?? "someone";

/** Whether the person who has it open can sign it now. */
export const canSign = ({ holder, signingOn, withdrawnAt }: Paper): boolean =>
  holder?.state === "toDo" && !holder.problem && signingOn && !withdrawnAt;

function About({ paper }: { paper: Paper }) {
  const { editionLabel, editionDate, pages, audience, act, statement } = paper;
  return (
    <section className="admin-card">
      <h2 className="admin-card__title">About this document</h2>
      <div className="admin-fields">
        <Field label="Edition">{editionLabel}</Field>
        <Field label="Date">{formatEditionDay(editionDate)}</Field>
        <Field label="Pages">{pages}</Field>
        {audience ? (
          <Field label="Who can get it">{FOR[audience]}</Field>
        ) : null}
        <Field label="What signing means">
          {act === "agreed" ? "They agree to it" : "They say they received it"}
        </Field>
      </div>
      <div className="admin-origin">
        <Field label="The exact statement they tick">
          <span className="admin-quote-desc">{statement}</span>
        </Field>
      </div>
    </section>
  );
}

export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="admin-field">
      <span className="admin-field__label">{label}</span>
      <span className="admin-field__value">{children}</span>
    </div>
  );
}
