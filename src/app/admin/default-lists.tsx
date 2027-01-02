"use client";

import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { Button, Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { ROLE_LABELS } from "../../../convex/lib/permissions";
import { AddTask, idOf, type List, nameOf, type Task } from "./add-task";
import { useFailureInView } from "./focus";
import { ScreenLink, type View } from "./links";
import { Note } from "./note";
import {
  type Back,
  countOf,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  ScreenBoundary,
} from "./shell";
import { kindOf } from "./task-list";
import { useUnsavedChanges } from "./unsaved-changes";
import { buttonState, useWork } from "./use-work";

type Entry = List["entries"][number];

const GROUPS = [
  { workType: "employee", title: "On payroll" },
  { workType: "contractor", title: "Contractors" },
] as const;

/** Room for the lists and the open one side by side, as in admin.css. */
const WIDE = "(min-width: 1100px)";
const onWidth = (changed: () => void) => {
  const wide = window.matchMedia(WIDE);
  wide.addEventListener("change", changed);
  return () => wide.removeEventListener("change", changed);
};
const isWide = () => window.matchMedia(WIDE).matches;

type Props = {
  token: string;
  /** The list that is open, such as "hr.employee". */
  openId?: string;
  back: Back;
  /** Whether they may put a document that people sign on a list. */
  runsSigning: boolean;
  /** Counts the screens they went to. */
  visit: number;
  onOpen: (to: View) => void;
  /** Corrects the address: it asks for a list that isn't there for them, or it
   * names none while they work on one. */
  onSettle: (to: View) => void;
};

/** The tasks that belong to each role and work type. The server gives only the
 * lists of roles this person may hand out. */
export function DefaultLists(props: Props) {
  const wide = useSyncExternalStore(onWidth, isWide, () => true);
  const { back } = props;
  return (
    <ScreenBoundary
      fallback={(retry) => (
        <>
          <AllHeader back={back} />
          <NotLoaded what="The lists" onRetry={retry} />
        </>
      )}
    >
      <Lists {...props} wide={wide} />
    </ScreenBoundary>
  );
}

function NotLoaded({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <ErrorState title={`${what} didn't load`} onRetry={onRetry}>
      Check the connection, then try again.
    </ErrorState>
  );
}

function AllHeader({ back }: { back: Back }) {
  return (
    <PageHeader
      title="Default lists"
      meta="What people get by themselves with an invite, or when their role or work type changes."
      back={back}
    />
  );
}

const ALL: View = { name: "onboarding-lists" };
const pageOf = (list: List): View => ({
  name: "onboarding-lists",
  id: idOf(list),
});

function Lists({
  token,
  openId,
  back,
  runsSigning,
  visit,
  onOpen,
  onSettle,
  wide,
}: Props & { wide: boolean }) {
  const lists = useQuery(api.onboarding.usualLists, { token });
  const asked = lists?.find((list) => idOf(list) === openId);
  const gone = lists !== undefined && openId !== undefined && !asked;
  useEffect(() => {
    if (gone) onSettle(ALL);
  }, [gone, onSettle]);

  // A phone shows one thing at a time. The open list keeps its place among the
  // elements, so a turned screen doesn't lose what was changed on it.
  const open = asked ?? (wide ? lists?.[0] : undefined);
  const alone = open !== undefined && !wide;
  return (
    <>
      {!alone && <AllHeader back={back} />}
      {lists === undefined ? (
        <LoadingState rows={6} />
      ) : lists.length === 0 ? (
        <EmptyState title="You can't change any of these lists.">
          Ask the owner.
        </EmptyState>
      ) : (
        <div className="dl-split">
          {!alone && (
            <div className="adm-stack">
              {GROUPS.map(({ workType, title }) => (
                <section key={workType} className="adm-stack">
                  <h2 className="adm-section-title">{title}</h2>
                  <ul role="list" className="admin-list ob-tasks">
                    {lists
                      .filter((list) => list.workType === workType)
                      .map((list) => (
                        <li key={idOf(list)}>
                          <ListRow
                            list={list}
                            open={list === open}
                            onOpen={onOpen}
                          />
                        </li>
                      ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
          {open && (
            // The key gives each list its own changes, and a fresh try. Going
            // Back can lead to the same list, without the changes they left.
            <section key={`${visit}.${idOf(open)}`} className="adm-stack">
              <OpenList
                token={token}
                lists={lists}
                list={open}
                runsSigning={runsSigning}
                onStart={() => {
                  if (!asked) onSettle(pageOf(open));
                }}
                head={(count) =>
                  alone ? (
                    <PageHeader
                      title={nameOf(open)}
                      meta={countLine(count)}
                      back={{
                        label: "Default lists",
                        to: ALL,
                        onOpen: () => onOpen(ALL),
                      }}
                    />
                  ) : (
                    <div className="dl-head">
                      <h2 className="adm-section-title">{nameOf(open)}</h2>
                      {count > 0 && <p>{countLine(count)}</p>}
                    </div>
                  )
                }
              />
            </section>
          )}
        </div>
      )}
    </>
  );
}

const countLine = (count: number) =>
  count > 1
    ? `${countOf(count, "task")}, in this order`
    : count === 1 && "1 task";

function ListRow({
  list,
  open,
  onOpen,
}: {
  list: List;
  open: boolean;
  onOpen: (to: View) => void;
}) {
  const to = pageOf(list);
  const { length } = list.entries;
  return (
    <ScreenLink
      to={to}
      className="admin-row"
      aria-current={open || undefined}
      onOpen={() => onOpen(to)}
    >
      <span className="admin-row__main">
        <span className="admin-row__title">{ROLE_LABELS[list.role]}</span>{" "}
        <span className="admin-row__meta">
          {length === 0 ? "No tasks yet" : countOf(length, "task")}
        </span>
      </span>
      <Icon name="chevron-right" className="admin-row__chev" />
    </ScreenLink>
  );
}

type Open = {
  token: string;
  lists: List[];
  list: List;
  runsSigning: boolean;
  /** Runs when they change this list or open the sheet to add a task. */
  onStart: () => void;
  /** The name of the list, over so many tasks. */
  head: (count: number) => ReactNode;
};

function OpenList(props: Open) {
  // Out here, so that a read that fails doesn't take the changes with it.
  const [edit, setEdit] = useState<Edit | null>(null);
  const unsaved = useUnsavedChanges({ same: edit === null });
  return (
    <ScreenBoundary
      fallback={(retry) => (
        <>
          {props.head(props.list.entries.length)}
          <NotLoaded what="This list" onRetry={retry} />
        </>
      )}
    >
      <EditList {...props} {...unsaved} edit={edit} setEdit={setEdit} />
    </ScreenBoundary>
  );
}

const idsOf = (entries: Entry[]) => entries.map(({ taskId }) => taskId);
const isSame = (one: string[], other: string[]) =>
  one.length === other.length && one.every((id, at) => id === other[at]);

/** What isn't saved yet. */
type Edit = {
  /** The list as it was when they began: what the server compares with. */
  were: Entry["taskId"][];
  entries: Entry[];
  /** Taken off, the last one at the end, each with the place it had. */
  off: { entry: Entry; at: number }[];
};

/** How the server ends its answer when somebody else saved this list first. */
const CLASH = "Look at theirs before you save.";

function EditList({
  token,
  lists,
  list,
  runsSigning,
  onStart,
  head,
  edit,
  setEdit,
  markEdited,
  sendEdits,
}: Open &
  Pick<ReturnType<typeof useUnsavedChanges>, "markEdited" | "sendEdits"> & {
    edit: Edit | null;
    setEdit: Dispatch<SetStateAction<Edit | null>>;
  }) {
  const id = useId();
  // For how long a video is, and the edition of a document.
  const tasks = useQuery(api.onboarding.tasks, { token });
  // A withdrawn document still counts as in use on the lists, and can't be given.
  const signs = tasks?.some(({ kind }) => kind === "sign");
  const papers = useQuery(api.paperState.list, signs ? { token } : "skip");
  const wasWithdrawn = (taskId: string) =>
    papers?.some((one) => one.taskId === taskId && one.withdrawn) ?? false;
  const saveLists = useMutation(api.onboardingLists.saveLists);
  const { busy, doing, error, failed, setError, run } = useWork();
  /** The task that the error is about. */
  const [wrong, setWrong] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState("");
  /** For a screen reader only. */
  const [said, setSaid] = useState("");
  const rows = useRef<HTMLOListElement>(null);
  const buttons = useRef<HTMLDivElement>(null);
  const failure = useFailureInView<HTMLDivElement>(
    wrong || adding ? "" : error,
  );

  const entries = edit?.entries ?? list.entries;
  const off = edit?.off.at(-1)?.entry;

  /** The row at this place, or the one before it at the end of the list. */
  const focusRow = (at: number) => {
    const all = rows.current?.children ?? [];
    const to =
      all[Math.min(at, all.length - 1)] ??
      buttons.current?.querySelector("button");
    if (to instanceof HTMLElement) to.focus();
  };
  useEffect(() => {
    if (wrong) document.getElementById(`${id}-${wrong}`)?.focus();
  }, [wrong, id]);

  const clear = () => {
    setError("");
    setWrong(null);
    setDone("");
    setSaid("");
  };
  /** Drawn at once, so that the focus can go to what is new. */
  const change = (next: Entry[], nextOff: Edit["off"], words = "") =>
    flushSync(() => {
      const now = idsOf(list.entries);
      const were = edit?.were ?? now;
      const undone = isSame(idsOf(next), were);
      clear();
      // With nothing left to save, the page shows what somebody else saved.
      setSaid(undone && !isSame(were, now) ? "" : words);
      markEdited();
      onStart();
      setEdit(undone ? null : { were, entries: next, off: nextOff });
    });

  const move = (entry: Entry, from: number, by: 1 | -1) => {
    const to = from + by;
    if (busy || to < 0 || to >= entries.length) return;
    change(
      entries.toSpliced(from, 1).toSpliced(to, 0, entry),
      edit?.off ?? [],
      `${entry.title} is now number ${to + 1} of ${entries.length}.`,
    );
    // The browser drops the focus of what is moved in the page.
    rows.current?.children[to]
      ?.querySelectorAll("button")
      [by < 0 ? 0 : 1]?.focus();
  };
  const offWords = (entry: Entry) => [
    `${entry.title} is off. Save to keep it.`,
    entry.kind === "sign" && !runsSigning && "Only the owner can put it back.",
  ];
  const takeOff = (entry: Entry, at: number) => {
    if (busy) return;
    change(
      entries.toSpliced(at, 1),
      [...(edit?.off ?? []), { entry, at }],
      offWords(entry).filter(Boolean).join(" "),
    );
    focusRow(at);
  };
  const undo = () => {
    const last = edit?.off.at(-1);
    if (busy || !last) return;
    change(
      entries.toSpliced(last.at, 0, last.entry),
      edit?.off.slice(0, -1) ?? [],
    );
    focusRow(last.at);
  };

  const send = (
    changed: Parameters<typeof saveLists>[0]["lists"],
    name: "save" | "add",
  ) => {
    clear();
    return run(
      async () => {
        try {
          await saveLists({ token, lists: changed });
        } catch (err) {
          if (name === "save" && err instanceof ConvexError) {
            setWrong(err.data?.taskId ?? null);
          }
          throw err;
        }
      },
      name === "save"
        ? "We couldn't save this list. Try again."
        : "We couldn't add this task. Try again.",
      name,
    );
  };
  const save = async () => {
    const { role, workType } = list;
    const sent = {
      ...{ role, workType, were: edit?.were ?? idsOf(list.entries) },
      entries: idsOf(entries).map((taskId) => ({ taskId })),
    };
    if (busy || !(await sendEdits(() => send([sent], "save")))) return;
    setEdit(null);
    setDone(
      entries.length === 0
        ? "Saved. This list is empty."
        : "Saved. Used from the next invite.",
    );
  };
  /** Puts it at the end of each of these lists as they are saved now. What isn't
   * saved yet on the open one stays that way, with the new task under it. */
  const add = async (task: Task, to: List[]) => {
    const sent = to.map(({ role, workType, entries }) => ({
      ...{ role, workType, were: idsOf(entries) },
      entries: [...idsOf(entries), task.taskId].map((taskId) => ({ taskId })),
    }));
    if (!(await send(sent, "add"))) return false;
    const were = idsOf(list.entries);
    if (to.includes(list)) {
      setEdit(
        (now) =>
          // Somebody else's change still has to come up when they save.
          now &&
          (isSame(now.were, were)
            ? {
                ...now,
                were: [...were, task.taskId],
                entries: [...now.entries, { ...task, replacement: null }],
              }
            : now),
      );
    }
    return true;
  };
  const showLatest = () => {
    flushSync(() => {
      clear();
      setEdit(null);
    });
    focusRow(0);
  };

  if (tasks === undefined && list.entries.length > 0) {
    return (
      <>
        {head(list.entries.length)}
        <LoadingState rows={list.entries.length} />
      </>
    );
  }
  return (
    <>
      {head(entries.length)}
      {entries.length === 0 ? (
        <EmptyState title="No tasks yet">
          {!edit &&
            "New people with this role and work type start without tasks."}
        </EmptyState>
      ) : (
        <ol role="list" className="admin-list ob-tasks" ref={rows}>
          {entries.map((entry, i) => {
            const { taskId, title, kind } = entry;
            const task = tasks?.find((one) => one.taskId === taskId);
            const { active } =
              list.entries.find((one) => one.taskId === taskId) ?? entry;
            return (
              <li key={taskId} id={`${id}-${taskId}`} tabIndex={-1}>
                <div
                  className={`admin-row dl-row${wrong === taskId ? " dl-row--wrong" : ""}`}
                >
                  <span className="dl-row__num">{i + 1}</span>
                  <span className="admin-row__main">
                    <span className="admin-row__title">{title}</span>{" "}
                    <span className="admin-row__meta">
                      {kindOf(task ?? { kind, seconds: null, edition: null })}
                    </span>
                    {wasWithdrawn(taskId) ? (
                      <>
                        {" "}
                        <span className="admin-row__meta ob-state">
                          <Icon name="circle-slash-2" size={16} /> It was
                          withdrawn. Take it off the default list.
                        </span>
                      </>
                    ) : (
                      !active && (
                        <>
                          {" "}
                          <span className="admin-row__meta ob-state">
                            <Icon name="circle-alert" size={16} /> No longer in
                            use
                          </span>
                        </>
                      )
                    )}
                  </span>
                  <span className="admin-milestone-moves">
                    {([-1, 1] as const).map((by) => {
                      const last = !entries[i + by];
                      const way = by < 0 ? "up" : "down";
                      return (
                        <Button
                          key={by}
                          variant="ghost"
                          harmless
                          ariaLabel={`Move ${title} ${way}`}
                          ariaDisabled={last || busy}
                          ariaDescribedBy={last ? `${id}-${way}` : undefined}
                          onClick={() => move(entry, i, by)}
                        >
                          <Icon name={`chevron-${way}`} />
                        </Button>
                      );
                    })}
                    <Button
                      variant="ghost"
                      harmless
                      ariaLabel={`Take ${title} off this list`}
                      ariaDisabled={busy}
                      onClick={() => takeOff(entry, i)}
                    >
                      <Icon name="x" />
                    </Button>
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <span hidden id={`${id}-up`}>
        Already first
      </span>
      <span hidden id={`${id}-down`}>
        Already last
      </span>
      {off && (
        <div className="dl-off">
          <p className="admin-note">
            <strong>{offWords(off)[0]}</strong> {offWords(off)[1]}
          </p>
          <Button
            variant="secondary"
            harmless
            ariaDisabled={busy}
            onClick={undo}
          >
            Undo
          </Button>
        </div>
      )}
      <div className="dl-foot">
        <div className="dl-foot__buttons" ref={buttons}>
          <Button
            variant="secondary"
            harmless
            ariaDisabled={busy}
            onClick={() => {
              if (busy) return;
              clear();
              onStart();
              setAdding(true);
            }}
          >
            <Icon name="plus" /> Add a task
          </Button>
          <Button
            {...buttonState("save", { doing, working: busy })}
            onClick={save}
          >
            Save this list
          </Button>
        </div>
        {error && !adding && (
          <div className="admin-gate__error" role="alert" ref={failure}>
            {failed === "save" && error.endsWith(CLASH) ? (
              <div className="dl-clash">
                <div>
                  <strong>{error.slice(0, -CLASH.length).trim()}</strong>
                  <div>
                    {CLASH} Your unsaved changes to this list will be gone.
                  </div>
                </div>
                <Button variant="secondary" onClick={showLatest}>
                  Show the latest
                </Button>
              </div>
            ) : (
              error
            )}
          </div>
        )}
        {done && <Note icon="circle-check" title={done} />}
        <p className="admin-note">
          People already here keep the tasks they have.
        </p>
      </div>
      <p className="admin-sr-only" role="status">
        {done || said}
      </p>
      {adding && (
        <AddTask
          lists={lists}
          open={list}
          isOff={({ taskId }) =>
            edit?.off.some(({ entry }) => entry.taskId === taskId) ?? false
          }
          tasks={
            signs && !papers
              ? undefined
              : tasks?.filter(({ taskId }) => !wasWithdrawn(taskId))
          }
          runsSigning={runsSigning}
          busy={busy}
          error={error}
          onPick={() => setError("")}
          onAdd={add}
          onAdded={(count) => setDone(`Added to ${countOf(count, "list")}.`)}
          onClose={() => {
            setAdding(false);
            if (!busy) setError("");
          }}
        />
      )}
    </>
  );
}
