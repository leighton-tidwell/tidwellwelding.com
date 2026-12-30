"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ds";
import { BackLink } from "./back-link";
import { formatClock, formatDay } from "./figures";
import { ScreenLink } from "./links";
import type { TaskPageProps } from "./required-task";
import { OfflineLine, State } from "./required-tasks";
import { SignedCopy } from "./signed-copy";
import { TaskNote, TaskNoteInPlace } from "./task-note";

/** For a paper that is signed, or signed for as received. */
export function ReadAndSign({
  token,
  task,
  back,
  next,
  onOpen,
}: TaskPageProps) {
  const open = task.state === "open";
  const [wasOpen, setWasOpen] = useState(open);
  if (open && !wasOpen) setWasOpen(true);
  const signed = task.state === "done";
  return (
    <>
      <OfflineLine />
      {/* The steps to read and sign an open paper come next. */}
      {!open && (
        <div className="ob-ended">
          {signed ? (
            <>
              <Signed
                heading={task.kind === "acknowledge" ? "Received" : "Signed"}
                at={task.closedAt}
                focus={wasOpen}
              />
              <SignedCopy token={token} task={task} />
              <div className="ob-buttons">
                {next && (
                  <ScreenLink
                    className="tsws-btn tsws-btn--primary tsws-btn--md"
                    to={next}
                    onOpen={() => onOpen(next)}
                  >
                    <Icon name="arrow-right" />
                    <span className="tsws-btn__label">Next task</span>
                  </ScreenLink>
                )}
                <BackLink back={back} />
              </div>
              <p>On a shared computer, sign out when you are done.</p>
            </>
          ) : (
            <>
              {wasOpen && (
                <TaskNoteInPlace title="This task was closed while you had it open.">
                  <p>
                    You didn't sign it here, and what you typed wasn't saved.
                  </p>
                </TaskNoteInPlace>
              )}
              <State task={task} />
              <BackLink back={back} />
            </>
          )}
        </div>
      )}
    </>
  );
}

function Signed({
  heading,
  at,
  focus,
}: {
  heading: string;
  at: number | null;
  /** They were on the page as it happened. */
  focus: boolean;
}) {
  const when = at === null ? "" : dayAndTime(at);
  return (
    <>
      <StepName focus={focus}>{heading}</StepName>
      <TaskNote tone="good" title="Your signature is saved.">
        {when && (
          <p>
            {when.charAt(0).toUpperCase()}
            {when.slice(1)}, Central time.
          </p>
        )}
      </TaskNote>
    </>
  );
}

function StepName({
  focus,
  children,
}: {
  focus: boolean;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Only as it opens: a new step has a new heading.
  const onOpen = useRef(focus);
  useEffect(() => {
    if (onOpen.current) heading.current?.focus();
  }, []);
  return (
    <h2 className="ob-step__name" ref={heading} tabIndex={-1}>
      {children}
    </h2>
  );
}

const dayAndTime = (at: number) =>
  `${formatDay(at) === formatDay(Date.now()) ? "today" : `on ${formatDay(at)}`} at ${formatClock(at)}`;
