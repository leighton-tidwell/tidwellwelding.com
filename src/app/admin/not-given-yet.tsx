"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import type { NotGiven } from "../../../convex/lib/onboardingGiveList";
import { idOf } from "./add-task";
import {
  cannotFocus,
  focusScreenHeading,
  useFocusOnOpen,
  useFocusPassedOn,
} from "./focus";
import { ScreenLink, type View } from "./links";
import { PeopleList, PersonHead } from "./onboarding-progress";
import { News } from "./paper-common";
import { ErrorState, ScreenBoundary } from "./shell";
import { buttonState, useWork } from "./use-work";

type Person = FunctionReturnType<typeof api.onboardingMissing.list>[number];
type Task = Person["tasks"][number];

/** One task for one person. */
export type Given = { person: Person; task: Task };

type Props = {
  token: string;
  /** They may open People, so a name leads to that person's page. */
  opensPeople: boolean;
  /** They came for this section, so it takes the focus once it is there. */
  isAskedFor: boolean;
  onOpen: (to: View) => void;
  onGiven: (given: Given) => void;
  /** They try again after the list didn't load. */
  onRetry: () => void;
};

const WHY: Record<NotGiven["reason"], string> = {
  notReady: "This video isn't ready yet.",
  videosOff: "Videos can't be given yet.",
  w9Off: "The W-9 isn't turned on yet.",
  workType: "It isn't for their work type.",
  notApproved: "It has to be approved again.",
  notInUse: "It is no longer in use.",
  withdrawn: "It was withdrawn.",
};
/** Nobody will be able to give these, so they can only go from the list. */
const IS_OVER = new Set<Task["reason"]>(["notInUse", "withdrawn"]);

const keyOf = ({ person, task }: Given) => `${person.userId}.${task.taskId}`;
/** The server names every task but a video this viewer can't see, or that isn't
 * in Resources any more. */
const titleOf = ({ title }: Task) => title ?? "A video";

/** What the row says under the title. */
function whyOf({ title, reason }: Task): string {
  if (reason) return WHY[reason];
  // The server lets nobody give a video they can't see.
  return title
    ? "It can be given now."
    : "Somebody who can see it in Resources has to give it.";
}

/** On top of the page, as the row is gone by then, and maybe the section. */
export function HasItNow({ given }: { given?: Given }) {
  if (!given) return null;
  return (
    <div className="op-said">
      {/* Nobody gets the same task twice here, so each one is news. */}
      <News
        key={keyOf(given)}
        icon="circle-check"
        title={`${given.person.name} has it now.`}
      >
        <p>{titleOf(given.task)} shows under their tasks.</p>
      </News>
    </div>
  );
}

/** Who should have a task by their default list and didn't get it, on the
 * Onboarding page. Gone when nobody misses anything. */
export function NotGivenYet({ onRetry, ...props }: Props) {
  return (
    <ScreenBoundary
      fallback={(retry) => (
        <section className="adm-stack" aria-labelledby="not-given">
          <h2 className="adm-section-title" id="not-given">
            Not given yet
          </h2>
          <ErrorState
            title="This list didn't load"
            onRetry={() => {
              retry();
              onRetry();
            }}
          >
            Check the connection, then try again.
          </ErrorState>
        </section>
      )}
    >
      <Missing {...props} />
    </ScreenBoundary>
  );
}

function Missing({
  token,
  isAskedFor,
  onGiven,
  ...head
}: Omit<Props, "onRetry">) {
  const people = useQuery(api.onboardingMissing.list, { token });
  const giveNow = useMutation(api.onboardingMissing.giveNow);
  const work = useWork();
  /** The last one they pressed the button of. */
  const [asked, setAsked] = useState<Given>();

  const isLoaded = people !== undefined;
  useEffect(() => {
    if (!isAskedFor || !isLoaded) return;
    const at = document.activeElement;
    // Not from under somebody who went on while it loaded.
    if (!cannotFocus(at) && !at?.matches(".admin-title")) return;
    const heading = document.getElementById("not-given");
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  }, [isAskedFor, isLoaded]);

  if (!people) return null;

  const give = (one: Given) =>
    work.run(
      async () => {
        setAsked(one);
        const { notGiven } = await giveNow({
          token,
          userId: one.person.userId,
          taskId: one.task.taskId,
        });
        const [refused] = notGiven;
        if (refused) throw new ConvexError(WHY[refused.reason]);
        onGiven(one);
      },
      "Something went wrong. Try again.",
      keyOf(one),
    );

  const refused = work.error ? asked : undefined;
  const isListed =
    refused &&
    people.some((person) =>
      person.tasks.some((task) => keyOf({ person, task }) === keyOf(refused)),
    );
  return (
    <>
      {/* Its row went, at that moment or later. They can have it by now, so this
      says only what is sure. */}
      {refused && !isListed && (
        <Refusal isAlone>
          {titleOf(refused.task)} isn't missing for {refused.person.name} any
          more. Somebody else may have given it.
        </Refusal>
      )}
      {people.length > 0 && (
        <section className="adm-stack" aria-labelledby="not-given">
          <Heading />
          <p className="admin-note">
            On their default list, but still missing.
          </p>
          <PeopleList people={people} headingId="not-given">
            {(person) => (
              <div className="admin-row">
                <div className="admin-row__main">
                  <PersonHead
                    person={
                      person.you
                        ? { ...person, name: `${person.name} (you)` }
                        : person
                    }
                    {...head}
                  />{" "}
                  <ul role="list" className="op-left">
                    {person.tasks.map((task) => {
                      const one = { person, task };
                      const key = keyOf(one);
                      return (
                        <MissedTask
                          key={key}
                          one={one}
                          refusal={work.failed === key ? work.error : ""}
                          state={buttonState(key, {
                            doing: work.doing,
                            working: work.busy,
                          })}
                          onGive={() => give(one)}
                          onOpen={head.onOpen}
                        />
                      );
                    })}
                  </ul>
                </div>
              </div>
            )}
          </PeopleList>
        </section>
      )}
    </>
  );
}

