"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button, Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { dayOf } from "../../../convex/lib/dates";
import { dueOf } from "./due-words";
import { focusScreenHeading, useFocusPassedOn } from "./focus";
import { ScreenLink, type View } from "./links";
import { particulars } from "./person-task";
import { EmptyState, ErrorState, LoadingState, ScreenBoundary } from "./shell";
import { useMinuteTick } from "./use-minute-tick";

type Person = FunctionReturnType<typeof api.onboardingProgress.list>[number];
type Missing = FunctionReturnType<typeof api.onboardingMissing.list>[number];

type Props = {
  token: string;
  /** They may open People, so a name leads to that person's page. */
  opensPeople: boolean;
  onOpen: (to: View) => void;
};

type PeopleProps = Props & {
  /** Goes up when "Not given yet" tries again after it didn't load. */
  tries: number;
};

/** How many people show until the rest is asked for. */
const ON_PHONE = 5;
const ON_COMPUTER = 10;

/** Whether the window is this wide, also after it changes. */
function useWindowIs(width: string): boolean {
  const watch = useCallback(
    (changed: () => void) => {
      const match = window.matchMedia(width);
      match.addEventListener("change", changed);
      return () => match.removeEventListener("change", changed);
    },
    [width],
  );
  return useSyncExternalStore(
    watch,
    () => window.matchMedia(width).matches,
    () => false,
  );
}

const isLate = ({ dueOn }: { dueOn?: string }, today: string) =>
  dueOf(dueOn, today).kind === "late";

/** Who still has required tasks to do, on the Onboarding page. */
export function OnboardingProgress(props: PeopleProps) {
  return (
    <section className="adm-stack" aria-labelledby="progress">
      <h2 className="adm-section-title" id="progress">
        Progress
      </h2>
      <ScreenBoundary
        fallback={(retry) => (
          <ErrorState title="This list didn't load" onRetry={retry}>
            Check the connection, then try again.
          </ErrorState>
        )}
      >
        <People {...props} />
      </ScreenBoundary>
    </section>
  );
}

function People({ token, tries, ...row }: PeopleProps) {
  // The server puts the soonest date first, so the late ones lead.
  const people = useQuery(api.onboardingProgress.list, { token });
  const today = dayOf(useMinuteTick());
  const first = useWindowIs("(min-width: 640px)") ? ON_COMPUTER : ON_PHONE;
  // The first person that "Show all" brought. By ID, because the list changes
  // while it is open.
  const [brought, setBrought] = useState<string>();
  const broughtRow = useRef<HTMLLIElement>(null);
  // The button goes, so the focus moves on to what it brought.
  useEffect(() => {
    if (brought) broughtRow.current?.focus();
  }, [brought]);

  if (!people) return <LoadingState rows={5} />;
  if (people.length === 0) {
    return (
      <NobodyLeft key={tries} token={token} loading={<LoadingState rows={1} />}>
        {(words) => (
          <EmptyState title={words}>
            When somebody gets a task, it shows here until it is done.
          </EmptyState>
        )}
      </NobodyLeft>
    );
  }
  const shown = brought ? people : people.slice(0, first);
  return (
    <>
      <ul
        role="list"
        className="admin-list ob-tasks"
        aria-labelledby="progress"
      >
        {shown.map((person) => (
          <li
            key={person.userId}
            {...(person.userId === brought
              ? { ref: broughtRow, tabIndex: -1 }
              : {})}
          >
            <PersonRow person={person} today={today} {...row} />
          </li>
        ))}
      </ul>
      {shown.length < people.length && (
        <Button
          className="op-all"
          variant="secondary"
          onClick={() => setBrought(people[first]?.userId)}
        >
          Show all {people.length}
        </Button>
      )}
    </>
  );
}

