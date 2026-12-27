"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatClock, formatDay } from "./figures";
import { OnboardingState } from "./onboarding-state";
import { stateOf } from "./required-tasks";
import { EmptyState, LoadingState, ScreenBoundary } from "./shell";

type Task = FunctionReturnType<
  typeof api.onboarding.forPerson
>["tasks"][number];
type Props = {
  token: string;
  person: { id: Id<"adminUsers"> };
  me: { id: Id<"adminUsers"> };
};

const isOpen = (task: Task) => task.state === "open";
/** For the order only. The type allows no time; the server always gives one. */
const endOf = (task: Task) => task.closedAt ?? task.givenAt;

const MISFIT_LINE: Record<NonNullable<Task["misfit"]>, string> = {
  wrongWorkType: "For contractors only.",
  workTypeNotSet: "Set a work type first.",
  notMarked: "This document can't be opened yet.",
};

/** Null for one that somebody closed (its state says by whom and when), and
 * for a finished one without a time. */
function lineOf(task: Task, own: boolean): string | null {
  if (task.misfit) {
    // Nobody closes their own task here, and a work type can still be set.
    const closable = !own && task.misfit !== "workTypeNotSet";
    return MISFIT_LINE[task.misfit] + (closable ? " Close this task." : "");
  }
  if (isOpen(task)) {
    const by = task.givenBy === null ? "" : ` by ${task.givenBy}`;
    return `Given ${formatDay(task.givenAt)}${by}`;
  }
  if (task.state !== "done" || task.closedAt === null) return null;
  return `Finished ${formatDay(task.closedAt)}, ${formatClock(task.closedAt)}`;
}

function Row({ task, own }: { task: Task; own: boolean }) {
  const line = lineOf(task, own);
  return (
    <li className="admin-row ob-row">
      <span className="admin-row__main">
        <span className="admin-row__title">{task.title}</span>{" "}
        {line ? <span className="admin-row__meta">{line}</span> : null}
      </span>{" "}
      <OnboardingState
        viewer={own ? "person" : "hr"}
        state={stateOf({ ...task, secondsLeft: null })}
      />
    </li>
  );
}

function Tasks({ token, person, me }: Props) {
  const answer = useQuery(api.onboarding.forPerson, {
    token,
    userId: person.id,
  });
  if (!answer) return <LoadingState />;
  const { canGive, tasks } = answer;
  const own = person.id === me.id;
  const open = tasks.filter(isOpen);
  const ended = tasks
    .filter((task) => !isOpen(task))
    .sort((a, b) => endOf(b) - endOf(a));

  return (
    <>
      {canGive ? null : (
        <p className="admin-note admin-card__lede">
          This account is off. Tasks can't be added or signed.
        </p>
      )}
      {tasks.length === 0 ? (
        <EmptyState
          title={
            own ? "You have no required tasks right now." : "No onboarding set"
          }
        >
          {own
            ? null
            : `They have no required tasks.${canGive ? " Add some if they need any." : ""}`}
        </EmptyState>
      ) : (
        <>
          <div className="ob-progress">
            <p>
              {ended.length} of {tasks.length} closed.
            </p>
            <div className="ob-steps" aria-hidden="true">
              {tasks.map(({ assignmentId }, i) => (
                <span
                  key={assignmentId}
                  className={i < ended.length ? "ob-steps__done" : undefined}
                />
              ))}
            </div>
          </div>
          <ol
            role="list"
            className="admin-list"
            aria-labelledby="person-required-tasks"
          >
            {[...open, ...ended].map((task) => (
              <Row key={task.assignmentId} task={task} own={own} />
            ))}
          </ol>
        </>
      )}
    </>
  );
}

/** One person's required tasks, on their page in People. When they can't be
 * read, only this card says so, in the same words whatever the reason. */
export const PersonTasks = (props: Props) => (
  <section className="admin-card" aria-labelledby="person-required-tasks">
    <h2 className="admin-card__title" id="person-required-tasks">
      Required tasks
    </h2>
    <ScreenBoundary what="This list">
      <Tasks {...props} />
    </ScreenBoundary>
  </section>
);
