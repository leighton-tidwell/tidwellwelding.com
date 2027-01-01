"use client";

import { useQuery } from "convex/react";
import type { ReactNode } from "react";
import { Icon } from "@/components/ds";
import type { IconName } from "@/components/ds/icon";
import { api } from "../../../convex/_generated/api";
import { ScreenLink, type View } from "./links";
import { countOf, PageHeader, ScreenBoundary } from "./shell";
import { isReady } from "./task-list";

type Props = { token: string; onOpen: (to: View) => void };

/** Where everything about onboarding starts, for who may manage it. */
export function Onboarding(props: Props) {
  return (
    <>
      <PageHeader title="Onboarding" meta="What new people get." />
      <section className="adm-stack">
        <h2 className="adm-section-title">Set up</h2>
        <SetUpRows {...props} />
      </section>
    </>
  );
}

/** The pages where onboarding is set up. Settings has the same rows. */
export function SetUpRows({ token, onOpen }: Props) {
  const row = (
    name: "onboarding-lists" | "papers" | "task-list",
    icon: IconName,
    title: string,
    meta: ReactNode,
  ) => (
    <ScreenLink
      to={{ name }}
      className="admin-row"
      onOpen={() => onOpen({ name })}
    >
      <Icon name={icon} size={20} strokeWidth={1.75} />
      <span className="admin-row__main">
        <span className="admin-row__title">{title}</span>{" "}
        {/* Without its numbers a row still opens its page. */}
        <ScreenBoundary quiet>
          <span className="admin-row__meta">{meta}</span>
        </ScreenBoundary>
      </span>
      <Icon name="chevron-right" className="admin-row__chev" />
    </ScreenLink>
  );
  return (
    <div className="admin-list">
      {row(
        "onboarding-lists",
        "list-checks",
        "Default lists",
        <ListsCount token={token} />,
      )}
      {row(
        "papers",
        "file-text",
        "Documents",
        <DocumentsCount token={token} />,
      )}
      {row("task-list", "video", "Videos", <VideosCount token={token} />)}
    </div>
  );
}

/** Keeps the line's height, so the rows don't jump once the numbers are in. */
const LOADING = "\u00a0";

function ListsCount({ token }: { token: string }) {
  const lists = useQuery(api.onboarding.usualLists, { token });
  if (!lists) return LOADING;
  return lists.length > 0 && countOf(lists.length, "list");
}

function DocumentsCount({ token }: { token: string }) {
  const me = useQuery(api.people.me, { token });
  // The count is only for the two accounts that run signing. The page shows the
  // waiting documents to everybody who may open it.
  const looks = me?.runsSigning === true;
  const drafts = useQuery(api.paperLook.loaded, looks ? { token } : "skip");
  const papers = useQuery(api.paperState.list, { token });
  if (!me || !papers || (looks && !drafts)) return LOADING;
  return [
    drafts && drafts.length > 0 && `${drafts.length} to look at`,
    papers.length > 0 && `${papers.length} published`,
  ]
    .filter(Boolean)
    .join(", ");
}

function VideosCount({ token }: { token: string }) {
  const tasks = useQuery(api.onboarding.tasks, { token });
  if (!tasks) return LOADING;
  const videos = tasks.filter((t) => t.kind === "video" && t.active);
  const waiting = videos.filter((t) => !isReady(t));
  return [
    videos.length > 0 && countOf(videos.length, "video"),
    waiting.length > 0 && `${waiting.length} not ready yet`,
  ]
    .filter(Boolean)
    .join(", ");
}
