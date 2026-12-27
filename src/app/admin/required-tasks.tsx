"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState, useSyncExternalStore } from "react";
import { Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { formatDay } from "./figures";
import { ScreenLink } from "./links";
import { OnboardingState, type PersonState } from "./onboarding-state";
import {
  countOf,
  EmptyState,
  LoadingState,
  PageHeader,
  ScreenBoundary,
} from "./shell";

type Task = FunctionReturnType<typeof api.onboarding.mine>["tasks"][number];
type Misfit = NonNullable<Task["misfit"]>;

const isOpen = (task: Task) => task.state === "open";
/** Ended by someone in another way than by doing it here. */
const isClosed = (task: Task) => !isOpen(task) && task.state !== "done";

const MISFIT_STATE: Record<Misfit, PersonState> = {
  wrongWorkType: { kind: "not-for-work-type" },
  workTypeNotSet: { kind: "work-type-not-set" },
  notMarked: { kind: "to-do" },
};

function stateOf(task: Task): PersonState {
  // An ended task always has its own date.
  const on = formatDay(task.closedAt ?? task.givenAt);
  switch (task.state) {
    case "open":
      if (task.misfit) return MISFIT_STATE[task.misfit];
      return { kind: task.secondsLeft === null ? "to-do" : "started" };
    case "done":
      return task.kind === "taxform"
        ? { kind: "w9-signed", on }
        : DONE_STATE[task.kind];
    case "waived":
    case "paper":
    case "declined":
      return {
        kind: "closed",
        by: task.closedBy || "someone who no longer has an account",
        on,
      };
  }
}

const DONE_STATE: Record<Exclude<Task["kind"], "taxform">, PersonState> = {
  video: { kind: "watched" },
  acknowledge: { kind: "received" },
  sign: { kind: "agreed" },
};

/** Always the person's own words here, whatever their role. */
const State = ({ task }: { task: Task }) => (
  <OnboardingState viewer="person" state={stateOf(task)} />
);

export const lengthOf = (seconds: number) =>
  seconds < 60
    ? "less than a minute"
    : countOf(Math.ceil(seconds / 60), "minute");

function videoLine({ seconds, secondsLeft }: Task): string {
  if (secondsLeft !== null) {
    const left = lengthOf(secondsLeft);
    return `Video. ${left.charAt(0).toUpperCase()}${left.slice(1)} left`;
  }
  return seconds === null ? "Video" : `Video, ${lengthOf(seconds)}`;
}

/** `closesTasks`: they can close a task themselves, so nobody is named. */
function lineOf(task: Task, closesTasks: boolean): string {
  const ask = closesTasks ? "" : " HR or the owner can close this task.";
  const misfits: Record<Misfit, string> = {
    wrongWorkType: `This document isn't meant for your work type.${ask}`,
    workTypeNotSet: "Your work type isn't set yet. A developer can set it.",
    notMarked: `This document can't be opened yet.${ask}`,
  };
  const lines: Record<Task["kind"], string> = {
    video: videoLine(task),
    acknowledge: "Open it, then sign that you received it",
    sign: "Read and sign",
    taxform: "Fill in and sign. About 10 minutes, in one go",
  };
  return task.misfit ? misfits[task.misfit] : lines[task.kind];
}

/** The tasks given since the person last had none open, in the order given.
 * None when nothing is open. */
function currentRound(tasks: Task[]): Task[] {
  if (!tasks.some(isOpen)) return [];
  let round: Task[] = [];
  let lastEnd = 0;
  for (const task of tasks) {
    if (task.givenAt > lastEnd) round = [];
    round.push(task);
    const end = isOpen(task) ? Infinity : (task.closedAt ?? task.givenAt);
    lastEnd = Math.max(lastEnd, end);
  }
  return round;
}

function watchConnection(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** What someone else closed while the list was on screen, for a screen reader.
 * The list itself changes in place. */
function useJustClosed(tasks: Task[] | undefined): Task[] {
  const [before, setBefore] = useState(tasks);
  const [closed, setClosed] = useState<Task[]>([]);
  if (tasks && tasks !== before) {
    const wasOpen = new Set(before?.filter(isOpen).map((t) => t.assignmentId));
    const now = tasks.filter((t) => isClosed(t) && wasOpen.has(t.assignmentId));
    setBefore(tasks);
    if (now.length > 0) setClosed(now);
  }
  return closed;
}

/** "Your required tasks": the caller's own, for everybody signed in. */
export function RequiredTasks({
  token,
  closesTasks,
}: {
  token: string;
  closesTasks: boolean;
}) {
  const tasks = useQuery(api.onboarding.mine, { token })?.tasks;
  const justClosed = useJustClosed(tasks);
  const online = useSyncExternalStore(
    watchConnection,
    () => navigator.onLine,
    () => true,
  );
  const round = currentRound(tasks ?? []);
  const left = round.filter(isOpen).length;
  const ended = round.length - left;

  return (
    <>
      <p className={online ? "admin-sr-only" : "adm-archived"} role="status">
        {online ? null : "You're offline."}
      </p>
      <PageHeader
        title="Your required tasks"
        meta={left > 0 && "The admin is open. Please finish these soon."}
      />
      <div className="admin-sr-only" role="status">
        {justClosed.map((task) => (
          <p key={task.assignmentId}>
            {task.title} is closed: <State task={task} />.
          </p>
        ))}
      </div>
      {tasks === undefined ? (
        <LoadingState rows={5} />
      ) : left === 0 ? (
        <EmptyState title="You have no required tasks right now." />
      ) : (
        <div className="adm-split">
          <div className="adm-split__main">
            <p>Do them in any order.</p>
            <div className="ob-progress">
              <p>
                {round.some(isClosed)
                  ? `${left} left of ${round.length}`
                  : `${ended} of ${round.length} done`}
              </p>
              <div className="ob-steps" aria-hidden="true">
                {round.map(({ assignmentId }, i) => (
                  <span
                    key={assignmentId}
                    className={i < ended ? "ob-steps__done" : undefined}
                  />
                ))}
              </div>
            </div>
            <ol role="list" className="admin-list" aria-label="Required tasks">
              {round.map((task) => (
                <li key={task.assignmentId} className="admin-row ob-row">
                  <span className="admin-row__main">
                    <span className="admin-row__title">{task.title}</span>{" "}
                    <span className="admin-row__meta">
                      {lineOf(task, closesTasks)}
                    </span>
                  </span>{" "}
                  <State task={task} />
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </>
  );
}

type CardProps = { token: string; onOpen: () => void };

function Card({ token, onOpen }: CardProps) {
  const tasks = useQuery(api.onboarding.mine, { token })?.tasks;
  const open = tasks?.filter(isOpen).length ?? 0;
  if (open === 0) return null;
  return (
    <div className="admin-list ob-card">
      <ScreenLink className="admin-row" to={{ name: "tasks" }} onOpen={onOpen}>
        <span className="admin-row__main">
          <span className="admin-row__title">
            You have {countOf(open, "required task")}
          </span>{" "}
          <span className="admin-row__meta">
            See your {open === 1 ? "task" : "tasks"}
          </span>
        </span>
        <Icon name="chevron-right" className="admin-row__chev" />
      </ScreenLink>
    </div>
  );
}

/** Over a person's first screen while they have open tasks. When it fails it
 * isn't there: the screen under it matters more. */
export const RequiredTasksCard = (props: CardProps) => (
  <ScreenBoundary quiet>
    <Card {...props} />
  </ScreenBoundary>
);
