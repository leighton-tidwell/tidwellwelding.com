"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { Button, Checkbox, Input, Select } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { dayOf, dayProblem, dayToInstant } from "../../../convex/lib/dates";
import { NO_ROLE_LABEL, ROLE_LABELS } from "../../../convex/lib/permissions";
import { listed } from "./clashes";
import DateField, { useDateGate } from "./date-field";
import { formatDay } from "./figures";
import { closeAndFocus, useFailureInView } from "./focus";
import { ScreenLink } from "./links";
import { matcher, textOf } from "./list-filters";
import { Note } from "./note";
import { type Back, countOf, LoadingState, PageHeader } from "./shell";
import { kindOf } from "./task-list";
import { useUnsavedChanges } from "./unsaved-changes";
import { useWork } from "./use-work";
import { WORK_TYPE_LABELS } from "./work-type";

type Choices = FunctionReturnType<typeof api.onboardingChoices.choices>;
type Person = Choices["people"][number];
type Task = Choices["tasks"][number];
type Answer = FunctionReturnType<typeof api.onboardingGroups.giveToPeople>;
type NotReady = NonNullable<Answer["notReady"]>[number];

/** What was given, for the page they come back to. */
export type Given = { title: string; more: string };

/** With more than this many, there is a box to find one. */
const FEW = 10;
const EVERYBODY = "Everybody";
const FAILED =
  "Something went wrong. Try again. Whoever has a task already keeps it as it is.";

const UNTIL = [
  {
    value: "day",
    title: "Until a day",
    about: "A card on their first screen shows what is left until that day.",
  },
  {
    value: "none",
    title: "No date",
    about: "A card on their first screen shows what is left. It has no day.",
  },
] as const;

export const peopleOf = (count: number) =>
  count === 1 ? "1 person" : `${count} people`;

/** "Employee, on payroll" */
const roleLine = ({ role, workType }: Person) =>
  [
    role ? ROLE_LABELS[role] : NO_ROLE_LABEL,
    workType && WORK_TYPE_LABELS[workType].toLowerCase(),
  ]
    .filter(Boolean)
    .join(", ");

const REASONS: Partial<Record<NonNullable<Task["reason"]>, string>> = {
  notReady: "Not ready yet",
  videosOff: "Not turned on yet",
  w9Off: "Not turned on yet",
};

/** Why these people can't be given the task, or null. */
function whyNot({ reason, notFor, audience }: Task, chosen: Person[]) {
  if (reason) return REASONS[reason] ?? "Can't be given now";
  const wrong = chosen.filter(({ userId }) => notFor.includes(userId));
  if (wrong.length === 0) return null;
  if (!audience) return "We can't tell who this is for.";
  const names =
    wrong.length > 3
      ? peopleOf(wrong.length)
      : listed.format(wrong.map(({ name }) => name));
  const one = wrong.length === 1;
  // An owner or a developer without a saved work type counts as neither.
  const other = audience === "contractor" ? "employee" : "contractor";
  const are = one ? "is" : "are";
  const what =
    other === "employee"
      ? `${are} on payroll`
      : `${are} ${one ? "a contractor" : "contractors"}`;
  return [
    `For ${audience === "contractor" ? "contractors" : "people on payroll"} only.`,
    wrong.every(({ workType }) => workType === other)
      ? `${names} ${what}.`
      : `Not for ${names}.`,
  ].join(" ");
}

/** What the answer comes to, or null when nobody got anything new. */
function givenIn(
  { people }: Answer,
  chosen: Person[],
  tasks: number,
  dueOn?: string,
): Given | null {
  const got = people.filter((one) => one.given + one.madeRequired > 0);
  if (got.length === 0) return null;
  const had = people.filter((one) => one.alreadyHad > 0);
  const day = dueOn ? dayToInstant(dueOn) : null;
  const until = day === null ? "" : `, until ${formatDay(day)}`;
  const title = `Given to ${peopleOf(got.length)}${until}.`;
  const [first] = had;
  if (!first) return { title, more: "" };
  if (had.length > 1) {
    return {
      title,
      more: `${had.length} people already had some of them. Those stay as they were.`,
    };
  }
  const name = chosen.find(({ userId }) => userId === first.userId)?.name;
  const stays =
    first.alreadyHad === 1
      ? "It stays as it was, with its own date."
      : "They stay as they were, with their own dates.";
  const what =
    tasks === 1 ? "this task" : `${first.alreadyHad} of the ${tasks} tasks`;
  return { title, more: `${name} already had ${what}. ${stays}` };
}

/** One choice, with a line of its own under the name, and one for the email
 * address when somebody else looks the same. */
