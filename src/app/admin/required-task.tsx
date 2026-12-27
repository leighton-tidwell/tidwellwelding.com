"use client";

import { useQuery } from "convex/react";
import type { ComponentType } from "react";
import { api } from "../../../convex/_generated/api";
import { endWords, Finished, useFinished } from "./locked-finished";
import {
  currentRound,
  isOpen,
  lineOf,
  State,
  type Task,
} from "./required-tasks";
import { type Back, LoadingState, PageHeader } from "./shell";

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
  opened,
}: {
  token: string;
  id: Task["assignmentId"];
  back: Back;
  closesTasks: boolean;
  /** The console has just opened: where to go once nothing is left to do. */
  opened: { next: Back | undefined } | null;
}) {
  const mine = useQuery(api.onboarding.mine, { token });
  const finished = useFinished(opened !== null, mine?.tasks.some(isOpen));
  if (mine === undefined) return <LoadingState rows={5} />;
  const { tasks } = mine;
  const task = tasks.find((one) => one.assignmentId === id);
  const Page = task && !task.misfit && TASK_PAGES[task.kind];
  if (finished && opened && !Page) {
    return (
      <Finished {...mine} round={currentRound(tasks)} next={opened.next} />
    );
  }
  if (!task) {
    return <PageHeader title="This task isn't on your list." back={back} />;
  }

  return (
    <>
      <PageHeader title={task.title} back={back} />
      {Page ? (
        <>
          <p className="admin-sr-only" role="status">
            {finished ? endWords(tasks) : null}
          </p>
          <Page token={token} task={task} />
        </>
      ) : (
        <>
          <p>{lineOf(task, closesTasks)}</p>
          <State task={task} />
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
