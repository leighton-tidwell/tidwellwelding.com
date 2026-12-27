"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState, useSyncExternalStore } from "react";
import { Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { formatDay } from "./figures";
import { ScreenLink } from "./links";
import { LockedClock } from "./locked-clock";
import { Finished, useFinished } from "./locked-finished";
import { OnboardingState, type PersonState } from "./onboarding-state";
import {
  type Back,
  countOf,
  EmptyState,
  LoadingState,
  PageHeader,
  ScreenBoundary,
} from "./shell";

/** One row of a person's own list. */
export type Task = FunctionReturnType<
  typeof api.onboarding.mine
>["tasks"][number];
type Misfit = NonNullable<Task["misfit"]>;

export const isOpen = (task: Task) => task.state === "open";
/** Ended by someone in another way than by doing it here. */
const isClosed = (task: Task) => !isOpen(task) && task.state !== "done";

const MISFIT_STATE: Record<Misfit, PersonState> = {
  wrongWorkType: { kind: "not-for-work-type" },
  workTypeNotSet: { kind: "work-type-not-set" },
  notMarked: { kind: "to-do" },
};

function stateOf(task: Task): PersonState {
  switch (task.state) {
    case "open":
      if (task.misfit) return MISFIT_STATE[task.misfit];
      return { kind: task.secondsLeft === null ? "to-do" : "started" };
    case "done":
      return DONE_STATE[task.kind];
    case "waived":
    case "paper":
    case "declined":
      return {
        kind: "closed",
        by: task.closedBy || "someone who no longer has an account",
        // An ended task always has its own date.
        on: formatDay(task.closedAt ?? task.givenAt),
      };
  }
}

const DONE_STATE: Record<Task["kind"], PersonState> = {
  video: { kind: "watched" },
  acknowledge: { kind: "received" },
  sign: { kind: "agreed" },
};

/** Always the person's own words here, whatever their role. */
export const State = ({ task }: { task: Task }) => (
  <OnboardingState viewer="person" state={stateOf(task)} />
);

const lengthOf = (seconds: number) =>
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
export function lineOf(task: Task, closesTasks: boolean): string {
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
  };
  return task.misfit ? misfits[task.misfit] : lines[task.kind];
}

/** What the button of the next task says. */
function startOf(task: Task): string {
  const starts: Record<Task["kind"], string> = {
    video: task.secondsLeft === null ? "Start video" : "Carry on",
    acknowledge: "Open and sign",
    sign: "Read and sign",
  };
  return starts[task.kind];
}

/** The tasks given since the person last had none open, in the order given.
 * With nothing open now, the ones they finished last. */
export function currentRound(tasks: Task[]): Task[] {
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

/** One task, all of it a link. The next one says so on a button. */
function Row({
  task,
  next,
  closesTasks,
  onOpen,
}: {
  task: Task;
  next: boolean;
  closesTasks: boolean;
  onOpen: () => void;
}) {
  const to = { name: "task", id: task.assignmentId } as const;
  const words = (
    <>
      <span className="admin-row__main">
        <span className="admin-row__title">{task.title}</span>{" "}
        <span className="admin-row__meta">{lineOf(task, closesTasks)}</span>
      </span>{" "}
      <State task={task} />
    </>
  );
  if (!next) {
    return (
      <ScreenLink className="admin-row ob-row" to={to} onOpen={onOpen}>
        {words}
        <Icon name="chevron-right" className="admin-row__chev" />
      </ScreenLink>
    );
  }
  return (
    <div className="admin-row ob-row ob-row--now">
      {words}
      <span className="ob-row__start">
        <ScreenLink
          className="tsws-btn tsws-btn--primary tsws-btn--md"
          aria-label={`${startOf(task)}: ${task.title}`}
          to={to}
          onOpen={onOpen}
        >
          <span className="tsws-btn__label">{startOf(task)}</span>
        </ScreenLink>
      </span>
    </div>
  );
}

function watchWidth(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

type ListProps = {
  token: string;
  closesTasks: boolean;
  /** The rest of the console waits for these tasks. */
  locked: boolean;
  /** They have hours of their own, so a running shift can be ended here. */
  hasClock: boolean;
  /** The console has just opened: where to go once nothing is left to do. */
  opened: { next: Back | undefined } | null;
  onOpen: (id: Task["assignmentId"]) => void;
};

/** "Your required tasks": the caller's own, for everybody signed in. */
export const RequiredTasks = (props: ListProps) => (
  <ScreenBoundary
    below={
      props.locked &&
      props.hasClock && (
        <div className="ob-below">
          <LockedClock token={props.token} />
        </div>
      )
    }
  >
    <List {...props} />
  </ScreenBoundary>
);

function List({
  token,
  closesTasks,
  locked,
  hasClock,
  opened,
  onOpen,
}: ListProps) {
  const mine = useQuery(api.onboarding.mine, { token });
  const tasks = mine?.tasks;
  const finished = useFinished(opened !== null, tasks?.some(isOpen));
  const justClosed = useJustClosed(tasks);
  const online = useSyncExternalStore(
    watchConnection,
    () => navigator.onLine,
    () => true,
  );
  const round = currentRound(tasks ?? []);
  const left = round.filter(isOpen).length;
  const ended = round.length - left;
  const next = round.find((task) => isOpen(task) && !task.misfit);
  // Beside the list there is room for the clock (.adm-split in admin.css), and
  // Tab gets to it after the list.
  const beside = useSyncExternalStore(
    watchWidth,
    () => locked && window.matchMedia("(min-width: 1100px)").matches,
    () => false,
  );
  // The key keeps it as it is when the window gets wider or narrower.
  const clock = locked && hasClock && (
    <div className="adm-split__side" key="clock">
      <LockedClock token={token} />
    </div>
  );
  const lockedTitle =
    round.length === 1
      ? "One task before the admin opens"
      : "Finish these to start";
  const instead =
    tasks === undefined ? (
      <LoadingState rows={5} />
    ) : left === 0 ? (
      <EmptyState title="You have no required tasks right now." />
    ) : null;

  if (finished && opened && mine) {
    return <Finished {...mine} round={round} next={opened.next} />;
  }
  return (
    <>
      <p className={online ? "admin-sr-only" : "adm-archived"} role="status">
        {online ? null : "You're offline."}
      </p>
      <PageHeader
        title={locked && left > 0 ? lockedTitle : "Your required tasks"}
        meta={
          left > 0 &&
          (locked
            ? "Finish your required tasks to open the rest of the admin."
            : "The admin is open. Please finish these soon.")
        }
      />
      <div className="admin-sr-only" role="status">
        {justClosed.map((task) => (
          <p key={task.assignmentId}>
            {task.title} is closed: <State task={task} />.
          </p>
        ))}
      </div>
      {instead && !locked ? (
        instead
      ) : (
        <div className="adm-split">
          {!beside && clock}
          <div className="adm-split__main" key="list">
            {instead ?? (
              <>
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
                <ol
                  role="list"
                  className="admin-list"
                  aria-label="Required tasks"
                >
                  {round.map((task) => (
                    <li key={task.assignmentId}>
                      <Row
                        task={task}
                        next={task === next}
                        closesTasks={closesTasks}
                        onOpen={() => onOpen(task.assignmentId)}
                      />
                    </li>
                  ))}
                </ol>
                <p>Need help? Ask the office.</p>
              </>
            )}
          </div>
          {beside && clock}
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