function Tick(props: {
  name: string;
  about: string;
  email?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  return (
    <Checkbox
      className="adm-option"
      label={
        <span className="adm-option__label">
          {props.name} <span>{props.about}</span>
          {props.email && <span> {props.email}</span>}
        </span>
      }
      checked={props.checked}
      disabled={props.disabled}
      onChange={props.onChange}
    />
  );
}

/** Gives the same tasks to several people at once (docs/onboarding-give-tasks.md). */
export function GiveTasks({
  token,
  me,
  back,
  onOpenPapers,
  onGiven,
  start = [],
}: {
  token: string;
  me: { id: string; permissions: readonly string[] };
  back: Back;
  onOpenPapers: () => void;
  onGiven: (given: Given) => void;
  /** Who is ticked when it opens. */
  start?: readonly string[];
}) {
  const id = useId();
  const choices = useQuery(api.onboardingChoices.choices, { token });
  // For how long a video is, and the edition of a document.
  const details = useQuery(api.onboarding.tasks, { token });
  const give = useMutation(api.onboardingGroups.giveToPeople);
  const { busy, error, setError, run } = useWork();
  /** The people and the tasks. */
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set(start));
  const [choosing, setChoosing] = useState(start.length === 0);
  const [person, setPerson] = useState("");
  const [group, setGroup] = useState(EVERYBODY);
  const [task, setTask] = useState("");
  const [until, setUntil] = useState<"day" | "none" | null>(null);
  const [day, setDay] = useState("");
  const [today] = useState(() => dayOf(Date.now()));
  const [pressed, setPressed] = useState(false);
  const [notReady, setNotReady] = useState<NotReady[]>([]);
  const [nothing, setNothing] = useState(false);
  const gate = useDateGate();
  const { markEdited, sendEdits } = useUnsavedChanges({
    same:
      until === null &&
      ticked.size === start.length &&
      start.every((one) => ticked.has(one)),
  });
  const failure = useFailureInView<HTMLDivElement>(
    error ||
      notReady.map(({ title }) => title).join() ||
      (nothing ? "nothing" : ""),
  );
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const header = (
    <PageHeader
      title="Give tasks"
      meta="Somebody who has a task already keeps it as it is."
      back={back}
    />
  );
  if (!choices || !details) {
    return (
      <>
        {header}
        <LoadingState rows={6} />
      </>
    );
  }

  const { tasks, maxPeople, maxPairs } = choices;
  const anyone = me.permissions.includes("onboarding.give.anyone");
  const people = choices.people
    .filter(({ userId }) => anyone || userId !== me.id)
    .map((one) =>
      one.userId === me.id ? { ...one, name: `${one.name} (you)` } : one,
    );
  // Only what is still there counts, also when it goes away while this is open.
  const chosen = people.filter(({ userId }) => ticked.has(userId));
  const picked = tasks.filter(({ taskId }) => ticked.has(taskId));
  const pairs = chosen.length * picked.length;

  const change = (ids: readonly string[], on: boolean) => {
    if (busy) return;
    const next = new Set(ticked);
    for (const one of ids) on ? next.add(one) : next.delete(one);
    setTicked(next);
    edited();
  };
  const edited = () => {
    markEdited();
    clear();
  };
  const clear = () => {
    setError("");
    setNotReady([]);
    setNothing(false);
  };

  const groups = [...new Set(people.map(roleLine))].sort();
  const inGroup = groups.includes(group) ? group : EVERYBODY;
  const findsPerson = matcher(people.length > FEW ? person : "");
  const shownPeople = people.filter(
    (one) =>
      findsPerson(textOf([one.name])) &&
      (people.length <= FEW ||
        inGroup === EVERYBODY ||
        roleLine(one) === inGroup),
  );
  const shownIds = shownPeople.map(({ userId }) => userId);
  const hidden = chosen.filter((one) => !shownPeople.includes(one)).length;
  const findsTask = matcher(tasks.length > FEW ? task : "");
  const shownTasks = tasks.filter(({ title }) => findsTask(textOf([title])));

  // A limit shows before the button is pressed, what is missing only after.
  const wrong = {
    people:
      chosen.length === 0
        ? "Tick at least one person."
        : chosen.length > maxPeople
          ? `You can give tasks to ${maxPeople} people at once. Untick ${chosen.length - maxPeople}.`
          : "",
    tasks:
      picked.length === 0
        ? "Tick at least one task."
        : pairs > maxPairs && chosen.length <= maxPeople
          ? `That is ${pairs} tasks for everybody together. You can give ${maxPairs} at once. Untick some people or tasks.`
          : "",
    until: until ? "" : "Choose until a day or no date.",
  };
  const nextYear = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  const dayWrong =
    until !== "day"
      ? null
      : day === ""
        ? "Choose a day."
        : dayProblem(day, {
            notBefore: { day: today, message: "Choose today or a later day." },
            notAfter: {
              day: nextYear,
              message: "Choose a day within one year.",
            },
          });
  const problem = (part: keyof typeof wrong, shown: boolean) => (
    <p
      id={`${id}-${part}-wrong`}
      tabIndex={-1}
      role="alert"
      className="tsws-field__error admin-live"
    >
      {(pressed || shown) && wrong[part]}
    </p>
  );

  const send = async () => {
    if (busy) return;
    flushSync(() => setPressed(true));
    const first = (["people", "tasks", "until"] as const).find(
      (part) => wrong[part],
    );
    if (first) return document.getElementById(`${id}-${first}-wrong`)?.focus();
    if (!gate.ready([{ id: `${id}-day`, problem: dayWrong }])) return;
    clear();
    const dueOn = until === "day" ? day : undefined;
    const got: { answer?: Answer } = {};
    const sent = await sendEdits(async () => {
      const ok = await run(async () => {
        got.answer = await give({
          token,
          userIds: chosen.map(({ userId }) => userId),
          taskIds: picked.map(({ taskId }) => taskId),
          ...(dueOn && { dueOn }),
        });
      }, FAILED);
      return ok && !got.answer?.notReady;
    });
    // They may have gone Back, or their session ended, while it was on its way.
    if (!here.current || !got.answer) return;
    if (!sent) {
      // Each video comes once for every person.
      const videos = new Map(
        got.answer.notReady?.map((one) => [one.taskId, one]),
      );
      return setNotReady([...videos.values()]);
    }
    const given = givenIn(got.answer, chosen, picked.length, dueOn);
    if (given) onGiven(given);
    else setNothing(true);
  };
  const untick = () =>
    closeAndFocus(
      () =>
        change(
          notReady.map(({ taskId }) => taskId),
          false,
        ),
      `${id}-give`,
    );

  const taskTicks = (title: string, kinds: Task[]) =>
    kinds.length > 0 && (
      <fieldset
        className="adm-plain-group"
        aria-labelledby={`${id}-${title}`}
        key={title}
      >
        <h3 className="gv-h" id={`${id}-${title}`}>
          {title}
        </h3>
        <div className="gv-grid">
          {kinds.map((one) => {
            const why = whyNot(one, chosen);
            const on = ticked.has(one.taskId);
            const known = details.find(({ taskId }) => taskId === one.taskId);
            return (
              <Tick
                key={one.taskId}
                name={one.title}
                about={
                  why ??
                  kindOf(known ?? { ...one, seconds: null, edition: null })
                }
                checked={on}
                // What is ticked already can always be taken off.
                disabled={why !== null && !on}
                onChange={() => change([one.taskId], !on)}
              />
            );
          })}
        </div>
      </fieldset>
    );

  let refusal: ReactNode = null;
  if (notReady.length > 0) {
    refusal = (
      <>
        <div>
          <strong>Nobody was given anything yet.</strong>
          {notReady.map(({ taskId, title, state }) => (
            <div key={taskId}>
              {state === "failed"
                ? `${title} couldn't be made ready. Untick it.`
                : `${title} isn't ready yet. Untick it, or try again in a few minutes.`}
            </div>
          ))}
        </div>
        <Button variant="secondary" harmless onClick={untick}>
          {notReady.length === 1 ? "Untick it" : "Untick them"}
        </Button>
      </>
    );
  } else if (error === FAILED) {
    refusal = error;
  } else if (error) {
    refusal = (
      <div>
        <strong>Nobody was given anything.</strong>
        {/* Some reasons have the name in front, and start with it too. */}
        <div>{error.replace(/^(.+?): (?=\1 )/, "")}</div>
      </div>
    );
  }

  const allTicked = shownIds.every((one) => ticked.has(one));
  return (
    <>
      {header}
      <div className="adm-stack gv-page">
        <section className="admin-card adm-stack">
          <h2 className="admin-card__title" id={`${id}-people`} tabIndex={-1}>
            People
          </h2>
          {choosing && people.length > FEW && (
            <div className="gv-find">
              <Input
                label="Find a person"
                type="search"
                value={person}
                onChange={setPerson}
              />
              <Select
                label="Show"
                options={[EVERYBODY, ...groups]}
                value={inGroup}
                onChange={setGroup}
              />
            </div>
          )}
          {problem("people", chosen.length > 0)}
          {choosing ? (
            <>
              {shownPeople.length > 1 && (
                <>
                  <Checkbox
                    className="adm-option"
                    label={`Tick everybody shown (${shownPeople.length})`}
                    checked={allTicked}
                    onChange={() => change(shownIds, !allTicked)}
                  />
                  <hr className="gv-rule" />
                </>
              )}
              <fieldset
                className="adm-plain-group gv-grid"
                aria-labelledby={`${id}-people`}
              >
                {shownPeople.map((one) => (
                  <Tick
                    key={one.userId}
                    name={one.name}
                    about={roleLine(one)}
                    email={one.email}
                    checked={ticked.has(one.userId)}
                    onChange={() =>
                      change([one.userId], !ticked.has(one.userId))
                    }
                  />
                ))}
              </fieldset>
              <p className="adm-options__none admin-live" role="status">
                {people.length === 0
                  ? "There is nobody you can give tasks to."
                  : shownPeople.length === 0 && "Nobody found."}
              </p>
            </>
          ) : (
            <>
              <ul role="list" className="gv-chosen">
                {chosen.map((one) => (
                  <li key={one.userId}>
                    <strong>{one.name}</strong>{" "}
                    <span className="admin-note">{roleLine(one)}</span>
                    {one.email && (
                      <span className="admin-note"> {one.email}</span>
                    )}
                  </li>
                ))}
              </ul>
              <div>
                <Button
                  variant="secondary"
                  harmless
                  onClick={() => {
                    flushSync(() => setChoosing(true));
                    document.getElementById(`${id}-people`)?.focus();
                  }}
                >
                  Change people
                </Button>
              </div>
            </>
          )}
        </section>

        <section className="admin-card adm-stack">
          <h2 className="admin-card__title">Tasks</h2>
          {tasks.length > FEW && (
            <div className="gv-find">
              <Input
                label="Find a task"
                type="search"
                value={task}
                onChange={setTask}
              />
            </div>
          )}
          {problem("tasks", picked.length > 0)}
          {taskTicks(
            "Videos",
            shownTasks.filter(({ kind }) => kind === "video"),
          )}
          {taskTicks(
            "Documents",
            shownTasks.filter(({ kind }) => kind !== "video"),
          )}
          <p className="adm-options__none admin-live" role="status">
            {tasks.length === 0
              ? "There are no tasks to give yet."
              : shownTasks.length === 0 && "No task found."}
          </p>
          <p className="admin-note">
            {anyone ? (
              <>
                Documents people sign are given one at a time, with your own
                password.{" "}
                <ScreenLink to={{ name: "papers" }} onOpen={onOpenPapers}>
                  Open Documents
                </ScreenLink>
              </>
            ) : (
              "Documents people sign are given one at a time, by an owner or developer."
            )}
          </p>
        </section>

        <section className="admin-card adm-stack">
          <h2 className="admin-card__title" id={`${id}-until`}>
            Until when
          </h2>
          {problem("until", false)}
          <fieldset
            className="adm-plain-group gv-until"
            aria-labelledby={`${id}-until`}
          >
            {UNTIL.map(({ value, title, about }) => (
              <Fragment key={value}>
                <label className="adm-option adm-radio adm-choice__card">
                  <input
                    type="radio"
                    name={`${id}-until`}
                    aria-labelledby={`${id}-${value}-title`}
                    aria-describedby={`${id}-${value}-about`}
                    checked={until === value}
                    onChange={() => {
                      if (busy) return;
                      setUntil(value);
                      edited();
                    }}
                  />
                  <span className="adm-option__label">
                    <span id={`${id}-${value}-title`}>{title}</span>{" "}
                    <span
                      className="admin-note adm-choice__about"
                      id={`${id}-${value}-about`}
                    >
                      {about}
                    </span>
                  </span>
                </label>
                {value === "day" && until === "day" && (
                  <div className="gv-date">
                    <DateField
                      id={`${id}-day`}
                      label="Day"
                      required
                      value={day}
                      onChange={(next) => {
                        if (busy) return;
                        setDay(next);
                        edited();
                      }}
                      problem={dayWrong}
                      reveal={pressed ? gate.attempt + 1 : 0}
                      min={today}
                      max={nextYear}
                    />
                  </div>
                )}
              </Fragment>
            ))}
          </fieldset>
        </section>

        <div className="gv-foot">
          {(refusal || nothing) && (
            <div
              className={refusal ? "admin-gate__error" : undefined}
              role="alert"
              ref={failure}
            >
              {refusal || (
                <Note
                  icon="circle-alert"
                  title="Nothing was given. They already have these tasks."
                />
              )}
            </div>
          )}
          <div className="admin-actions admin-actions--flush">
            <Button variant="secondary" onClick={back.onOpen}>
              Cancel
            </Button>
            <span id={`${id}-give`}>
              <Button ariaBusy={busy} onClick={send}>
                {busy
                  ? "Giving…"
                  : pairs === 0
                    ? "Give tasks"
                    : `Give ${countOf(picked.length, "task")} to ${peopleOf(chosen.length)}`}
              </Button>
            </span>
          </div>
          {/* "Them" are the people that the button counts. */}
          <p className="admin-note admin-live" role="status">
            {pairs > 0 &&
              hidden > 0 &&
              `${hidden} of them ${hidden === 1 ? "isn't" : "aren't"} shown by your search.`}
          </p>
        </div>
      </div>
    </>
  );
}