/** It can have the focus, and goes with the last person. */
function Heading() {
  return (
    <h2
      ref={useFocusPassedOn<HTMLHeadingElement>(focusScreenHeading)}
      className="adm-section-title"
      id="not-given"
      tabIndex={-1}
    >
      Not given yet
    </h2>
  );
}

function MissedTask({
  one: { person, task },
  refusal,
  state,
  onGive,
  onOpen,
}: {
  one: Given;
  /** Why it was refused just now, or empty. */
  refusal: string;
  state: ReturnType<typeof buttonState>;
  onGive: () => void;
  onOpen: (to: View) => void;
}) {
  // Somebody else can give it meanwhile. After their own press there is a
  // message that takes the focus.
  const row = useFocusPassedOn<HTMLLIElement>(() => {
    if (!state.ariaBusy && !refusal) focusScreenHeading();
  });
  const list: View = { name: "onboarding-lists", id: idOf(person) };
  return (
    <li ref={row} className="op-left__row">
      <div className="op-left__task">
        <strong className="op-left__title">{titleOf(task)}</strong>{" "}
        <span className="op-left__why">
          {whyOf(task)}
          {IS_OVER.has(task.reason) && (
            <>
              {" "}
              <ScreenLink to={list} onOpen={() => onOpen(list)}>
                Take it off the default list
              </ScreenLink>
              .
            </>
          )}
        </span>
      </div>
      {task.title && !task.reason && (
        <GiveButton
          // Starts with the words on it, for who says them to press it.
          label={`Give it now: ${task.title} to ${person.name}`}
          state={state}
          onGive={onGive}
        />
      )}
      {refusal && (
        <NothingGiven
          name={person.name}
          why={refusal}
          rowSaysWhy={task.reason !== undefined}
        />
      )}
    </li>
  );
}

/** It goes when the row gets a reason. During their own press the message takes
 * the focus. */
function GiveButton({
  label,
  state,
  onGive,
}: {
  label: string;
  state: ReturnType<typeof buttonState>;
  onGive: () => void;
}) {
  const box = useFocusPassedOn<HTMLSpanElement>(() => {
    if (!state.ariaBusy) focusScreenHeading();
  });
  return (
    <span ref={box}>
      <Button
        size="sm"
        variant="secondary"
        ariaLabel={label}
        {...state}
        onClick={onGive}
      >
        Give it now
      </Button>
    </span>
  );
}

/** Once the row has said a reason by itself, the one from the press is old, also
 * when the row's goes again. */
function NothingGiven({
  name,
  why,
  rowSaysWhy,
}: {
  name: string;
  why: string;
  rowSaysWhy: boolean;
}) {
  const [isOld, setIsOld] = useState(rowSaysWhy);
  if (rowSaysWhy && !isOld) setIsOld(true);
  return (
    <Refusal>
      {name} wasn't given anything. {!isOld && why}
    </Refusal>
  );
}

const stay = () => {};

/** It takes the focus, as the button can be gone with it. Without its row
 * (`isAlone`) it can come later too, and then it leaves the focus of somebody who
 * went on. */
function Refusal({
  isAlone = false,
  children,
}: {
  isAlone?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      ref={useFocusOnOpen<HTMLDivElement>(isAlone ? stay : undefined)}
      tabIndex={-1}
      className="admin-gate__error"
      role="alert"
    >
      {children}
    </div>
  );
}
