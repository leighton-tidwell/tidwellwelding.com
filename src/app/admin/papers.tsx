"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Icon, type IconName } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatDay, formatEditionDay } from "./figures";
import { FilesThatNeedAttention } from "./files-attention";
import { ScreenLink } from "./links";
import {
  type Back,
  Dotted,
  EmptyState,
  LoadingState,
  PageHeader,
  ScreenBoundary,
} from "./shell";

type Row = FunctionReturnType<typeof api.paperState.list>[number];
type Open = (id: Id<"onboardingTasks">) => void;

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

/** Every published document to sign, and the signed copies that need somebody, for
 * who may manage onboarding. */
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
  return (
    <>
      <PageHeader title="Documents for signing" back={back} />
      {papers === undefined ? (
        <LoadingState rows={5} />
      ) : (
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
      )}
      <div className="tf-files">
        <ScreenBoundary what="This list">
          <FilesThatNeedAttention token={token} />
        </ScreenBoundary>
      </div>
    </>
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
