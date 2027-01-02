"use client";

import { useMutation, useQuery } from "convex/react";
import { type ComponentType, useEffect, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { BackLink } from "./back-link";
import { inDueOrder } from "./due-words";
import { cannotFocus, focusScreenHeading } from "./focus";
import type { View } from "./links";
import { ReadAndSign } from "./read-and-sign";
import { lineOf, State, type Task } from "./required-tasks";
import { RequiredVideoTask } from "./required-video-task";
import { type Back, LoadingState, PageHeader } from "./shell";
import { TaskNoteInPlace } from "./task-note";

export type TaskPageProps = {
  token: string;
  task: Task;
  /** To the list. */
  back: Back;
  /** The first other task they can do here now. */
  next: View | null;
  /** Goes to another screen. */
  onOpen: (view: View) => void;
};

function VideoPage({ token, task }: TaskPageProps) {
  const start = useMutation(api.onboarding.start);
  return <RequiredVideoTask token={token} task={task} start={start} />;
}

/** What a kind of task opens, under its title. It stays on screen when its task
 * gets done, so it shows its own end. */
export const TASK_PAGES: Partial<
  Record<Task["kind"], ComponentType<TaskPageProps>>
> = {
  sign: ReadAndSign,
  video: VideoPage,
};

const isPaper = ({ kind }: Task) => kind === "sign" || kind === "acknowledge";

/** One of the caller's own tasks, at its own address. */
export function RequiredTask({
  token,
  id,
  back,
  closesTasks,
  onOpen,
}: {
  token: string;
  id: Task["assignmentId"];
  back: Back;
  closesTasks: boolean;
  onOpen: (view: View) => void;
}) {
  const tasks = useQuery(api.onboarding.mine, { token })?.tasks;
  const task = tasks?.find((one) => one.assignmentId === id);
  const Page = task && !task.misfit ? TASK_PAGES[task.kind] : undefined;
  /** Whether the person had the page of this open task on screen. */
  const [wasOpen, setWasOpen] = useState(false);
  if (Page && !wasOpen && task?.state === "open") setWasOpen(true);
  const tookPaper = wasOpen && !!task?.misfit && isPaper(task);
  // Its message had the focus, and goes when the page is back.
  useEffect(() => {
    if (!tookPaper) return;
    return () => {
      if (cannotFocus(document.activeElement)) focusScreenHeading();
    };
  }, [tookPaper]);

  if (tasks === undefined) return <LoadingState rows={5} />;
  if (!task) {
    return <PageHeader title="This task isn't on your list." back={back} />;
  }
  const next = inDueOrder(tasks).find(
    (one) =>
      one !== task &&
      one.state === "open" &&
      !one.misfit &&
      TASK_PAGES[one.kind],
  );
  return (
    <>
      <PageHeader title={task.title} back={back} />
      {Page ? (
        <Page
          key={task.assignmentId}
          token={token}
          task={task}
          back={back}
          next={next ? { name: "task", id: next.assignmentId } : null}
          onOpen={onOpen}
        />
      ) : (
        <>
          {tookPaper && (
            <TaskNoteInPlace title="You can't sign this here now.">
              <p>
                You didn't sign it here, and nothing you filled in for signing
                was saved.
              </p>
            </TaskNoteInPlace>
          )}
          <p>{lineOf(task, closesTasks)}</p>
          <State task={task} />
          {isPaper(task) && (
            <div className="ob-buttons">
              <BackLink back={back} />
            </div>
          )}
          {!TASK_PAGES[task.kind] && (
            <p>
              This task can't be opened here yet. Need help? Ask the office.
            </p>
          )}
        </>
      )}
    </>
  );
}
