"use client";

import type { FunctionReturnType } from "convex/server";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Checkbox, Icon, Input } from "@/components/ds";
import type { api } from "../../../convex/_generated/api";
import { ROLE_LABELS } from "../../../convex/lib/permissions";
import { matcher, textOf } from "./list-filters";
import { countOf, LoadingState } from "./shell";
import { kindOf } from "./task-list";
import { WORK_TYPE_LABELS } from "./work-type";

export type List = FunctionReturnType<typeof api.onboarding.usualLists>[number];
export type Task = FunctionReturnType<typeof api.onboarding.tasks>[number];

export const idOf = ({ role, workType }: Pick<List, "role" | "workType">) =>
  `${role}.${workType}`;

/** "HR, on payroll". Only the work type is in lower case. */
export const nameOf = ({ role, workType }: List) =>
  `${ROLE_LABELS[role]}, ${WORK_TYPE_LABELS[workType].toLowerCase()}`;

/** As the server decides it in onboardingUsualLists.ts, said before they try. */
function whyNot(task: Task, { role, workType, entries }: List): string | null {
  if (entries.some(({ taskId }) => taskId === task.taskId)) {
    return "Already on it";
  }
  if (task.kind === "video") return null;
  if (role === "owner" || role === "developer") {
    return "Only videos on this list";
  }
  if (task.audience === null) return "We can't tell who this is for.";
  if (task.audience === "both" || task.audience === workType) return null;
  return task.audience === "contractor"
    ? "For contractors only"
    : "For employees only";
}

/** From this many tasks on there is a box to find one. */
const MANY = 11;

/** Picks one task and the lists it goes on. It is saved at once. */
export function AddTask({
  lists,
  open,
  isOff,
  tasks,
  runsSigning,
  busy,
  error,
  onPick,
  onAdd,
  onAdded,
  onClose,
}: {
  lists: List[];
  /** The list on the page, which is ticked already. */
  open: List;
  /** Whether it was taken off that one, and that isn't saved yet. */
  isOff: (task: Task) => boolean;
  tasks: Task[] | undefined;
  runsSigning: boolean;
  busy: boolean;
  error: string;
  /** Runs at another pick, which `error` isn't about. */
  onPick: () => void;
  /** Resolves true once it is saved. */
  onAdd: (task: Task, lists: List[]) => Promise<boolean>;
  onAdded: (count: number) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [typed, setTyped] = useState("");
  const [taskId, setTaskId] = useState<string>();
  const [ticked, setTicked] = useState([idOf(open)]);
  /** The lists that couldn't take the task when it was picked. One that can
   * meanwhile stays without a tick until they set it. */
  const [barred, setBarred] = useState<string[]>([]);
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal();
  }, []);
  const close = () => dialog.current?.close();

  const ownerOnly = ({ kind }: Task) => kind === "sign" && !runsSigning;
  const inUse = (tasks ?? [])
    .filter(({ active }) => active)
    .toSorted((a, b) => Number(ownerOnly(a)) - Number(ownerOnly(b)));
  const found = matcher(typed);
  const shown = inUse.filter(
    (one) => one.taskId === taskId || found(textOf([one.title])),
  );
  const task = inUse.find((one) => one.taskId === taskId);
  const whyFor = (one: Task, list: List) =>
    idOf(list) === idOf(open) && isOff(one)
      ? "Taken off, but not saved yet"
      : whyNot(one, list);
  const choices = lists.map((list) => {
    const why = task && whyFor(task, list);
    const at = idOf(list);
    return {
      ...{ list, why },
      on: !why && ticked.includes(at) && !barred.includes(at),
    };
  });
  const chosen = choices.filter(({ on }) => on).map(({ list }) => list);
  const missing = !task
    ? "Pick a task."
    : chosen.length === 0 && "Pick a list for it.";
  const problem = (pressed && missing) || error;

  const add = async () => {
    if (busy) return;
    setPressed(true);
    if (!task || missing || !(await onAdd(task, chosen))) return;
    close();
    onAdded(chosen.length);
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a press beside the sheet closes it. Escape does the same for a keyboard.
    <dialog
      ref={dialog}
      className="adm-sheet dl-add"
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      onClick={({ target }) => {
        if (target === dialog.current) close();
      }}
    >
      <div className="adm-sheet__head">
        <h2 id={`${id}-title`}>Add a task</h2>
        <button
          type="button"
          className="adm-filters__x"
          aria-label="Close"
          data-harmless
          onClick={close}
        >
          <Icon name="x" size={20} />
        </button>
      </div>
      <div className="adm-sheet__body">
        <section>
          <h3 id={`${id}-task`}>Task</h3>
          {inUse.length >= MANY && (
            <div className="adm-options__find">
              <Input
                label="Find a task"
                autoComplete="off"
                value={typed}
                onChange={setTyped}
              />
            </div>
          )}
          {tasks === undefined && <LoadingState />}
          <div role="radiogroup" aria-labelledby={`${id}-task`}>
            {shown.map((one) => (
              <label className="adm-option adm-radio" key={one.taskId}>
                <input
                  type="radio"
                  name={`${id}-task`}
                  checked={one === task}
                  disabled={ownerOnly(one)}
                  onChange={() => {
                    onPick();
                    setTaskId(one.taskId);
                    setBarred(
                      lists.filter((list) => whyFor(one, list)).map(idOf),
                    );
                  }}
                />
                <span className="adm-option__label">
                  {one.title}{" "}
                  <span>
                    {ownerOnly(one)
                      ? "Only the owner can put this on a list, because people sign it."
                      : kindOf(one)}
                  </span>
                </span>
              </label>
            ))}
          </div>
          <p className="adm-options__none" role="status">
            {tasks &&
              shown.length === 0 &&
              (inUse.length === 0 ? "No tasks yet." : "No tasks by that name.")}
          </p>
        </section>
        <section aria-labelledby={`${id}-lists`}>
          <h3 id={`${id}-lists`}>Add it to these lists</h3>
          {choices.map(({ list, why, on }) => (
            <Checkbox
              key={idOf(list)}
              className="adm-option"
              label={
                <span className="adm-option__label">
                  {nameOf(list)} {why && <span>{why}</span>}
                </span>
              }
              checked={on}
              disabled={Boolean(why)}
              onChange={(now) => {
                onPick();
                const others = (one: string) => one !== idOf(list);
                setBarred(barred.filter(others));
                setTicked([
                  ...ticked.filter(others),
                  ...(now ? [idOf(list)] : []),
                ]);
              }}
            />
          ))}
        </section>
      </div>
      {problem && (
        <p className="admin-gate__error" role="alert">
          {problem}
        </p>
      )}
      <div className="adm-sheet__foot">
        <Button onClick={add} ariaBusy={busy}>
          Add to{" "}
          {chosen.length === 0 ? "lists" : countOf(chosen.length, "list")}
        </Button>
      </div>
    </dialog>
  );
}
