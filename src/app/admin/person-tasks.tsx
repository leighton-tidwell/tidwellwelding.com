"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatClock, formatDay } from "./figures";
import { ScreenLink } from "./links";
import { OnboardingState } from "./onboarding-state";
import type { Person } from "./people";
import { stateOf } from "./required-tasks";
import { EmptyState, LoadingState, ScreenBoundary } from "./shell";

export type Task = FunctionReturnType<
  typeof api.onboarding.forPerson
>["tasks"][number];
type Props = {
  token: string;
  person: Pick<Person, "id" | "status">;
  me: { id: Id<"adminUsers"> };
  /** `papers`: the server gives only their documents to sign. */
  seen: "all" | "papers";
  onOpen: OpenTask;
};
export type OpenTask = (
  id: Id<"onboardingAssignments">,
  person: Id<"adminUsers">,
) => void;

const isOpen = (task: Task) => task.state === "open";
/** For the order only. The type allows no time; the server always gives one. */
const endOf = (task: Task) => task.closedAt ?? task.givenAt;

/** Null for one that somebody closed (its state says by whom and when), and
 * for a finished one without a time. */
function lineOf(task: Task, own: boolean): string | null {
  if (task.misfit === "notMarked") return "This document can't be opened yet.";
  if (task.misfit === "workTypeNotSet" && !own) return "Set a work type first.";
  if (isOpen(task)) {
    const by = task.givenBy === null ? "" : ` by ${task.givenBy}`;
    return `Given ${formatDay(task.givenAt)}${by}`;
  }
  if (task.state !== "done" || task.closedAt === null) return null;
  return `Finished ${formatDay(task.closedAt)}, ${formatClock(task.closedAt)}`;
}

function Row({
  task,
  own,
  person,
  onOpen,
}: { task: Task; own: boolean } & Pick<Props, "person" | "onOpen">) {
  const line = lineOf(task, own);
  const id = task.assignmentId;
  return (
    <li>
      <ScreenLink
        className="admin-row ob-row"
        to={{ name: "person-task", id, person: person.id }}
        onOpen={() => onOpen(id, person.id)}
      >
        <span className="admin-row__main">
          <span className="admin-row__title">{task.title}</span>{" "}
          {line ? <span className="admin-row__meta">{line}</span> : null}
        </span>{" "}
        <OnboardingState
          viewer={own ? "person" : "hr"}
          state={stateOf({ ...task, secondsLeft: null })}
        />
        <Icon name="chevron-right" className="admin-row__chev" />
      </ScreenLink>
    </li>
  );
}

function Tasks({ token, person, me, seen, onOpen }: Props) {
  const answer = useQuery(api.onboarding.forPerson, {
    token,
    userId: person.id,
  });
  if (!answer) return <LoadingState />;
  const { tasks } = answer;
  const own = person.id === me.id;
  const open = tasks.filter(isOpen);
  const ended = tasks
    .filter((task) => !isOpen(task))
    .sort((a, b) => endOf(b) - endOf(a));

  return (
    <>
      {person.status === "deactivated" ? (
        <p className="admin-note admin-card__lede">
          This account is off. Tasks can't be added or signed.
        </p>
      ) : null}
      {tasks.length === 0 ? (
        <EmptyState
          title={
            own ? "You have no required tasks right now." : "No onboarding set"
          }
        >
          {own ? null : "They have no required tasks."}
        </EmptyState>
      ) : (
        <>
          {seen === "all" ? (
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
          ) : null}
          <ol
            role="list"
            className="admin-list"
            aria-labelledby="person-required-tasks"
          >
            {[...open, ...ended].map((task) => (
              <Row
                key={task.assignmentId}
                task={task}
                own={own}
                person={person}
                onOpen={onOpen}
              />
            ))}
          </ol>
        </>
      )}
    </>
  );
}

const Card = (props: Props) => (
  <section className="admin-card" aria-labelledby="person-required-tasks">
    <h2 className="admin-card__title" id="person-required-tasks">
      Required tasks
    </h2>
    <ScreenBoundary what="This list">
      <Tasks {...props} />
    </ScreenBoundary>
  </section>
);

/** Nothing until there is a document to sign: they can have other tasks, and the
 * server doesn't say so. */
function PapersCard(props: Props) {
  const answer = useQuery(api.onboarding.forPerson, {
    token: props.token,
    userId: props.person.id,
  });
  return answer?.tasks.length ? <Card {...props} /> : null;
}

/** One person's required tasks, on their page in People. When they can't be
 * read, only this card says so, in the same words whatever the reason. */
export const PersonTasks = (props: Props) =>
  props.seen === "all" ? (
    <Card {...props} />
  ) : (
    <ScreenBoundary what="This list">
      <PapersCard {...props} />
    </ScreenBoundary>
  );
