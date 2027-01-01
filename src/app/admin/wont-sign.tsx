"use client";

import { useMutation } from "convex/react";
import { useId, useState } from "react";
import { Button, Input } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { dayAndTime } from "./figures";
import type { Task } from "./required-tasks";
import { TaskNote, TaskNoteInPlace } from "./task-note";
import type { useWork } from "./use-work";

/** "I don't want to sign", at the end of every step. It tells the office and
 * changes nothing about the task, so the person can still sign. */
export function WontSign({
  token,
  task,
  draft,
  onDraft,
  work,
  wait,
}: {
  token: string;
  task: Task;
  /** What they typed, or null while the form is closed. Held by the page with
   * `work`, so going to another step loses neither. */
  draft: string | null;
  onDraft: (draft: string | null) => void;
  work: ReturnType<typeof useWork>;
  /** Their signature is on its way. */
  wait: boolean;
}) {
  const send = useMutation(api.onboardingMessages.send);
  const form = useId();
  const said = task.sent.find(({ kind }) => kind === "wontSign");
  const [saidBefore] = useState(said !== undefined);

  if (said) {
    const note = {
      title: "The office knows you don't want to sign.",
      children: (
        <p>
          You told us {dayAndTime(said.at)}, Central time. This task stays open
          until you sign it or the office decides.
        </p>
      ),
    };
    if (saidBefore || draft === null) return <TaskNote {...note} />;
    // In place of the form they sent it with, it takes the focus, unless they
    // have gone on, such as to their password.
    return <TaskNoteInPlace onlyIfLost {...note} />;
  }

  const submit = () => {
    if (wait || draft === null) return;
    // Once it is saved, the task itself says so.
    void work.run(
      () =>
        send({
          token,
          assignmentId: task.assignmentId,
          kind: "wontSign",
          text: draft.trim() || undefined,
        }),
      "We didn't get an answer. Check the connection, then try again.",
    );
  };
  return (
    <div className="ob-form">
      <div className="ob-buttons">
        <Button
          variant="secondary"
          ariaExpanded={draft !== null}
          ariaControls={draft === null ? undefined : form}
          ariaDisabled={work.busy}
          onClick={() => {
            if (work.busy) return;
            work.setError("");
            onDraft(draft === null ? "" : null);
          }}
        >
          I don't want to sign
        </Button>
      </div>
      {draft !== null && (
        <form
          id={form}
          className="admin-card ob-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <p>
            You can tell the office here. It signs nothing, and this task stays
            open. You can still sign later.
          </p>
          <Input
            label="Anything you want to add (optional)"
            hint="500 characters at most. Leave out medical details and Social Security, tax or card numbers."
            keepHint
            multiline
            rows={3}
            value={draft}
            onChange={(typed) => {
              // What is on its way can't be changed.
              if (!work.busy) onDraft(typed);
            }}
          />
          {work.error && <TaskNote tone="problem" title={work.error} />}
          <div className="ob-buttons">
            <Button type="submit" ariaBusy={work.busy} ariaDisabled={wait}>
              Tell the office
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
