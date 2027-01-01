"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { dayOf } from "../../../convex/lib/dates";
import { dueOf, inDueOrder } from "./due-words";
import { formatDay } from "./figures";
import { cannotFocus, focusScreenHeading, useFocusPassedOn } from "./focus";
import { ScreenLink, type View } from "./links";
import { OnboardingState, type PersonState } from "./onboarding-state";
import {
  countOf,
  EmptyState,
  LoadingState,
  PageHeader,
  ScreenBoundary,
} from "./shell";
import { useMinuteTick } from "./use-minute-tick";

/** One row of a person's own list. */
export type Task = FunctionReturnType<
  typeof api.onboarding.mine
>["tasks"][number];
type Misfit = NonNullable<Task["misfit"]>;

/** The kind whose words fit. A paper to sign that is only received is never
 * called agreed or signed. */
export const readsAs = ({
  kind,
  act,
}: Pick<Task, "kind" | "act">): Task["kind"] =>
  kind === "sign" && act === "received" ? "acknowledge" : kind;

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
  const kind = readsAs(task);
  switch (task.state) {
    case "open":
      if (task.misfit) return MISFIT_STATE[task.misfit];
      return { kind: task.secondsLeft === null ? "to-do" : "started" };
    case "done":
      return kind === "taxform" ? { kind: "w9-signed", on } : DONE_STATE[kind];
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
    taxform: "Fill in and sign. About 10 minutes, in one go",
  };
  return task.misfit ? misfits[task.misfit] : lines[readsAs(task)];
}

/** What the button of the next task says. */
function startOf(task: Task): string {
  const starts: Record<Task["kind"], string> = {
    video: task.secondsLeft === null ? "Start video" : "Carry on",
    acknowledge: "Open and sign",
    sign: "Read and sign",
    taxform: "Start",
  };
  return starts[readsAs(task)];
}

/** The required tasks given since the person last had none open, the soonest due
 * first. With nothing open, the ones they had last. Everything that is counted
 * comes from here, so an optional video never is. */
function lastRound(tasks: Task[]): Task[] {
  let round: Task[] = [];
  let lastEnd = 0;
  // Not in the order of the list: an optional video that becomes required keeps
  // its place there, above tasks that were given before it did.
  const byTime = tasks
    .filter((task) => task.required)
    .sort((a, b) => a.givenAt - b.givenAt);
  for (const task of byTime) {
    if (task.givenAt > lastEnd) round = [];
    round.push(task);
    const end = isOpen(task) ? Infinity : (task.closedAt ?? task.givenAt);
    lastEnd = Math.max(lastEnd, end);
  }
  return inDueOrder(tasks.filter((task) => round.includes(task)));
}

/** The optional videos they can still watch. */
const openOptional = (tasks: Task[] = []) =>
  tasks.filter((task) => !task.required && isOpen(task));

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

/** Until when an open task is to be done. Without a date it says nothing. */
function DueDay({ task, today }: { task: Task; today: string }) {
  const { kind, words } = dueOf(task.dueOn, today);
  if (kind === "none" || !isOpen(task)) return null;
  return <span className={`admin-row__meta ob-due--${kind}`}>{words}</span>;
}

/** One task, all of it a link. The next one says so on a button. */
function Row({
  task,
  today,
  next,
  closesTasks,
  onOpen,
}: {
  task: Task;
  today: string;
  next: boolean;
  closesTasks: boolean;
  onOpen: () => void;
}) {
  const to = { name: "task", id: task.assignmentId } as const;
  const words = (
    <>
      <span className="admin-row__main">
        <span className="admin-row__title">{task.title}</span>{" "}
        <span className="admin-row__meta">{lineOf(task, closesTasks)}</span>{" "}
        <DueDay task={task} today={today} />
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

/** Goes away with its last video, and the title has the focus then. */
function OptionalList({
  alone,
  heading,
  children,
}: {
  /** As wide as the box over it, and not as the list. */
  alone: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  const box = useFocusPassedOn<HTMLElement>(focusScreenHeading);
  return (
    <section
      className={`adm-split ob-optional${alone ? " adm-split--alone" : ""}`}
      aria-labelledby="optional-videos"
      ref={box}
    >
      <div className="adm-split__main">
        <h2
          className="adm-section-title"
          id="optional-videos"
          ref={heading}
          tabIndex={-1}
        >
          Optional videos
        </h2>
        <ul
          role="list"
          className="admin-list"
          aria-labelledby="optional-videos"
        >
          {children}
        </ul>
      </div>
    </section>
  );
}

/** "Your required tasks": the caller's own, for everybody signed in. */
export function RequiredTasks({
  token,
  closesTasks,
  atOptional = false,
  onOpen,
}: {
  token: string;
  closesTasks: boolean;
  /** Opens at the heading "Optional videos", when it is there. */
  atOptional?: boolean;
  onOpen: (id: Task["assignmentId"]) => void;
}) {
  const tasks = useQuery(api.onboarding.mine, { token })?.tasks;
  const today = dayOf(useMinuteTick());
  const justClosed = useJustClosed(tasks);
  const round = lastRound(tasks ?? []);
  const left = round.filter(isOpen).length;
  const ended = round.length - left;
  const next = round.find((task) => isOpen(task) && !task.misfit);
  const optional = openOptional(tasks);
  const optionalHeading = useRef<HTMLHeadingElement>(null);
  const loaded = tasks !== undefined;
  // Once, when the list is there: a video that is given later moves nobody.
  useEffect(() => {
    const at = document.activeElement;
    // Nor does it move somebody who has gone on from the title.
    if (!loaded || !atOptional || !(cannotFocus(at) || at?.matches("h1")))
      return;
    optionalHeading.current?.scrollIntoView({ block: "start" });
    optionalHeading.current?.focus({ preventScroll: true });
  }, [loaded, atOptional]);
  const rowsOf = (some: Task[]) =>
    some.map((task) => (
      <li key={task.assignmentId}>
        <Row
          task={task}
          today={today}
          next={task === next}
          closesTasks={closesTasks}
          onOpen={() => onOpen(task.assignmentId)}
        />
      </li>
    ));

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
              {rowsOf(round)}
            </ol>
            <p>Need help? Ask the office.</p>
          </div>
        </div>
      )}
      {optional.length > 0 && (
        <OptionalList alone={left === 0} heading={optionalHeading}>
          {rowsOf(optional)}
        </OptionalList>
      )}
    </>
  );
}

