"use client";

import { useQuery } from "convex/react";
import type { ComponentType } from "react";
import { api } from "../../../convex/_generated/api";
import type { View } from "./links";
import { lineOf, State, type Task } from "./required-tasks";
import { type Back, LoadingState, PageHeader } from "./shell";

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

/** What a kind of task opens, under its title. It stays on screen when its task
 * gets done, so it shows its own end. */
export const TASK_PAGES: Partial<
  Record<Task["kind"], ComponentType<{ token: string; task: Task }>>
> = {};

/** One of the caller's own tasks, at its own address. */
export function RequiredTask({
  token,
  id,
  back,
  closesTasks,
}: {
  token: string;
  id: Task["assignmentId"];
  back: Back;
  closesTasks: boolean;
}) {
  const tasks = useQuery(api.onboarding.mine, { token })?.tasks;
  if (tasks === undefined) return <LoadingState rows={5} />;
  const task = tasks.find((one) => one.assignmentId === id);
  if (!task) {
    return <PageHeader title="This task isn't on your list." back={back} />;
  }

  const Page = TASK_PAGES[task.kind];
  return (
    <>
      <PageHeader title={task.title} back={back} />
      {Page && !task.misfit ? (
        <Page token={token} task={task} />
      ) : (
        <>
          <p>{lineOf(task, closesTasks)}</p>
          <State task={task} />
          {!Page && (
            <p>
              This task can't be opened here yet. Need help? Ask the office.
            </p>
          )}
        </>
      )}
    </>
  );
}
