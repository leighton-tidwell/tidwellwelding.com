"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { ask, recheckQuestions } from "./ask";
import { idOf, nameOf } from "./default-lists";
import { cannotFocus } from "./focus";
import { ScreenLink, type View } from "./links";
import { PapersDoor } from "./papers";
import { lengthOf } from "./required-tasks";
import {
  type Back,
  countOf,
  Dotted,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  ScreenBoundary,
} from "./shell";
import { useWork } from "./use-work";

type Task = FunctionReturnType<typeof api.onboarding.tasks>[number];
type Moved = Pick<Task, "taskId" | "active">;
/** Only the lists the viewer may change. */
type Lists = FunctionReturnType<typeof api.onboarding.usualLists>;

/** Whether the server has read all files of a video, so it can be given. */
export const isReady = ({ video }: Pick<Task, "video">) =>
  video?.state === "ready";

/** Why a video in use can't be given yet. */
function whyNotReady({ video }: Task): string {
  if (video?.state === "checking") {
    return "We are checking the file. This can take a few minutes, sometimes longer.";
  }
  if (video?.state !== "failed") return "The file hasn't been checked yet.";
  // With a length it was the captions or the cover that failed.
  return video.lengthMs === null
    ? "We couldn't read how long it is. Upload it again in Resources."
    : "We couldn't read all of its files. Upload them again in Resources.";
}

/** The length the server read. Until it has one, what a browser said, unless
 * the page says that we couldn't read it. */
function secondsOf({ video, seconds }: Task): number | null {
  if (typeof video?.lengthMs === "number") return video.lengthMs / 1000;
  return video?.state === "failed" ? null : seconds;
}

