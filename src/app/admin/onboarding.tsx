"use client";

import { useQuery } from "convex/react";
import { type ReactNode, useState } from "react";
import { Button, Icon } from "@/components/ds";
import type { IconName } from "@/components/ds/icon";
import { api } from "../../../convex/_generated/api";
import type { Given } from "./give-tasks";
import { ScreenLink, type View } from "./links";
import { HasItNow, type Given as Missed, NotGivenYet } from "./not-given-yet";
import { Note } from "./note";
import { HowMany, OnboardingProgress } from "./onboarding-progress";
import { countOf, PageHeader, ScreenBoundary } from "./shell";
import { isReady } from "./task-list";

type Props = { token: string; onOpen: (to: View) => void };

/** Where everything about onboarding starts, for who may manage it. */
export function Onboarding({
  given,
  opensPeople,
  opensNotGiven,
  ticked,
  onTicked,
  ...props
}: Props & {
  /** What they gave on the page Give tasks just now. */
  given?: Given;
  opensPeople: boolean;
  /** They came for the tasks that weren't given. */
  opensNotGiven: boolean;
  /** Who is ticked in Progress. "Give tasks" opens with these people. */
  ticked: readonly string[];
  onTicked: (ticked: readonly string[]) => void;
}) {
  /** What they gave here last, from "Not given yet". */
  const [hasNow, setHasNow] = useState<Missed>();
  // Progress asks for the same list, so both try again.
  const [tries, setTries] = useState(0);
  // Not while Progress loads, or when it didn't.
  const [hasBar, setHasBar] = useState(false);
  return (
    <>
      <PageHeader
        title="Onboarding"
        meta="Who still has something to do, and what new people get."
        aside={
          <Button
            // The red button is the one in the bar, when that is there.
            variant={hasBar ? "secondary" : "primary"}
            iconLeft={<Icon name="plus" size={18} />}
            onClick={() => props.onOpen({ name: "onboarding-give" })}
          >
            Give tasks
          </Button>
        }
      />
      <HasItNow given={hasNow} />
      {given && (
        <div className="gv-given">
          <Note icon="circle-check" title={given.title}>
            {given.more && <p>{given.more}</p>}
          </Note>
        </div>
      )}
      <div className="adm-split op-split">
        <div className="adm-split__main">
          <OnboardingProgress
            {...props}
            opensPeople={opensPeople}
            tries={tries}
            ticked={ticked}
            onTicked={onTicked}
            onBar={setHasBar}
          />
          <NotGivenYet
            {...props}
            opensPeople={opensPeople}
            isAskedFor={opensNotGiven}
            onGiven={setHasNow}
            onRetry={() => setTries(tries + 1)}
          />
        </div>
        <section className="adm-stack adm-split__side">
          <h2 className="adm-section-title">Set up</h2>
          <SetUpRows {...props} />
        </section>
      </div>
    </>
  );
}

/** The pages where onboarding is set up. Settings has the same rows, under one
 * for the page itself. */
export function SetUpRows({
  token,
  onOpen,
  withProgress = false,
}: Props & { withProgress?: boolean }) {
  const row = (
    name: "onboarding" | "onboarding-lists" | "papers" | "task-list",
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
      {withProgress &&
        row("onboarding", "user-check", "Progress", <HowMany token={token} />)}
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
