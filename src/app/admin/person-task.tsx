"use client";

import { useMutation, useQuery } from "convex/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { MayClose } from "../../../convex/lib/onboardingClose";
import { outranks, ROLE_LABELS } from "../../../convex/lib/permissions";
import { ask, recheckQuestions, returnFocusTo, useAskWhy } from "./ask";
import { CloseTaskForm } from "./close-task";
import { formatDay } from "./figures";
import { HistoryList } from "./history-list";
import { ScreenLink } from "./links";
import { OnboardingState } from "./onboarding-state";
import { canSeeTasksOf, displayName, type Me, type Person } from "./people";
import type { Task as ListedTask } from "./person-tasks";
import { stateOf } from "./required-tasks";
import { type Back, LoadingState, PageHeader, RecordGone } from "./shell";
import { TaskNote } from "./task-note";
import { WORK_TYPE_LABELS } from "./work-type";

/** `mayEnd`: whether this viewer may close it. The server doesn't send it yet.
 * Without it nothing is offered, and nothing is guessed from their role. */
type Task = ListedTask & { mayEnd?: MayClose | null };

const isOpen = (task: Task) => task.state === "open";

const particulars = ({ role, workType }: Person) =>
  [
    role ? ROLE_LABELS[role] : null,
    workType ? WORK_TYPE_LABELS[workType].toLowerCase() : null,
  ].filter((part) => part !== null);

/** Why it can't be opened or signed, for somebody else's open task. */
function MisfitNote({
  task,
  person,
  back,
  canSetWorkType,
}: {
  task: Task;
  person: Person;
  back: Back;
  canSetWorkType: boolean;
}) {
  const name = displayName(person);
  switch (task.misfit) {
    case null:
      return null;
    case "notMarked":
      return <TaskNote title="This document can't be opened yet." />;
    case "workTypeNotSet":
      return (
        <TaskNote
          title={`${name} has no work type yet, so this document can't be opened or signed.`}
        >
          {canSetWorkType ? (
            <p>
              <ScreenLink to={back.to} onOpen={back.onOpen}>
                Set work type
              </ScreenLink>
            </p>
          ) : null}
        </TaskNote>
      );
    case "wrongWorkType": {
      const others =
        person.workType === "contractor" ? "employees" : "contractors";
      return (
        <TaskNote title={`This document is for ${others} only.`}>
          <p>
            {name} can't open or sign it.
            {task.mayEnd?.may ? " Close this task." : null}
          </p>
        </TaskNote>
      );
    }
  }
}

/** What stands in place of the button, or null for nothing at all. */
function whyNot(answer: Task["mayEnd"], person: Person, me: Me): ReactNode {
  if (!answer || answer.may) return null;
  switch (answer.cause) {
    case "signing":
      // The same words on every one of these tasks.
      return <p>Only the accounts that run signing can close this task.</p>;
    case "own":
      // Nobody is above these two, so there is nobody to send them to.
      return me.role === "owner" || me.role === "developer" ? null : (
        <p>Only someone above you can close your own tasks.</p>
      );
    case "rank":
      return <p>You can't close this person's tasks.</p>;
    case "ownerDecides": {
      const on = formatDay(answer.at);
      const refused =
        answer.why === "refused" || answer.why === "refusedEarlier";
      // The site's owner account is an owner, so it can't close one of these.
      const nobodyCan = !outranks("owner", person.role);
      return (
        <TaskNote
          title={
            nobodyCan
              ? "You can't close this task."
              : "The owner decides what happens next."
          }
        >
          <p>
            {refused
              ? `A refusal of this document is on record from ${on}.`
              : `They said on ${on} that they don't want to sign this document.`}
          </p>
          {nobodyCan ? null : (
            <p>Only the site's owner account can close this task.</p>
          )}
          <p>Talk with them. Pay they have earned doesn't depend on this.</p>
        </TaskNote>
      );
    }
    default:
      // A new cause needs words of its own: without them this doesn't compile.
      answer satisfies never;
      return null;
  }
}

const historyOf = (task: Task, person: Person, own: boolean) => {
  const given = {
    key: "given",
    what: "Given",
    at: task.givenAt,
    // The server doesn't tell people who gave them a task.
    by: own ? undefined : task.givenBy,
  };
  if (isOpen(task) || task.closedAt === null) return [given];
  const ended =
    task.state === "done"
      ? { what: "Finished", by: displayName(person) }
      : { what: "Closed", by: task.closedBy };
  return [{ key: "ended", at: task.closedAt, ...ended }, given];
};

