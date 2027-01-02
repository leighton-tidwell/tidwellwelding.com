"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { useAsking, useKept } from "./ask-again";
import { formatDay, formatEditionDay } from "./figures";
import { Note } from "./note";
import {
  type Did,
  News,
  type NoteProps,
  type PaperProps,
} from "./paper-common";
import { type DraftProps, PaperDraft } from "./paper-draft";
import { PaperFiles, useLook } from "./paper-files";
import { GiveIt } from "./paper-give";
import { WhoHasIt } from "./paper-holder";
import { justPublished } from "./paper-publish";
import { UseIt } from "./paper-use";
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
> & { hasGivePermission: boolean };

type PageProps = {
  hasGivePermission: boolean;
  token: string;
  id: string;
  back: Back;
};
type Doors = Pick<PaperProps, "onOpenPeople">;
type Last = Did & { time: number };
type Publish = {
  /** They published it a moment ago, on this same visit. */
  fresh: boolean;
  /** Puts the address of the published document in the place of the loaded one. */
  onPublished: (taskId: Paper["taskId"]) => void;
} & Pick<DraftProps, "onChange" | "onGone">;

/** One document to sign. Before it is published it has no task, so its address holds
 * the SHA-256 of its file. */
export function PaperPage({
  token,
  id,
  back,
  fresh,
  onPublished,
  onChange,
  onGone,
  ...doors
}: PageProps & Doors & Publish) {
  // The console starts this page again for the new address.
  const [last, setLast] = useState<Last | undefined>(() =>
    fresh ? { ...justPublished(id as Paper["taskId"]), time: 0 } : undefined,
  );
  const onDid = (did: Did) =>
    setLast((before) => ({ ...did, time: (before?.time ?? 0) + 1 }));
  return /^[0-9a-f]{64}$/.test(id) ? (
    <PaperDraft
      key={id}
      {...{ token, id, back, onPublished, onChange, onGone }}
    />
  ) : (
    <PublishedPaper {...{ token, id, back, last, onDid }} {...doors} />
  );
}

/** Where a published one stands and who has it. */
function PublishedPaper({
  hasGivePermission,
  id,
  back,
  last,
  ...rest
}: PageProps & Omit<PaperProps, "paper"> & { last?: Last }) {
  const { token } = rest;
  // Whether a copy has stopped depends on the time.
  const asking = useAsking();
  const document = useKept(
    useQuery(api.paperState.document, asking ? { token, taskId: id } : "skip"),
  );
  const paper = useMemo(
    () => document && { ...document, hasGivePermission },
    [document, hasGivePermission],
  );
  const wasHere = useRef(false);
  if (paper === undefined) return <LoadingState rows={5} />;
  if (paper === null) {
    return <RecordGone noun="document" back={back} wasHere={wasHere.current} />;
  }
  wasHere.current = true;
  const { title, editionLabel, editionDate, published } = paper;
  const { holders, active, withdrawnAt } = paper;
  const props = { ...rest, paper };
  const news = last?.taskId === paper.taskId ? last.says(paper) : null;
  const notices = noticesOf(paper).filter((note) => note.title !== news?.title);
  const files =
    paper.sha256 && holders.length === 0 && active && !withdrawnAt ? (
      <PublishedFiles token={token} sha256={paper.sha256} title={title} />
    ) : null;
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
        {news ? <News key={last?.time} {...news} /> : null}
        {notices.map((note) => (
          <Note key={note.title} {...note} />
        ))}

        {news?.title === PUBLISHED && needsAnotherGiver(paper) ? null : (
          <WhoHasIt {...props} />
        )}

        <GiveIt {...props} files={files} />

        <About paper={paper}>
          <UseIt {...props} />
        </About>
      </div>
    </>
  );
}

/** Gets the files at the first press: every time they are given counts as a look. */
function PublishedFiles(props: {
  token: string;
  sha256: string;
  title: string;
}) {
  const look = useLook(props.token, props.sha256, false);
  return <PaperFiles title={props.title} look={look} published />;
}

export const needsAnotherGiver = (paper: Paper) =>
  paper.runsSigning === "no" &&
  !paper.mayGiveAnyone &&
  !paper.hasGivePermission;

export const PUBLISHED = "Published. Nobody has it yet.";

/** What holds for the document as a whole, over everything else. */
export function noticesOf(paper: Paper): NoteProps[] {
  const { active, holders, withdrawnAt } = paper;
  const notices: NoteProps[] = [];
  const nobody = holders.length === 0;
  if (nobody && active && !withdrawnAt && !needsAnotherGiver(paper)) {
    notices.push({ icon: "circle-check", title: PUBLISHED });
  }
  if (withdrawnAt) {
    notices.push({
      icon: "circle-slash-2",
      title: `Withdrawn on ${formatDay(withdrawnAt)}`,
      children: <p>{withdrawnWords(paper)}</p>,
    });
  }
  // Withdrawing is final, so whether it is in use says nothing more then.
  else if (!active) notices.push(notInUse(paper));
  return notices;
}

function withdrawnWords({ holders }: Paper): string {
  const open = holders.filter(({ state }) => state === "toDo");
  const signed = holders.filter(({ state }) => state === "signed").length;
  return [
    open.length > 0
      ? "Nobody can sign it any more."
      : "Nobody can get it or sign it any more.",
    ...open.map(
      ({ name, mayClose }) =>
        `${name} still has an open task.${
          mayClose ? " Close it, so that it doesn't wait for them." : ""
        }`,
    ),
    holders.length === 0 && "Nobody ever had it.",
    signed === 1 && "The signed copy stays.",
    signed > 1 && "The signed copies stay.",
  ]
    .filter(Boolean)
    .join(" ");
}

export function notInUse(paper: Paper): NoteProps {
  const { stopped, holders, runsSigning } = paper;
  // The owner account is one of the two that run signing, so it can't ask itself.
  const other =
    runsSigning === "yes" ? "the other account that runs signing" : "the owner";
  return {
    icon: "info",
    title: "No longer in use",
    children: (
      <>
        {stopped ? (
          <p>
            Stopped by {nameIn(stopped)}, {formatDay(stopped.at)}.
          </p>
        ) : null}
        <p>
          It can't be given to anyone new. Nothing was deleted.
          {holders.some(({ state }) => state === "signed")
            ? " Signed copies stay and still open."
            : null}
          {holders
            .filter((holder) => canSign(paper, holder))
            .map(
              ({ name, mayClose }) =>
                ` ${name} can still sign it. To stop that, ${
                  mayClose ? "close the task" : `ask ${other}`
                }.`,
            )}
        </p>
      </>
    ),
  };
}

/** Who did something. The name goes with the account. */
export const nameIn = ({ by }: { by: string | null }): string =>
  by ?? "someone";

/** Whether a person who has it open can sign it now. */
export const canSign = (
  { withdrawnAt }: Paper,
  { state, problem }: Paper["holders"][number],
): boolean => state === "toDo" && !problem && !withdrawnAt;

export function About({
  paper,
  children,
}: {
  paper: Pick<
    Paper,
    "editionLabel" | "editionDate" | "pages" | "audience" | "act" | "statement"
  >;
  children?: ReactNode;
}) {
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
      {children}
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