type CardProps = { token: string; onOpen: () => void };

/** How many tasks the card names. */
const NAMED = 3;

function Card({ token, onOpen }: CardProps) {
  const tasks = useQuery(api.onboarding.mine, { token })?.tasks;
  const today = dayOf(useMinuteTick());
  const round = lastRound(tasks ?? []);
  const open = round.filter(isOpen);
  if (open.length === 0) return <DoneCard round={round} today={today} />;
  const more = open.length - NAMED;
  return (
    <div className="admin-list ob-card">
      <div className="admin-row ob-card__row">
        <div className="admin-row__main">
          <div className="ob-card__head">
            <ScreenLink
              className="admin-row__title ob-card__link"
              to={{ name: "tasks" }}
              onOpen={onOpen}
            >
              You have {countOf(open.length, "required task")}
            </ScreenLink>
            {open.some((task) => dueOf(task.dueOn, today).kind === "late") && (
              <span className="adm-status adm-status--overdue">Late</span>
            )}
          </div>
          <ul role="list" className="ob-card__tasks">
            {open.slice(0, NAMED).map((task) => (
              <li key={task.assignmentId}>
                <span>{task.title}</span> <DueDay task={task} today={today} />
              </li>
            ))}
            {more > 0 && <li className="admin-row__meta">and {more} more</li>}
          </ul>
        </div>
        <Icon name="chevron-right" className="admin-row__chev" />
      </div>
    </div>
  );
}

/** For the rest of the day on which the person did the last one themselves. */
function DoneCard({ round, today }: { round: Task[]; today: string }) {
  const end = Math.max(...round.map((task) => task.closedAt ?? 0));
  const last = round.find((task) => task.closedAt === end);
  if (last?.state !== "done" || dayOf(end) !== today) return null;
  const one = round.length === 1;
  const all = one ? "It's done." : `All ${round.length} are done.`;
  return (
    <div className="admin-list ob-card ob-card--done">
      <div className="admin-row">
        <div className="admin-row__main">
          <span className="admin-row__title">
            You finished your required {one ? "task" : "tasks"}
          </span>
          <span className="admin-row__meta ob-state ob-state--done">
            <Icon name="circle-check" size={18} />
            {round.some(isClosed) ? "Nothing is left to do." : all}
          </span>
        </div>
      </div>
    </div>
  );
}

function OptionalCard({
  token,
  onOpen,
}: {
  token: string;
  onOpen: (view: View) => void;
}) {
  const open = openOptional(useQuery(api.onboarding.mine, { token })?.tasks);
  if (open.length === 0) return null;
  const to = { name: "tasks", id: "optional-videos" } as const;
  return (
    <div className="admin-list ob-card">
      <div className="admin-row ob-card__row">
        <div className="admin-row__main">
          <ScreenLink
            className="admin-row__title ob-card__link"
            to={to}
            onOpen={() => onOpen(to)}
          >
            Optional videos
          </ScreenLink>
          <span className="admin-row__meta">
            {countOf(open.length, "video")}. You don't have to watch{" "}
            {open.length === 1 ? "it" : "them"}.
          </span>
        </div>
        <Icon name="chevron-right" className="admin-row__chev" />
      </div>
    </div>
  );
}

/** On a person's own profile while they have an optional video open. When it
 * fails it isn't there: the details under it matter more. */
export const OptionalVideosCard = (
  props: ComponentProps<typeof OptionalCard>,
) => (
  <ScreenBoundary quiet>
    <OptionalCard {...props} />
  </ScreenBoundary>
);

/** Over a person's first screen while they have open tasks, and on the day they
 * finish them. When it fails it isn't there: the screen under it matters more. */
export const RequiredTasksCard = (props: CardProps) => (
  <ScreenBoundary quiet>
    <Card {...props} />
  </ScreenBoundary>
);
