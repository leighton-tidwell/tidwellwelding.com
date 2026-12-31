"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Icon } from "@/components/ds";
import { api } from "../../../convex/_generated/api";
import { formatClock, formatDay } from "./figures";
import { focusScreenHeading, useFocusPassedOn } from "./focus";
import { LoadingState } from "./shell";
import { TaskNote } from "./task-note";
import { useClearedOnceSaved, useWork } from "./use-work";

type Row = FunctionReturnType<typeof api.signedCopyOpens.list>["rows"][number];
type Job = NonNullable<Row["job"]>;

/** An open page isn't told when only the time moves on, so it asks this often. */
const ASK_EVERY = 60_000;

const WORDS = {
  trying:
    "The copy isn't ready an hour after signing. The site tries again by itself.",
  stopped:
    "The copy isn't ready, and the site has stopped trying. Tell whoever looks after the site.",
  mayPress: "When they say it is fixed, press Try again.",
  pressed:
    "The site is trying again. Look here again in a few hours. If this row is gone, the copy is ready.",
  noAnswer: "We didn't get an answer.",
  noAnswerHelp:
    "Check the connection, then try again. Doing it twice won't save it twice.",
};

/** The list, kept on the page while it is asked for again. */
function useFiles(token: string) {
  const [asking, setAsking] = useState(true);
  const answer = useQuery(
    api.signedCopyOpens.list,
    asking ? { token } : "skip",
  );
  const [last, setLast] = useState(answer);
  if (answer && answer !== last) setLast(answer);
  useEffect(() => {
    // Left out for one moment: coming back is what makes the server look again.
    if (!asking) {
      setAsking(true);
      return;
    }
    const timer = setTimeout(() => setAsking(false), ASK_EVERY);
    return () => clearTimeout(timer);
  }, [asking]);
  return answer ?? last;
}

/** The signed copies that somebody has to look at. Without any it isn't there. */
export function FilesThatNeedAttention({ token }: { token: string }) {
  const files = useFiles(token);
  if (!files) return <LoadingState rows={2} />;
  return files.rows.length > 0 ? <Files token={token} {...files} /> : null;
}

function Files({
  token,
  rows,
  more,
}: { token: string } & FunctionReturnType<typeof api.signedCopyOpens.list>) {
  const box = useFocusPassedOn<HTMLElement>(focusScreenHeading);
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section className="adm-stack" ref={box}>
      <h2 className="adm-section-title" ref={heading} tabIndex={-1}>
        Files that need attention
      </h2>
      <ul role="list" className="admin-list ob-tasks">
        {rows.map((row) => {
          const { job } = row;
          return job ? (
            <LateRow
              key={job.id}
              token={token}
              row={row}
              job={job}
              onGone={() => heading.current?.focus()}
            />
          ) : (
            <li key={`${row.signedAt} ${row.person} ${row.paper}`}>
              <div className="admin-row tf-retry">
                <span className="admin-row__main">
                  <Whose row={row} />
                  <span className="admin-row__title ob-state">
                    <Icon name="triangle-alert" size={16} />
                    The site is keeping this file back.
                  </span>
                  <span className="admin-row__meta">
                    It is missing or it has changed. Don't delete anything. Tell
                    whoever looks after the site.
                  </span>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {more ? (
        <p className="admin-note">These are the first 100. There are more.</p>
      ) : null}
    </section>
  );
}

function Whose({ row, signedId }: { row: Row; signedId?: string }) {
  return (
    <>
      <span className="admin-row__title">{row.person}</span>
      <span className="admin-row__meta">{row.paper}</span>
      <span className="admin-row__meta" id={signedId}>
        Signed {formatDay(row.signedAt)}, {formatClock(row.signedAt)}
      </span>
    </>
  );
}

function LateRow({
  token,
  row,
  job,
  onGone,
}: {
  token: string;
  row: Row;
  job: Job;
  onGone: () => void;
}) {
  const start = useMutation(api.signedCopyOpens.startAgain);
  const { busy, error, setError, run } = useWork();
  const signedId = useId();
  const box = useFocusPassedOn<HTMLLIElement>(onGone);
  const words = useRef<HTMLSpanElement>(null);
  /** Since it was started from here. `read`: the focus was elsewhere, so the new
   * sentence is read out. `moving`: the list has said that it no longer stops. */
  const [pressed, setPressed] = useState<{ read: boolean; moving: boolean }>();
  if (pressed && !pressed.moving && !job.stopped)
    setPressed({ ...pressed, moving: true });
  if (pressed?.moving && job.stopped) setPressed(undefined);

  // While it is busy the row stays as it was, also when the list is faster.
  const mayPress = !pressed && (busy || job.canStart);
  useClearedOnceSaved(!mayPress, setError);

  const press = () =>
    run(async () => {
      const { started } = await start({ token, jobId: job.id });
      if (!started) return;
      const here = box.current?.contains(document.activeElement);
      setPressed({ read: !here, moving: false });
    }, WORDS.noAnswer);

  return (
    <li ref={box}>
      <div className="admin-row tf-retry">
        <span className="admin-row__main">
          <Whose row={row} signedId={signedId} />
          <span className="admin-row__title ob-state">
            <Icon name="clock" size={16} />
            Late
          </span>
          <span
            className="admin-row__meta"
            ref={words}
            tabIndex={-1}
            // There before the words change: only then is the change read out.
            role={(pressed ? pressed.read : busy) ? "status" : undefined}
          >
            {pressed
              ? WORDS.pressed
              : mayPress
                ? `${WORDS.stopped} ${WORDS.mayPress}`
                : job.stopped
                  ? WORDS.stopped
                  : WORDS.trying}
          </span>
        </span>
        {mayPress ? (
          <TryAgain
            busy={busy}
            signedId={signedId}
            of={`${row.person}, ${row.paper}`}
            onPress={press}
            onGone={() => words.current?.focus()}
          />
        ) : null}
        {mayPress && error ? (
          <TaskNote tone="problem" title={error}>
            {error === WORDS.noAnswer ? <p>{WORDS.noAnswerHelp}</p> : null}
          </TaskNote>
        ) : null}
      </div>
    </li>
  );
}

function TryAgain({
  busy,
  signedId,
  of,
  onPress,
  onGone,
}: {
  busy: boolean;
  signedId: string;
  of: string;
  onPress: () => void;
  onGone: () => void;
}) {
  const box = useFocusPassedOn<HTMLDivElement>(onGone);
  return (
    <div className="tf-btns" ref={box}>
      <Button
        variant="secondary"
        ariaBusy={busy}
        ariaDescribedBy={signedId}
        iconLeft={
          busy ? <span className="admin-spinner" aria-hidden="true" /> : null
        }
        onClick={onPress}
      >
        Try again<span className="admin-sr-only">: {of}</span>
      </Button>
    </div>
  );
}
