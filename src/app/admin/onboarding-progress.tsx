"use client";

import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { Button, Checkbox, Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { dayOf } from "../../../convex/lib/dates";
import { dueOf } from "./due-words";
import { focusScreenHeading, keepFocusInView, useFocusPassedOn } from "./focus";
import { peopleOf } from "./give-tasks";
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
  /** By ID. Some can be hidden until "Show all". */
  ticked: readonly string[];
  /** Must stay the same function. */
  onTicked: (ticked: readonly string[]) => void;
  /** When the bar with the red button comes or goes. Must stay the same
   * function. */
  onBar: (isThere: boolean) => void;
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

function People({
  token,
  tries,
  ticked,
  onTicked,
  onBar,
  ...row
}: PeopleProps) {
  // The server puts the soonest date first, so the late ones lead.
  const people = useQuery(api.onboardingProgress.list, { token });
  const today = dayOf(useMinuteTick());
  // Who is finished leaves the list, and nobody could untick them then.
  useEffect(() => {
    const there = ticked.filter((id) => people?.some((p) => p.userId === id));
    if (people && there.length < ticked.length) onTicked(there);
  }, [people, ticked, onTicked]);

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
  return (
    <>
      <PeopleList people={people} headingId="progress">
        {(person) => (
          <PersonRow
            person={person}
            today={today}
            isTicked={ticked.includes(person.userId)}
            onTick={(isTicked) => {
              const others = ticked.filter((id) => id !== person.userId);
              onTicked(isTicked ? [...others, person.userId] : others);
            }}
            {...row}
          />
        )}
      </PeopleList>
      <TickedBar
        count={ticked.length}
        onBar={onBar}
        onUntick={() => onTicked([])}
        onGive={() => row.onOpen({ name: "onboarding-give" })}
      />
    </>
  );
}

/** On the Onboarding page: the first few people, and then "Show all". */
export function PeopleList<P extends Person | Missing>({
  people,
  headingId,
  children,
}: {
  people: P[];
  headingId: string;
  children: (person: P) => ReactNode;
}) {
  const first = useWindowIs("(min-width: 640px)") ? ON_COMPUTER : ON_PHONE;
  // The first person that "Show all" brought. By ID, because the list changes
  // while it is open.
  const [brought, setBrought] = useState<string>();
  const broughtRow = useRef<HTMLLIElement>(null);
  // The button goes, so the focus moves on to what it brought.
  useEffect(() => {
    if (brought) broughtRow.current?.focus();
  }, [brought]);
  const shown = brought ? people : people.slice(0, first);
  return (
    <>
      <ul
        role="list"
        className="admin-list ob-tasks"
        aria-labelledby={headingId}
      >
        {shown.map((person) => (
          <li
            key={person.userId}
            {...(person.userId === brought
              ? { ref: broughtRow, tabIndex: -1 }
              : {})}
          >
            {children(person)}
          </li>
        ))}
      </ul>
      {shown.length < people.length && (
        <Button
          className="op-all"
          variant="secondary"
          ariaDescribedBy={headingId}
          onClick={() => setBrought(people[first]?.userId)}
        >
          Show all {people.length}
        </Button>
      )}
    </>
  );
}

/** At the bottom of the window while somebody is ticked. */
function TickedBar({
  count,
  onBar,
  onUntick,
  onGive,
}: {
  count: number;
  onBar: PeopleProps["onBar"];
  onUntick: () => void;
  onGive: () => void;
}) {
  const isOpen = count > 0;
  useEffect(() => {
    onBar(isOpen);
    return () => onBar(false);
  }, [isOpen, onBar]);
  // It can come over the box they just ticked.
  useEffect(() => {
    const isOnTick = document.activeElement?.closest(".op-tick");
    if (isOpen && isOnTick) keepFocusInView();
  }, [isOpen]);
  return (
    // Always there, because a screen reader only says what changes in a status
    // that it knew before.
    <section
      className={isOpen ? "admin-sticky-total op-bar" : "admin-sr-only"}
      aria-label={isOpen ? "People ticked" : undefined}
    >
      <p role="status" className="op-bar__count">
        {isOpen && `${peopleOf(count)} ticked`}
      </p>
      {isOpen && (
        <BarButtons>
          <Button
            variant="ghost"
            onClick={() => {
              flushSync(onUntick);
              document
                .querySelector<HTMLInputElement>(".op-tick input")
                ?.focus();
            }}
          >
            Untick all
          </Button>
          <Button onClick={onGive}>Give {peopleOf(count)} tasks</Button>
        </BarButtons>
      )}
    </section>
  );
}

/** They go by themselves when everybody who is ticked is finished. */
function BarButtons({ children }: { children: ReactNode }) {
  return (
    <div
      ref={useFocusPassedOn<HTMLDivElement>(focusScreenHeading)}
      className="op-bar__buttons"
    >
      {children}
    </div>
  );
}

function PersonRow({
  person,
  today,
  isTicked,
  onTick,
  opensPeople,
  onOpen,
}: {
  person: Person;
  today: string;
  isTicked: boolean;
  onTick: (isTicked: boolean) => void;
} & Omit<Props, "token">) {
  const more = person.left - person.tasks.length;
  const aboutId = useId();
  return (
    <div
      // The box can have the focus when the list changes.
      ref={useFocusPassedOn<HTMLDivElement>(focusScreenHeading)}
      className="admin-row op-row"
    >
      <Checkbox
        className="op-tick"
        label={<span className="admin-sr-only">Tick {person.name}</span>}
        // Two people can have the same name.
        describedBy={aboutId}
        checked={isTicked}
        onChange={onTick}
      />
      <div className="admin-row__main">
        <PersonHead
          person={person}
          aboutId={aboutId}
          opensPeople={opensPeople}
          onOpen={onOpen}
        >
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
  aboutId,
  opensPeople,
  onOpen,
  children,
}: {
  person: (Person | Missing) & { email?: string };
  /** For the line that tells them from somebody with the same name. */
  aboutId?: string;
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
      <span className="admin-row__meta" id={aboutId}>
        {about.charAt(0).toUpperCase() + about.slice(1)}
        {person.email && <span className="op-email"> {person.email}</span>}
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