export const FOR = {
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
export function kindOf({
  kind,
  seconds,
  edition,
}: Pick<Task, "kind" | "seconds" | "edition">): string {
  if (kind === "video") {
    return seconds === null ? "Video" : `Video, ${lengthOf(seconds)}`;
  }
  return edition === null ? TO_DO[kind] : `${TO_DO[kind]}, edition ${edition}`;
}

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

type Props = {
  token: string;
  back: Back;
  onOpen: (to: View) => void;
  /** Whether Resources opens for them. */
  seesResources: boolean;
};

/** The videos people can be given, for who may manage onboarding. Documents are
 * here too, because only here can one be stopped or brought back. */
export function TaskList(props: Props) {
  const header = (
    <PageHeader
      title="Videos"
      meta="The videos in Resources that you can give to people."
      back={props.back}
    />
  );
  return (
    <ScreenBoundary
      fallback={(retry) => (
        <>
          {header}
          <ErrorState title="The videos didn't load" onRetry={retry}>
            Check the connection, then try again.
          </ErrorState>
        </>
      )}
    >
      {header}
      <Groups {...props} />
    </ScreenBoundary>
  );
}

function Groups({ token, onOpen, seesResources }: Props) {
  const tasks = useQuery(api.onboarding.tasks, { token });
  const lists = useQuery(api.onboarding.usualLists, { token });
  const [moved, setMoved] = useState<Moved>();
  const retired = useRef<HTMLElement>(null);
  // The button that was pressed went with the row's old place. The list has
  // the change before the answer to it comes.
  useEffect(() => {
    if (!moved || !cannotFocus(document.activeElement)) return;
    const row = document.getElementById(moved.taskId);
    (moved.active ? row?.querySelector("summary") : retired.current)?.focus();
  }, [moved]);

  if (!tasks || !lists) return <LoadingState rows={5} />;

  const rowsOf = (group: Task[]) => (
    <ul role="list" className="admin-list ob-tasks">
      {group.map((task) => (
        <li key={task.taskId} id={task.taskId}>
          <TaskRow
            token={token}
            task={task}
            lists={lists}
            onOpen={onOpen}
            seesResources={seesResources}
            isBack={moved?.active === true && moved.taskId === task.taskId}
            onMoved={setMoved}
          />
        </li>
      ))}
    </ul>
  );
  const used = tasks.filter((t) => t.active);
  const unused = tasks.filter((t) => !t.active);
  const videos = used.filter((t) => t.kind === "video");
  const documents = used.filter((t) => t.kind !== "video");
  const groups = [
    { name: "Ready to give", group: videos.filter(isReady) },
    { name: "Not ready yet", group: videos.filter((t) => !isReady(t)) },
  ].filter(({ group }) => group.length > 0);

  return (
    <div className="adm-stack ob-task-groups">
      {tasks.every((t) => t.kind !== "video") && (
        <EmptyState title="No videos yet">
          A video shows here once it is saved in Resources.
        </EmptyState>
      )}
      {groups.map(({ name, group }) => (
        <section key={name} className="adm-stack">
          <h2 className="adm-section-title">{name}</h2>
          {rowsOf(group)}
        </section>
      ))}
      <section className="adm-stack">
        <h2 className="adm-section-title">Documents</h2>
        <PapersDoor onOpen={() => onOpen({ name: "papers" })} />
        {documents.length > 0 && rowsOf(documents)}
      </section>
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
  );
}

function TaskRow({
  token,
  task,
  lists,
  onOpen,
  seesResources,
  isBack,
  onMoved,
}: Omit<Props, "back"> & {
  task: Task;
  lists: Lists;
  isBack: boolean;
  onMoved: (moved: Moved) => void;
}) {
  const { taskId, title, active, replacement } = task;
  const retire = useMutation(api.onboarding.retireTask);
  const unretire = useMutation(api.onboarding.unretireTask);
  const { busy, error, run } = useWork();
  const titleId = useId();
  const listsId = useId();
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
        text: `Use "${title}" again?`,
        more: whatBringingBackDoes(task),
        yes: "Bring it back",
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

  const inUseVideo = active && task.kind === "video";
  const on = lists.filter(({ entries }) =>
    entries.some((entry) => entry.taskId === taskId),
  );
  // Somebody who may see no list at all isn't told that it is on none.
  const onLists =
    inUseVideo &&
    lists.length > 0 &&
    `On ${on.length === 0 ? "no list" : countOf(on.length, "list")}`;
  const resources: View = { name: "resources" };

  const name = (
    <span className="admin-row__main">
      <span className="admin-row__title" id={titleId}>
        {title}
      </span>{" "}
      <span className="admin-row__meta">
        <Dotted
          parts={[
            kindOf({ ...task, seconds: secondsOf(task) }),
            whoFor(task),
            onLists,
          ]}
        />
      </span>
      {inUseVideo && !isReady(task) && (
        <>
          {" "}
          <span className="admin-row__meta ob-state">
            <Icon name="circle-dashed" size={16} /> {whyNotReady(task)}
          </span>
        </>
      )}
      {isBack && active && <span> It is in use again.</span>}
    </span>
  );
  const rest = (
    <>
      {onLists && on.length > 0 && (
        <div>
          <strong id={listsId}>On these lists</strong>
          <ul role="list" className="vi-lists" aria-labelledby={listsId}>
            {on.map((list) => {
              const to: View = { name: "onboarding-lists", id: idOf(list) };
              return (
                <li key={idOf(list)}>
                  <ScreenLink
                    to={to}
                    className="vi-lists__link"
                    onOpen={() => onOpen(to)}
                  >
                    {nameOf(list)}
                  </ScreenLink>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {onLists && on.length === 0 && (
        <p>
          It isn't on a default list.{" "}
          <ScreenLink
            to={{ name: "onboarding-lists" }}
            onOpen={() => onOpen({ name: "onboarding-lists" })}
          >
            Default lists
          </ScreenLink>
        </p>
      )}
      {inUseVideo && (
        <p>
          Change its name or its file in{" "}
          <ScreenLink
            to={resources}
            onOpen={seesResources ? () => onOpen(resources) : undefined}
          >
            Resources
          </ScreenLink>
          .
        </p>
      )}
      {error && (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      )}
      {task.video?.deleted ? (
        <p>It was deleted in Resources, so it can't be brought back.</p>
      ) : replacement ? (
        <p>
          {title} was replaced by {replacement.title}.
        </p>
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

  // Always there, for contractors: nothing to change, so nothing to open.
  if (task.kind === "taxform") return <div className="admin-row">{name}</div>;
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