function Shown({
  token,
  me,
  person,
  task,
  back,
}: {
  token: string;
  me: Me;
  person: Person;
  task: Task;
  back: Back;
}) {
  const closeTask = useMutation(api.onboarding.closeTask);
  const askWhy = useAskWhy();
  const state = useRef<HTMLDivElement>(null);
  const [closed, setClosed] = useState(false);
  const open = isOpen(task);
  const own = person.id === me.id;

  const stillOpen = useRef(open);
  /** Where the question is: not there, being answered, or sent. */
  const asking = useRef<"no" | "yes" | "sent">("no");

  // Somebody else ended it, or the person did, while the question was open.
  const tellEnded = () => {
    // After Back, `failedAway` tells it.
    if (!state.current) return;
    if (stillOpen.current || asking.current !== "yes") return;
    ask({ text: "This task has ended already.", yes: "OK" });
    recheckQuestions();
    returnFocusTo(state.current);
  };
  useEffect(() => {
    stillOpen.current = open;
    tellEnded();
  });

  const askToClose = () => {
    asking.current = "yes";
    askWhy({
      text: `Close “${task.title}”?`,
      more: "It will show as closed, by you. It never counts as signed or done.",
      yes: "Close this task",
      holds: () => stillOpen.current,
      failedAway: (failure) => `You tried to close “${task.title}”. ${failure}`,
      onNo: () => {
        asking.current = "no";
      },
      onYes: () => {
        asking.current = "no";
        setClosed(true);
        state.current?.focus();
      },
      form: (props) => (
        <CloseTaskForm
          {...props}
          isTaxForm={task.kind === "taxform"}
          close={async (reason) => {
            asking.current = "sent";
            try {
              await closeTask({
                token,
                assignmentId: task.assignmentId,
                reason,
              });
            } catch (refusal) {
              asking.current = "yes";
              tellEnded();
              throw refusal;
            }
          }}
        />
      ),
    });
  };

  const instead = open ? whyNot(task.mayEnd, person, me) : null;
  return (
    <>
      <PageHeader
        back={back}
        title={task.title}
        meta={[displayName(person), ...particulars(person)].join(", ")}
      />
      <div className="adm-split">
        <div className="adm-split__main">
          <div className="admin-card ob-state" ref={state} tabIndex={-1}>
            {task.kind === "taxform" && open ? (
              "Not done yet"
            ) : (
              <OnboardingState
                viewer={own ? "person" : "hr"}
                state={stateOf({ ...task, secondsLeft: null })}
              />
            )}
            <p
              className={closed ? "admin-note" : "admin-sr-only"}
              role="status"
            >
              {closed ? "Closed." : ""}
            </p>
          </div>
          {open && !own ? (
            <MisfitNote
              task={task}
              person={person}
              back={back}
              canSetWorkType={me.permissions.includes("users.manage")}
            />
          ) : null}
          {open && task.mayEnd?.may ? (
            <section className="admin-card" aria-labelledby="task-what-now">
              <h2 className="admin-card__title" id="task-what-now">
                What now?
              </h2>
              <ul role="list" className="admin-list">
                <li>
                  <button
                    type="button"
                    className="admin-row ob-row"
                    data-harmless=""
                    onClick={askToClose}
                  >
                    <span className="admin-row__main">
                      <span className="admin-row__title">
                        <Icon name="circle-slash-2" size={16} /> Close this task
                      </span>{" "}
                      <span className="admin-row__meta">
                        Needs a reason. It never counts as signed or done.
                      </span>
                    </span>
                    <Icon name="chevron-right" className="admin-row__chev" />
                  </button>
                </li>
              </ul>
            </section>
          ) : (
            instead
          )}
        </div>
        <div className="adm-split__side">
          <HistoryList
            id="task-history"
            title="History"
            items={historyOf(task, person, own)}
            more={false}
          />
        </div>
      </div>
    </>
  );
}

function OfPerson(props: {
  token: string;
  me: Me;
  person: Person;
  id: Id<"onboardingAssignments">;
  back: Back;
}) {
  const { token, person, id, back } = props;
  const answer = useQuery(api.onboarding.forPerson, {
    token,
    userId: person.id,
  });
  if (!answer) return <Loading back={back} />;
  const task = answer.tasks.find(({ assignmentId }) => assignmentId === id);
  if (!task) return <RecordGone noun="task" back={back} />;
  return <Shown {...props} task={task} />;
}

const Loading = ({ back }: { back: Back }) => (
  <>
    <PageHeader back={back} title="Required task" />
    <LoadingState rows={5} />
  </>
);

/** One required task of one person, for who may manage them: its state, what can
 * be done about it, and its history. */
export function PersonTask({
  token,
  me,
  id,
  personId,
  onOpenPerson,
}: {
  token: string;
  me: Me;
  id: Id<"onboardingAssignments">;
  personId: Id<"adminUsers">;
  onOpenPerson: () => void;
}) {
  const people = useQuery(api.people.list, { token });
  const person = people?.find((p) => p.id === personId);
  const back: Back = {
    label: person ? displayName(person) : "Their page",
    to: { name: "people", id: personId },
    onOpen: onOpenPerson,
  };
  if (!people) return <Loading back={back} />;
  // Not asked for: the server would refuse, and an address can hold anything.
  if (!person || !canSeeTasksOf(me, person)) {
    return <RecordGone noun="task" back={back} />;
  }
  return <OfPerson token={token} me={me} person={person} id={id} back={back} />;
}
