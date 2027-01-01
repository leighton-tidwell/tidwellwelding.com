"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useEffect, useRef, useState } from "react";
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
import { PersonHead } from "./onboarding-progress";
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
export function NotGivenYet(props: Props) {
  return (
    <ScreenBoundary
      fallback={(retry) => (
        <section className="adm-stack" aria-labelledby="not-given">
          <h2 className="adm-section-title" id="not-given">
            Not given yet
          </h2>
          <ErrorState title="This list didn't load" onRetry={retry}>
            Check the connection, then try again.
          </ErrorState>
        </section>
      )}
    >
      <Missing {...props} />
    </ScreenBoundary>
  );
}

function Missing({ token, isAskedFor, onGiven, ...head }: Props) {
  const people = useQuery(api.onboardingMissing.list, { token });
  const giveNow = useMutation(api.onboardingMissing.giveNow);
  const work = useWork();
  /** The last one they pressed the button of. */
  const [asked, setAsked] = useState<Given>();

  const heading = useRef<HTMLHeadingElement>(null);
  const isLoaded = people !== undefined;
  useEffect(() => {
    if (!isAskedFor || !isLoaded) return;
    const at = document.activeElement;
    // Not from under somebody who went on while it loaded.
    if (!cannotFocus(at) && !at?.matches(".admin-title")) return;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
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

  const refused = work.error && asked ? { ...asked, why: work.error } : null;
  const isListed =
    refused &&
    people.some((person) =>
      person.tasks.some((task) => keyOf({ person, task }) === keyOf(refused)),
    );
  return (
    <>
      {/* Its row went at that moment, such as when somebody else gave it. */}
      {refused && !isListed && (
        <NothingGiven name={refused.person.name} why={refused.why} isAlone />
      )}
      {people.length > 0 && (
        <section className="adm-stack" aria-labelledby="not-given">
          <h2
            className="adm-section-title"
            id="not-given"
            ref={heading}
            tabIndex={-1}
          >
            Not given yet
          </h2>
          <p className="admin-note">
            On their default list, but it couldn't be given.
          </p>
          <ul
            role="list"
            className="admin-list ob-tasks"
            aria-labelledby="not-given"
          >
            {people.map((person) => (
              <li key={person.userId}>
                <div className="admin-row">
                  <div className="admin-row__main">
                    <PersonHead person={person} {...head} />{" "}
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
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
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
  const why = whyOf(task);
  const list: View = { name: "onboarding-lists", id: idOf(person) };
  return (
    <li ref={row} className="op-left__row">
      <div className="op-left__task">
        <strong className="op-left__title">{titleOf(task)}</strong>{" "}
        <span className="op-left__why">
          {why}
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
        <Button
          size="sm"
          variant="secondary"
          // Starts with the words on it, for who says them to press it.
          ariaLabel={`Give it now: ${task.title} to ${person.name}`}
          {...state}
          onClick={onGive}
        >
          Give it now
        </Button>
      )}
      {refusal && (
        // The row can say the reason by itself by now.
        <NothingGiven name={person.name} why={refusal === why ? "" : refusal} />
      )}
    </li>
  );
}

const stay = () => {};

/** It takes the focus, as the button can be gone with it. Without its row
 * (`isAlone`) it can come later too, and then it leaves the focus of somebody who
 * went on. */
function NothingGiven({
  name,
  why,
  isAlone = false,
}: {
  name: string;
  why: string;
  isAlone?: boolean;
}) {
  return (
    <div
      ref={useFocusOnOpen<HTMLDivElement>(isAlone ? stay : undefined)}
      tabIndex={-1}
      className="admin-gate__error"
      role="alert"
    >
      {name} wasn't given anything. {why}
    </div>
  );
}