function PersonRow({
  person,
  today,
  opensPeople,
  onOpen,
}: { person: Person; today: string } & Omit<Props, "token">) {
  const more = person.left - person.tasks.length;
  return (
    <div className="admin-row">
      <div className="admin-row__main">
        <PersonHead person={person} opensPeople={opensPeople} onOpen={onOpen}>
          {isLate(person, today) && (
            <span className="adm-status adm-status--overdue">Late</span>
          )}
        </PersonHead>{" "}
        <ul role="list" className="ob-card__tasks">
          {person.tasks.map(({ title, dueOn }, i) => {
            const { kind, words } = dueOf(dueOn, today);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: two tasks can have the same title, and the server sends nothing else to tell them apart.
              <li key={i}>
                <span>{title}</span>{" "}
                <span className={`admin-row__meta ob-due--${kind}`}>
                  {words}
                </span>
              </li>
            );
          })}
          {more > 0 && <li className="admin-row__meta">and {more} more</li>}
        </ul>
      </div>
    </div>
  );
}

/** Who it is, over their tasks. */
export function PersonHead({
  person,
  opensPeople,
  onOpen,
  children,
}: {
  person: Person | Missing;
  children?: ReactNode;
} & Omit<Props, "token">) {
  const to: View = { name: "people", id: person.userId };
  const about = particulars(person).join(", ");
  return (
    <>
      <div
        // The name can have the focus when the list changes.
        ref={useFocusPassedOn<HTMLDivElement>(focusScreenHeading)}
        className="ob-card__head"
      >
        {opensPeople ? (
          <ScreenLink
            className="admin-row__title"
            to={to}
            onOpen={() => onOpen(to)}
          >
            {person.name}
          </ScreenLink>
        ) : (
          <span className="admin-row__title">{person.name}</span>
        )}{" "}
        {children}
      </div>{" "}
      <span className="admin-row__meta">
        {about.charAt(0).toUpperCase() + about.slice(1)}
      </span>
    </>
  );
}

type NobodyLeftProps = {
  token: string;
  loading: ReactNode;
  children: (words: string) => ReactNode;
};

/** What to say when nobody has anything open. That isn't "finished" while
 * somebody still has to get a task of their default list, or we can't tell. */
function NobodyLeft(props: NobodyLeftProps) {
  return (
    <ScreenBoundary fallback={() => props.children(NOBODY)}>
      <Finished {...props} />
    </ScreenBoundary>
  );
}

const NOBODY = "Nobody has an open task";

function Finished({ token, loading, children }: NobodyLeftProps) {
  const missing = useQuery(api.onboardingMissing.list, { token });
  if (!missing) return loading;
  return children(missing.length > 0 ? NOBODY : "Everybody is finished");
}

type DoorProps = { token: string; onOpen: (to: View) => void };

/** One tap to the Onboarding page, over HR's first screen. Only as long as the
 * menu is out of sight, as in admin.css. */
export function OnboardingDoor({ token, onOpen }: DoorProps) {
  const menuIsHidden = useWindowIs("(max-width: 899.98px)");
  if (!menuIsHidden) return null;
  const to: View = { name: "onboarding" };
  return (
    <div className="admin-list ob-card">
      <ScreenLink className="admin-row" to={to} onOpen={() => onOpen(to)}>
        <span className="admin-row__main">
          <span className="admin-row__title">Onboarding</span>{" "}
          {/* Without its numbers the row still opens the page. */}
          <ScreenBoundary quiet>
            <span className="admin-row__meta">
              <HowMany token={token} />
            </span>
          </ScreenBoundary>
        </span>
        <Icon name="chevron-right" className="admin-row__chev" />
      </ScreenLink>
    </div>
  );
}

/** How many people aren't finished. Settings says the same. */
export function HowMany({ token }: { token: string }) {
  const people = useQuery(api.onboardingProgress.list, { token });
  const today = dayOf(useMinuteTick());
  // Keeps the line's height while it loads.
  const loading = "\u00a0";
  if (!people) return loading;
  if (people.length === 0) {
    return (
      <NobodyLeft token={token} loading={loading}>
        {(words) => words}
      </NobodyLeft>
    );
  }
  const late = people.filter((person) => isLate(person, today)).length;
  return [
    people.length === 1
      ? "1 person isn't finished"
      : `${people.length} people aren't finished`,
    late > 0 && `${late} ${late === 1 ? "is" : "are"} late`,
  ]
    .filter(Boolean)
    .join(", ");
}
