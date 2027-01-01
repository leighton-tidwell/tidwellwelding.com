"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { type ComponentProps, useState, useSyncExternalStore } from "react";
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

/** One row of a person's own list. */
export type Task = FunctionReturnType<
  typeof api.onboarding.mine
>["tasks"][number];
type Misfit = NonNullable<Task["misfit"]>;

const isOpen = (task: Task) => task.state === "open";
/** Ended by someone in another way than by doing it here. */
const isClosed = (task: Task) => !isOpen(task) && task.state !== "done";

const MISFIT_STATE: Record<Misfit, PersonState> = {
  wrongWorkType: { kind: "not-for-work-type" },
  workTypeNotSet: { kind: "work-type-not-set" },
  notMarked: { kind: "to-do" },
};

export function stateOf(
  task: Omit<Task, "seconds" | "askedAgain" | "sent">,
): PersonState {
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
export const State = ({ task }: { task: Task }) => (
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
export function lineOf(task: Task, closesTasks: boolean): string {
  const who = task.kind === "sign" ? "The owner" : "HR or the owner";
  const ask = closesTasks ? "" : ` ${who} can close this task.`;
  const misfits: Record<Misfit, string> = {
    wrongWorkType: `This document isn't meant for your work type.${ask}`,
    workTypeNotSet: "Your work type isn't set yet. A developer can set it.",
    notMarked: `This document can't be opened yet.${ask}`,
  };
  const lines: Record<Task["kind"], string> = {
    video: videoLine(task),
    acknowledge: "Open it, then sign that you received it",
    sign: "Read and sign",
    taxform:
      task.state === "done"
        ? "Send a new one if something in it is wrong or changes"
        : "Fill in and sign. About 10 minutes, in one go",
  };
  return task.misfit ? misfits[task.misfit] : lines[task.kind];
}

/** What the button of the next task says. */
function startOf(task: Task): string {
  const starts: Record<Task["kind"], string> = {
    video: task.secondsLeft === null ? "Start video" : "Carry on",
    acknowledge: "Open and sign",
    sign: "Read and sign",
    taxform: "Start",
  };
  return starts[task.kind];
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

/** Says so while there is no connection. Always drawn, so that a screen reader
 * hears it change. */
export function OfflineLine({
  form = false,
}: {
  /** The page has something to fill in, and it is kept. */
  form?: boolean;
}) {
  const online = useSyncExternalStore(
    watchConnection,
    () => navigator.onLine,
    () => true,
  );
  return (
    <p className={online ? "admin-sr-only" : "adm-archived"} role="status">
      {online ? null : "You're offline."}
      {!online && form && " What you typed stays here."}
    </p>
  );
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

/** The W-9 has a page of its own outside the admin, for a new one too. It loads
 * in this tab, as the sign-in is known to this tab only. */
export const opensW9 = ({ kind, state, misfit }: Task) =>
  kind === "taxform" && (state === "done" || (state === "open" && !misfit));

/** To what a row opens. */
function TaskLink({
  task,
  onOpen,
  ...link
}: { task: Task; onOpen: () => void } & ComponentProps<"a">) {
  return opensW9(task) ? (
    <a {...link} href="/admin/w9" />
  ) : (
    <ScreenLink
      {...link}
      to={{ name: "task", id: task.assignmentId }}
      onOpen={onOpen}
    />
  );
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
      <TaskLink className="admin-row ob-row" task={task} onOpen={onOpen}>
        {words}
        <Icon name="chevron-right" className="admin-row__chev" />
      </TaskLink>
    );
  }
  return (
    <div className="admin-row ob-row ob-row--now">
      {words}
      <span className="ob-row__start">
        <TaskLink
          className="tsws-btn tsws-btn--primary tsws-btn--md"
          aria-label={`${startOf(task)}: ${task.title}`}
          task={task}
          onOpen={onOpen}
        >
          <span className="tsws-btn__label">{startOf(task)}</span>
        </TaskLink>
      </span>
    </div>
  );
}

/** "Your required tasks": the caller's own, for everybody signed in. */
export function RequiredTasks({
  token,
  closesTasks,
  onOpen,
}: {
  token: string;
  closesTasks: boolean;
  onOpen: (id: Task["assignmentId"]) => void;
}) {
  const tasks = useQuery(api.onboarding.mine, { token })?.tasks;
  const justClosed = useJustClosed(tasks);
  const round = currentRound(tasks ?? []);
  const left = round.filter(isOpen).length;
  const ended = round.length - left;
  const next = round.find((task) => isOpen(task) && !task.misfit);
  const signedW9 = tasks
    ?.filter(({ kind, state }) => kind === "taxform" && state === "done")
    .at(-1);

  return (
    <>
      <OfflineLine />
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
          </div>
        </div>
      )}
      {signedW9 && !round.includes(signedW9) && (
        <ul role="list" className="admin-list" aria-label="Your signed W-9">
          <li>
            <Row
              task={signedW9}
              next={false}
              closesTasks={closesTasks}
              onOpen={() => onOpen(signedW9.assignmentId)}
            />
          </li>
        </ul>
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
