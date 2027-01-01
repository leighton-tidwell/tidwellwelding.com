"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Icon, type IconName } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { editionDayOf, formatDay, formatEditionDay } from "./figures";
import { FilesThatNeedAttention } from "./files-attention";
import { ScreenLink } from "./links";
import {
  type Back,
  countOf,
  Dotted,
  EmptyState,
  LoadingState,
  PageHeader,
  ScreenBoundary,
} from "./shell";
import { FOR } from "./task-list";

type Row = FunctionReturnType<typeof api.paperState.list>[number];
type Draft = FunctionReturnType<typeof api.paperLook.loaded>[number];
type Open = (id: string) => void;

/** The way to this screen from another one. */
export function PapersDoor({
  onOpen,
  className = "",
}: {
  onOpen: () => void;
  className?: string;
}) {
  return (
    <div className={`admin-list ${className}`.trim()}>
      <ScreenLink to={{ name: "papers" }} className="admin-row" onOpen={onOpen}>
        <span className="admin-row__main">
          <span className="admin-row__title">Documents for signing</span>
          <span className="admin-row__meta">
            See which documents are published and who has them.
          </span>
        </span>
        <Icon name="chevron-right" className="admin-row__chev" />
      </ScreenLink>
    </div>
  );
}

/** Every document to sign, published or waiting for it, and the signed copies that need
 * somebody, for who may manage onboarding. */
export function PaperList({
  token,
  back,
  onOpen,
}: {
  token: string;
  /** Nothing when no screen that leads here is open to them. */
  back?: Back;
  onOpen: Open;
}) {
  const papers = useQuery(api.paperState.list, { token });
  const drafts = useQuery(api.paperLook.loaded, { token });
  return (
    <>
      <PageHeader title="Documents for signing" back={back} />
      {papers === undefined || drafts === undefined ? (
        <LoadingState rows={5} />
      ) : (
        <div className="adm-stack">
          <section className="adm-stack">
            <h2 className="adm-section-title">Ready to look at</h2>
            {drafts.length === 0 ? (
              <EmptyState title="Nothing to look at">
                Whoever looks after the site loads a document here first. Then
                you look at it and publish it.
              </EmptyState>
            ) : (
              <div className="admin-list">
                {drafts.map((draft) => (
                  <DraftRow key={draft.sha256} draft={draft} onOpen={onOpen} />
                ))}
              </div>
            )}
          </section>
          <section className="adm-stack">
            <h2 className="adm-section-title">Published</h2>
            {papers.length === 0 ? (
              <EmptyState title="Nothing is published yet">
                A document you publish shows here, with who has it.
              </EmptyState>
            ) : (
              <div className="admin-list">
                {papers.map((paper) => (
                  <PaperRow key={paper.taskId} paper={paper} onOpen={onOpen} />
                ))}
              </div>
            )}
          </section>
        </div>
      )}
      <div className="tf-files">
        <ScreenBoundary what="This list">
          <FilesThatNeedAttention token={token} />
        </ScreenBoundary>
      </div>
    </>
  );
}

function DraftRow({ draft, onOpen }: { draft: Draft; onOpen: Open }) {
  const { sha256, pages, words } = draft;
  const day = formatEditionDay(editionDayOf(words.editionDate));
  return (
    <ScreenLink
      to={{ name: "paper", id: sha256 }}
      className="admin-row"
      onOpen={() => onOpen(sha256)}
    >
      <span className="admin-row__main">
        <span className="admin-row__title">{words.title}</span>
        <span className="admin-row__meta">
          <Dotted
            parts={[
              `Edition ${words.editionLabel}, ${day}`,
              countOf(pages, "page"),
              FOR[words.audience],
            ]}
          />
        </span>
      </span>
      <Icon name="chevron-right" className="admin-row__chev" />
    </ScreenLink>
  );
}

function PaperRow({ paper, onOpen }: { paper: Row; onOpen: Open }) {
  const { taskId, title, editionLabel, editionDate, publishedAt } = paper;
  const { active, holder, act } = paper;
  const [icon, words] = holder ? stateOf(holder, act) : [];
  return (
    <ScreenLink
      to={{ name: "paper", id: taskId }}
      className="admin-row"
      onOpen={() => onOpen(taskId)}
    >
      <span className="admin-row__main">
        <span className="admin-row__title">{title}</span>
        <span className="admin-row__meta">
          <Dotted
            parts={[
              `Edition ${editionLabel}, ${formatEditionDay(editionDate)}`,
              `Published ${formatDay(publishedAt)}`,
            ]}
          />
        </span>
        {!active || icon ? (
          <span className="admin-row__meta ob-state">
            <Icon name={icon ?? "archive"} size={16} />
            <span>
              <Dotted parts={[!active && "No longer in use", words]} />
            </span>
          </span>
        ) : null}
      </span>
      <Icon name="chevron-right" className="admin-row__chev" />
    </ScreenLink>
  );
}

function stateOf(
  { name, state }: NonNullable<Row["holder"]>,
  act: Row["act"],
): [icon: IconName, words: string] {
  if (state === "toDo") return ["circle-dashed", `${name}: To do`];
  if (state === "closed") return ["circle-slash-2", `${name}: Closed`];
  return act === "agreed"
    ? ["pencil", `${name}: Agreed and signed here`]
    : ["circle-check", `${name}: Received here`];
}
