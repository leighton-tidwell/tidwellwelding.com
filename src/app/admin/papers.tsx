"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Button, Icon, type IconName } from "@/components/ds";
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
import { WrongCopies } from "./wrong-copies";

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
            Look at a document, publish it, and see who has it.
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
  opensCopies,
  back,
  onOpen,
  onAdd,
}: {
  token: string;
  /** Whether they may open everybody's signed copies. */
  opensCopies: boolean;
  /** Nothing when no screen that leads here is open to them. */
  back?: Back;
  onOpen: Open;
  /** Only for the accounts that run signing. */
  onAdd?: () => void;
}) {
  const papers = useQuery(api.paperState.list, { token });
  const drafts = useQuery(api.paperLook.loaded, { token });
  return (
    <>
      <PageHeader
        title="Documents for signing"
        back={back}
        aside={
          onAdd ? (
            <Button
              onClick={onAdd}
              iconLeft={<Icon name="upload" size={16} />}
              harmless
            >
              Add a document
            </Button>
          ) : null
        }
      />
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
      {opensCopies ? (
        <div className="tf-files">
          <ScreenBoundary what="This list">
            <WrongCopies token={token} onOpen={onOpen} />
          </ScreenBoundary>
        </div>
      ) : null}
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
  const { holders, act } = paper;
  const [icon, words] = whoHasIt(holders, act);
  const [endIcon, end] = endOf(paper);
  const shownIcon = endIcon ?? icon;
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
        {shownIcon ? (
          <span className="admin-row__meta ob-state">
            <Icon name={shownIcon} size={16} />
            <span>
              <Dotted parts={[end, words]} />
            </span>
          </span>
        ) : null}
      </span>
      <Icon name="chevron-right" className="admin-row__chev" />
    </ScreenLink>
  );
}

/** Why nobody new can get it. Withdrawing is final, so it goes before the other. */
function endOf({ active, withdrawn }: Row): [icon?: IconName, words?: string] {
  if (withdrawn) return ["circle-slash-2", "Withdrawn"];
  return active ? [] : ["info", "No longer in use"];
}

/** The only person by name, several as a number. A closed task doesn't count there. When
 * all are closed, the one who got it last by name. */
function whoHasIt(
  holders: Row["holders"],
  act: Row["act"],
): [icon?: IconName, words?: string] {
  const have = holders.filter(({ state }) => state !== "closed").length;
  if (holders.length > 1 && have > 0) {
    return ["users", have > 1 ? `${have} people have it` : "1 person has it"];
  }
  return holders[0] ? stateOf(holders[0], act) : [];
}

function stateOf(
  { name, state }: Row["holders"][number],
  act: Row["act"],
): [icon: IconName, words: string] {
  if (state === "toDo") return ["circle-dashed", `${name}: To do`];
  if (state === "closed") return ["circle-slash-2", `${name}: Closed`];
  return act === "agreed"
    ? ["pencil", `${name}: Agreed and signed here`]
    : ["circle-check", `${name}: Received here`];
}
