"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useSyncExternalStore } from "react";
import { Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { ROLE_LABELS } from "../../../convex/lib/permissions";
import { ScreenLink, type View } from "./links";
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
import { WORK_TYPE_LABELS } from "./work-type";

type List = FunctionReturnType<typeof api.onboarding.usualLists>[number];

const GROUPS = [
  { workType: "employee", title: "On payroll" },
  { workType: "contractor", title: "Contractors" },
] as const;

export const idOf = ({ role, workType }: List) => `${role}.${workType}`;

/** "HR, on payroll". Only the work type is in lower case. */
export const nameOf = ({ role, workType }: List) =>
  `${ROLE_LABELS[role]}, ${WORK_TYPE_LABELS[workType].toLowerCase()}`;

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
  onOpen: (to: View) => void;
  /** The address asks for a list that isn't there for them. */
  onGone: () => void;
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
      meta="The tasks for each role and work type."
      back={back}
    />
  );
}

function Lists({
  token,
  openId,
  back,
  onOpen,
  onGone,
  wide,
}: Props & { wide: boolean }) {
  const lists = useQuery(api.onboarding.usualLists, { token });
  const asked = lists?.find((list) => idOf(list) === openId);
  const gone = lists !== undefined && openId !== undefined && !asked;
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);

  // A phone shows one thing at a time. The key gives each its own heading, which
  // takes the focus.
  if (!wide && asked) {
    const all: View = { name: "onboarding-lists" };
    return (
      <>
        <PageHeader
          key={idOf(asked)}
          title={nameOf(asked)}
          meta={countLine(asked)}
          back={{ label: "Default lists", to: all, onOpen: () => onOpen(all) }}
        />
        <OpenList token={token} list={asked} />
      </>
    );
  }

  const open = wide ? (asked ?? lists?.[0]) : undefined;
  return (
    <>
      <AllHeader key="all" back={back} />
      {lists === undefined ? (
        <LoadingState rows={6} />
      ) : lists.length === 0 ? (
        <EmptyState title="You can't change any of these lists.">
          Ask the owner.
        </EmptyState>
      ) : (
        <div className="dl-split">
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
          {open && (
            <section className="adm-stack">
              <div className="dl-head">
                <h2 className="adm-section-title">{nameOf(open)}</h2>
                {open.entries.length > 0 && <p>{countLine(open)}</p>}
              </div>
              <OpenList token={token} list={open} />
            </section>
          )}
        </div>
      )}
    </>
  );
}

const countLine = ({ entries: { length } }: List) =>
  length > 1
    ? `${countOf(length, "task")}, in this order`
    : length === 1 && "1 task";

function ListRow({
  list,
  open,
  onOpen,
}: {
  list: List;
  open: boolean;
  onOpen: (to: View) => void;
}) {
  const to: View = { name: "onboarding-lists", id: idOf(list) };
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

type Open = { token: string; list: List };

function OpenList(props: Open) {
  return (
    // The key gives another list a fresh try.
    <ScreenBoundary
      key={idOf(props.list)}
      fallback={(retry) => <NotLoaded what="This list" onRetry={retry} />}
    >
      <Tasks {...props} />
    </ScreenBoundary>
  );
}

function Tasks({ token, list }: Open) {
  // For how long a video is, and the edition of a document.
  const tasks = useQuery(api.onboarding.tasks, { token });
  if (list.entries.length === 0) {
    return (
      <EmptyState title="No tasks yet">
        New people with this role and work type start without tasks.
      </EmptyState>
    );
  }
  if (tasks === undefined) return <LoadingState rows={list.entries.length} />;
  return (
    <ol role="list" className="admin-list ob-tasks">
      {list.entries.map(({ taskId, title, kind, active }, i) => {
        const task = tasks.find((one) => one.taskId === taskId);
        return (
          <li key={taskId}>
            <div className="admin-row">
              <span className="dl-row__num">{i + 1}</span>
              <span className="admin-row__main">
                <span className="admin-row__title">{title}</span>{" "}
                <span className="admin-row__meta">
                  {kindOf(task ?? { kind, seconds: null, edition: null })}
                </span>
                {!active && (
                  <>
                    {" "}
                    <span className="admin-row__meta ob-state">
                      <Icon name="circle-alert" size={16} /> No longer in use
                    </span>
                  </>
                )}
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
