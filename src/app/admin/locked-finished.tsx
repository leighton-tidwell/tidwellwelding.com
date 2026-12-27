"use client";

import { useState } from "react";
import { Icon } from "@/components/ds";
import { ScreenLink } from "./links";
import type { Task } from "./required-tasks";
import { type Back, PageHeader } from "./shell";

/** Whether the task that ended last was done by the person, not closed. */
const didLast = (tasks: Task[]) =>
  tasks.reduce<Task | null>(
    (last, task) =>
      (task.closedAt ?? 0) >= (last?.closedAt ?? 0) ? task : last,
    null,
  )?.state === "done";

/** For a task's page that shows its own end when the console opens. */
export const endWords = (tasks: Task[]) =>
  didLast(tasks)
    ? "All tasks are done. The rest of the admin is open."
    : "Your last task is closed. The rest of the admin is open.";

/** Whether the console opened because the last task ended. Tasks that were still
 * open then can end later without a word about the console. */
export function useFinished(opened: boolean, anyOpen: boolean | undefined) {
  const [finished, setFinished] = useState<boolean | null>(null);
  const now =
    !opened || anyOpen === undefined ? null : finished !== false && !anyOpen;
  if (now !== finished) setFinished(now);
  return now === true;
}

/** Shown once, in place of the tasks, when the last one ends and the console
 * opens. `round` holds the tasks they had to finish. */
export function Finished({
  tasks,
  round,
  clockedIn,
  next,
}: {
  tasks: Task[];
  round: Task[];
  clockedIn: boolean;
  /** Where to go from here. Undefined when no section is open to them. */
  next: Back | undefined;
}) {
  const allDone = round.every((task) => task.state === "done");
  return (
    <div className="ob-finished">
      {allDone && round.length > 1 && (
        <div className="ob-progress">
          <p>All {round.length} done</p>
          <div className="ob-steps" aria-hidden="true">
            {round.map(({ assignmentId }) => (
              <span key={assignmentId} className="ob-steps__done" />
            ))}
          </div>
        </div>
      )}
      <div className="admin-card ob-finished__card">
        <span className="ob-finished__mark">
          <Icon name="check" size={32} strokeWidth={1.75} />
        </span>
        <PageHeader
          title="You're all set"
          meta={
            <>
              {didLast(tasks)
                ? "That was the last one. The rest of the admin is open to you now."
                : "Your last task is closed. The rest of the admin is open."}
              {clockedIn && " You're still clocked in."}
            </>
          }
        />
        {next && (
          <ScreenLink
            className="tsws-btn tsws-btn--primary tsws-btn--md"
            to={next.to}
            onOpen={next.onOpen}
          >
            <Icon name="arrow-right" size={18} strokeWidth={1.75} />
            <span className="tsws-btn__label">{next.label}</span>
          </ScreenLink>
        )}
      </div>
    </div>
  );
}
