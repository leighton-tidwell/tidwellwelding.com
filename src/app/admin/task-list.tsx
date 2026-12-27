"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { ask, recheckQuestions } from "./ask";
import { cannotFocus } from "./focus";
import { lengthOf } from "./required-tasks";
import {
  type Back,
  Dotted,
  EmptyState,
  LoadingState,
  PageHeader,
} from "./shell";
import { useWork } from "./use-work";

type Task = FunctionReturnType<typeof api.onboarding.tasks>[number];
type Moved = Pick<Task, "taskId" | "active">;

const FOR = {
  employee: "Employees only",
  contractor: "Contractors only",
  both: "Both",
};

const TO_DO = {
  acknowledge: "Open it, then sign that you received it",
  sign: "Read and sign",
  taxform: "Fill in and sign",
};

/** What the server doesn't know is left out, never guessed. */
function kindOf({ kind, seconds, edition }: Task): string {
  if (kind === "video") {
    return seconds === null ? "Video" : `Video, ${lengthOf(seconds)}`;
  }
  return edition === null ? TO_DO[kind] : `${TO_DO[kind]}, edition ${edition}`;
}

/** The server never lets one that is in use be stopped, so one that isn't in
 * use never was. */
const isW9 = ({ kind }: Task) => kind === "taxform";

/** A video says it only when the server does. */
function whoFor({ kind, audience }: Task): string | null {
  if (audience) return FOR[audience];
  return kind === "video" ? null : "We can't tell who this is for.";
}

function whatBringingBackDoes({ kind, edition }: Task): string {
  const words = "This gives it to nobody by itself.";
  if (kind === "video") return words;
  const last =
    edition === null ? "Its last edition" : `Its last edition, ${edition},`;
  return `${words} ${last} can be given to people again from now on.`;
}

/** Every video and document for onboarding, for who may manage them. */
export function TaskList({ token, back }: { token: string; back: Back }) {
  const tasks = useQuery(api.onboarding.tasks, { token });
  const [moved, setMoved] = useState<Moved>();
  const retired = useRef<HTMLElement>(null);
  // The button that was pressed went with the row's old place. The list has
  // the change before the answer to it comes.
  useEffect(() => {
    if (!moved || !cannotFocus(document.activeElement)) return;
    const row = document.getElementById(moved.taskId);
    (moved.active ? row?.querySelector("summary") : retired.current)?.focus();
  }, [moved]);

  const rowsOf = (group: Task[]) => (
    <ul role="list" className="admin-list ob-tasks">
      {group.map((task) => (
        <li key={task.taskId} id={task.taskId}>
          <TaskRow
            token={token}
            task={task}
            isBack={moved?.active === true && moved.taskId === task.taskId}
            onMoved={setMoved}
          />
        </li>
      ))}
    </ul>
  );
  const used = tasks?.filter((t) => t.active) ?? [];
  const unused = tasks?.filter((t) => !t.active && !isW9(t)) ?? [];
  const groups = [
    { name: "Videos", group: used.filter((t) => t.kind === "video") },
    { name: "Documents", group: used.filter((t) => t.kind !== "video") },
    {
      name: "Not in use yet",
      group: tasks?.filter((t) => !t.active && isW9(t)) ?? [],
    },
  ].filter(({ group }) => group.length > 0);

  return (
    <>
      <PageHeader
        title="Tasks and documents"
        meta="Every video and document for onboarding."
        back={back}
      />
      {tasks === undefined ? (
        <LoadingState rows={5} />
      ) : tasks.length === 0 ? (
        <EmptyState title="No tasks yet">
          Videos show here once they are saved in Resources. One that was
          already there shows after its next save.
        </EmptyState>
      ) : (
        <div className="adm-stack ob-task-groups">
          {groups.map(({ name, group }) => (
            <section key={name} className="adm-stack">
              <h2 className="adm-section-title">{name}</h2>
              {rowsOf(group)}
            </section>
          ))}
          {unused.length > 0 && (
            <details className="ob-unused">
              <summary ref={retired}>
                <Icon name="chevron-right" className="ob-chev" />
                <h2 className="adm-section-title">No longer in use</h2>
                <span className="admin-row__meta">{unused.length}</span>
              </summary>
              {rowsOf(unused)}
            </details>
          )}
        </div>
      )}
    </>
  );
}

function TaskRow({
  token,
  task,
  isBack,
  onMoved,
}: {
  token: string;
  task: Task;
  isBack: boolean;
  onMoved: (moved: Moved) => void;
}) {
  const { taskId, title, active, replacement } = task;
  const retire = useMutation(api.onboarding.retireTask);
  const unretire = useMutation(api.onboarding.unretireTask);
  const { busy, error, run } = useWork();
  const titleId = useId();
  const here = useRef(false);
  // A question goes with its row, or it would stay open over another screen.
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      recheckQuestions();
    };
  }, []);

  const change = active
    ? {
        text: `Stop using "${title}"?`,
        more: "It comes off nobody's list by itself. People who have it open keep it. It can't be given to anyone new.",
        yes: "Stop using it",
        no: "Keep it",
        send: retire,
        fallback: "It is still in use. Try again.",
      }
    : {
        ...(isW9(task)
          ? {
              text: `Start using "${title}"?`,
              more: "This gives it to nobody by itself. Once it is in use, it can't be taken out of use again.",
              yes: "Start using it",
            }
          : {
              text: `Use "${title}" again?`,
              more: whatBringingBackDoes(task),
              yes: "Bring it back",
            }),
        no: "Not now",
        send: unretire,
        fallback: "It is still not in use. Try again.",
      };
  const { send, fallback, ...question } = change;
  const askFirst = () =>
    ask({
      ...question,
      holds: () => here.current,
      onYes: async () => {
        if (await run(() => send({ token, taskId }), fallback)) {
          onMoved({ taskId, active: !active });
        }
      },
    });

  const name = (
    <span className="admin-row__main">
      <span className="admin-row__title" id={titleId}>
        {title}
      </span>{" "}
      <span className="admin-row__meta">
        <Dotted parts={[kindOf(task), whoFor(task)]} />
      </span>
      {isBack && active && (
        <span> {isW9(task) ? "It is in use." : "It is in use again."}</span>
      )}
    </span>
  );
  const rest = (
    <>
      {task.kind === "video" && task.seconds === null && (
        <p>
          We could not read how long this video is. People can watch it, but it
          can't be finished until that is fixed.
        </p>
      )}
      {active && task.kind === "video" && (
        <p>Change its name or its files in Resources.</p>
      )}
      {error && (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      )}
      {replacement ? (
        <p>
          {title} was replaced by {replacement.title}.
        </p>
      ) : active && isW9(task) ? (
        <p>The W-9 can't be taken out of use.</p>
      ) : (
        <div className="admin-actions admin-actions--flush">
          <Button
            variant="secondary"
            harmless
            ariaBusy={busy}
            ariaDescribedBy={titleId}
            onClick={() => {
              if (!busy) askFirst();
            }}
          >
            {question.yes}
          </Button>
        </div>
      )}
    </>
  );

  if (!active) {
    return (
      <div className="ob-task-open">
        {name}
        {rest}
      </div>
    );
  }
  return (
    <details>
      <summary className="admin-row">
        {name}
        <Icon name="chevron-right" className="admin-row__chev ob-chev" />
      </summary>
      <div className="ob-task-open">{rest}</div>
    </details>
  );
}
