"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, Icon, Input } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { ask, recheckQuestions } from "./ask";
import { cannotFocus, closeAndFocus } from "./focus";
import { lengthOf } from "./required-tasks";
import {
  type Back,
  Dotted,
  EmptyState,
  LoadingState,
  PageHeader,
} from "./shell";
import { SAVED_BEFORE, useBoxes } from "./use-boxes";
import { useClearedOnceSaved, useWork } from "./use-work";

type Task = FunctionReturnType<typeof api.onboarding.tasks>[number];
type Moved = Pick<Task, "taskId" | "active">;

/** What the server allows (convex/lib/onboardingCatalog.ts). */
export const MAX_TITLE = 120;

const FOR = {
  employee: "Employees only",
  contractor: "Contractors only",
  both: "Both",
};

/** What the server doesn't know is left out, never guessed. */
function kindOf({ kind, seconds, edition }: Task): string {
  if (kind === "video") {
    return seconds === null ? "Video" : `Video, ${lengthOf(seconds)}`;
  }
  return edition === null
    ? "Read and sign"
    : `Read and sign, edition ${edition}`;
}

/** A video says it only when the server does. */
function whoFor({ kind, audience }: Task): string | null {
  if (audience) return FOR[audience];
  return kind === "video" ? null : "We can't tell who this is for.";
}

function whatBringingBackDoes({ kind, edition }: Task): string {
  const words =
    "Usual lists may still hold it. New invites on them give it again. People who are here or already invited get nothing by this. Give it to them from their page.";
  if (kind === "video") return words;
  const last =
    edition === null ? "Its last edition" : `Its last edition, ${edition},`;
  return `${words} ${last} can be given to people again from now on.`;
}

/** Every video and document that can be given, for who may manage them. */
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
  const unused = tasks?.filter((t) => !t.active) ?? [];
  const groups = [
    { name: "Videos", group: used.filter((t) => t.kind === "video") },
    { name: "Documents", group: used.filter((t) => t.kind !== "video") },
  ].filter(({ group }) => group.length > 0);

  return (
    <>
      <PageHeader
        title="Tasks and documents"
        meta="Everything you can put on someone's list."
        back={back}
      />
      {tasks === undefined ? (
        <LoadingState rows={5} />
      ) : tasks.length === 0 ? (
        <EmptyState title="No tasks yet">
          Videos show here once someone is given one.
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
  const { busy, error, setError, run } = useWork();
  const [renaming, setRenaming] = useState(false);
  const titleId = useId();
  const buttonsId = useId();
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

  const name = (
    <span className="admin-row__main">
      <span className="admin-row__title" id={titleId}>
        {title}
      </span>{" "}
      <span className="admin-row__meta">
        <Dotted parts={[kindOf(task), whoFor(task)]} />
      </span>
      {isBack && active && <span> It is in use again.</span>}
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
      {error && (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      )}
      {replacement ? (
        <p>
          {title} was replaced by {replacement.title}.
        </p>
      ) : renaming ? (
        <RenameForm
          token={token}
          task={task}
          onClose={(takesFocus) => {
            const close = () => setRenaming(false);
            if (takesFocus) closeAndFocus(close, buttonsId);
            else close();
          }}
        />
      ) : (
        <div className="admin-actions admin-actions--flush" id={buttonsId}>
          {active && task.kind === "video" && (
            <Button
              variant="secondary"
              harmless
              ariaDisabled={busy}
              ariaDescribedBy={titleId}
              onClick={() => {
                if (busy) return;
                setError("");
                setRenaming(true);
              }}
            >
              Rename
            </Button>
          )}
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

function RenameForm({
  token,
  task: { taskId, title },
  onClose,
}: {
  token: string;
  task: Task;
  onClose: (takesFocus: boolean) => void;
}) {
  const rename = useMutation(api.onboarding.renameTask);
  const { form, set, save: saveBoxes, saved, leaveForm } = useBoxes({ title });
  const { busy, error, setError, run } = useWork();
  useClearedOnceSaved(saved, setError);
  const [said, setSaid] = useState("");
  const over = form.title.trim().length - MAX_TITLE;
  const at = useRef<HTMLFormElement>(null);
  const boxId = useId();
  const toBox = useCallback(
    () => document.getElementById(boxId)?.focus(),
    [boxId],
  );
  useEffect(toBox, [toBox]);

  const save = async () => {
    if (busy) return;
    // Sent anyway, it could put back a title that somebody else has changed.
    if (saved) return onClose(true);
    setSaid("");
    let all = false;
    const done = await run(async () => {
      all = await saveBoxes(({ title: typed = title }) =>
        rename({ token, taskId, title: typed }),
      );
    }, "The title was not saved. Try again.");
    // By now they can be typing in another row.
    const focus = document.activeElement;
    const isHere = cannotFocus(focus) || at.current?.contains(focus) === true;
    if (all) return onClose(isHere);
    if (done) return setSaid(SAVED_BEFORE);
    // The reason is in the row, which can be closed by now.
    const row = at.current?.closest("details");
    if (row) row.open = true;
    if (isHere) toBox();
  };

  return (
    <form
      className="ob-rename"
      ref={at}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Input
        id={boxId}
        label="Title"
        required
        value={form.title}
        error={error}
        onChange={(value) => {
          set("title", value);
          setSaid("");
        }}
        under={
          <>
            {over > 0 && (
              <p className="admin-note" aria-hidden="true">
                {over === 1 ? "1 character" : `${over} characters`} too many.
                The most is {MAX_TITLE}.
              </p>
            )}
            {/* Without the number, or it would be read out at every letter. */}
            <span className="admin-sr-only" role="status">
              {over > 0 && `Too long. The most is ${MAX_TITLE} characters.`}
            </span>
          </>
        }
      />
      <div className="admin-actions admin-actions--flush">
        <Button type="submit" ariaBusy={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
        <Button
          variant="secondary"
          harmless
          ariaDisabled={busy}
          onClick={() => {
            // While it saves there is nothing left to cancel.
            if (!busy) leaveForm(() => onClose(true));
          }}
        >
          Cancel
        </Button>
      </div>
      <p className={said ? "admin-note" : "admin-sr-only"} role="status">
        {said}
      </p>
    </form>
  );
}
