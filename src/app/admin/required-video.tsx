"use client";

import { type KeyboardEvent, useCallback, useRef, useState } from "react";
import { Button, Icon } from "@/components/ds";
import type { IconName } from "@/components/ds/icon";
import type { Id } from "../../../convex/_generated/dataModel";
import { ErrorState } from "./shell";
import { LEAD_MS, useRequiredVideo } from "./use-required-video";

const BACK_MS = 10_000;

type Props = {
  token: string;
  assignmentId: Id<"onboardingAssignments">;
  title: string;
  /** Addresses, each undefined when there is none (yet). */
  files: { video?: string; cover?: string };
  /** Asks again for access to the files. */
  renew: () => Promise<void>;
};

const POINTS: [IconName, string][] = [
  ["pause", "Pause or go back any time."],
  ["clock", "You can't jump ahead the first time."],
  ["log-out", "If you leave, your place is kept."],
];

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const timeLeft = (seconds: number) =>
  seconds < 60
    ? `${seconds} sec left`
    : `${Math.floor(seconds / 60)} min ${seconds % 60} sec left`;

/** The player for a video somebody has to watch. */
export function RequiredVideo(props: Props) {
  return <Player key={props.assignmentId} {...props} />;
}

function Player({ token, assignmentId, title, files, renew }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const { shown, player } = useRequiredVideo(video, { token, assignmentId });
  /** Seconds, while the slider is held. */
  const [held, setHeld] = useState<number | null>(null);
  const { phase, paused, broken, blocked, furthestMs, watchedMs, lengthMs } =
    shown;
  const toStart = phase === null || phase === "ready";
  const showsLeft =
    shown.measured && !toStart && phase !== "finished" && phase !== "closed";
  const unready = !phase || broken || shown.renewing || !files.video;

  const length = Math.round(lengthMs / 1000);
  const secondsOf = (ms: number) =>
    ms + LEAD_MS >= lengthMs
      ? length
      : Math.min(length, Math.floor((ms + LEAD_MS) / 1000));
  const watched = secondsOf(watchedMs ?? 0);
  const partOf = (ms: number) =>
    `${lengthMs ? Math.min(ms / lengthMs, 1) * 100 : 0}%`;
  const place = held ?? shown.atMs / 1000;

  const slider = useCallback(
    (input: HTMLInputElement) => {
      /** Whether the video goes there when it is let go. */
      let goes = false;
      input.oninput = () => {
        goes = true;
      };
      // Once, when it is let go. React's onChange also comes while it is held.
      input.onchange = () => {
        if (goes) player.current?.moveTo(Number(input.value) * 1000);
        setHeld(null);
      };
      // Before `change`, which doesn't come when it is let go where it was.
      input.onpointerup = ({ clientX }) => {
        if (clientX > input.getBoundingClientRect().right) {
          player.current?.notYet();
          if (player.current?.atFurthest()) goes = false;
        }
        setTimeout(() => setHeld(null));
      };
      // The finger scrolls the page.
      input.onpointercancel = () => {
        goes = false;
        setHeld(null);
      };
      // It can go while it is held.
      return () => setHeld(null);
    },
    [player],
  );

  /** Its button goes away, so the focus moves first. */
  const start = () => {
    if (unready) return;
    playButton.current?.focus();
    player.current?.play();
  };
  const tryAgain = () => {
    // Its own button goes away.
    box.current?.querySelector("button")?.focus();
    void player.current?.loadAgain(renew);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const { key, target } = event;
    // Enter held down would start and pause in turn.
    if (key === "Enter" && event.repeat) event.preventDefault();
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (
      target instanceof HTMLInputElement &&
      ["End", "ArrowUp", "PageUp"].includes(key) &&
      player.current?.atFurthest()
    ) {
      event.preventDefault();
      player.current.notYet();
    }
    if (key !== "ArrowLeft" && key !== "ArrowRight") return;
    // The slider would take its own step too.
    event.preventDefault();
    player.current?.moveBy(key === "ArrowLeft" ? -BACK_MS : BACK_MS);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div
      className="adm-split adm-required-video"
      ref={box}
      role="group"
      aria-label={`${title}, video`}
      // A press on a button in Safari only moves the focus to here, and the
      // arrow keys should work then too.
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <div className="adm-split__main">
        <div className="ob-player">
          <div className="adm-video ob-player__picture">
            {/* biome-ignore lint/a11y/useMediaCaption: captions are not passed in yet */}
            <video
              ref={video}
              src={files.video}
              poster={files.cover}
              preload="metadata"
              playsInline
              disablePictureInPicture
              disableRemotePlayback
            />
            {toStart && (
              <button
                type="button"
                className="ob-player__button ob-player__start"
                aria-label="Start video"
                aria-disabled={unready}
                onClick={start}
              >
                <Icon name="play" size={28} />
              </button>
            )}
          </div>
          <div className="ob-player__bar">
            {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: only says why it can't go there, as the right arrow key does */}
            <div
              className="ob-player__line"
              onClick={({ target }) => {
                // The slider lies over all that was watched.
                if (!(target instanceof HTMLInputElement)) {
                  player.current?.notYet();
                }
              }}
            >
              <div
                className="ob-line"
                role="progressbar"
                aria-label="Watched"
                aria-valuemin={0}
                aria-valuemax={length}
                {...(watchedMs !== null && {
                  "aria-valuenow": watched,
                  "aria-valuetext": `Watched ${clock(watched)} of ${clock(length)}`,
                })}
              >
                <span style={{ width: partOf(watchedMs ?? 0) }} />
              </div>
              {furthestMs > 0 && (
                <input
                  ref={slider}
                  type="range"
                  className="ob-player__slider"
                  style={{
                    width: `calc(${partOf(furthestMs)} + var(--ob-grip))`,
                  }}
                  aria-label="Place in the video"
                  aria-valuetext={clock(secondsOf(place * 1000))}
                  max={furthestMs / 1000}
                  step="any"
                  value={place}
                  onChange={(event) => setHeld(Number(event.target.value))}
                />
              )}
            </div>
            <div className="ob-player__controls">
              <button
                type="button"
                className="ob-player__button"
                ref={playButton}
                aria-disabled={unready}
                onClick={() =>
                  paused ? player.current?.play() : player.current?.pause()
                }
              >
                <Icon name={paused ? "play" : "pause"} size={24} />
                {/* As text: the guard against double clicks reads it. */}
                <span className="admin-sr-only">
                  {paused ? "Play" : "Pause"}
                </span>
              </button>
              <button
                type="button"
                className="ob-player__button"
                aria-label="Back 10 seconds"
                aria-disabled={unready}
                onClick={() => player.current?.moveBy(-BACK_MS)}
              >
                <Icon name="rotate-ccw" size={24} />
                10
              </button>
              {length > 0 && (
                <span className="ob-player__time">
                  {clock(secondsOf(place * 1000))} of {clock(length)}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="ob-player__under">
          <div className="ob-player__message">
            {/* Keeps the room, so nothing moves when a message comes. */}
            <div className="ob-player__room" aria-hidden="true">
              <Blocked />
            </div>
            <div role="status">
              {blocked && <Blocked />}
              {phase === "finished" && (
                <Note icon="circle-check" title="Done. This one is finished.">
                  You can watch it again any time.
                </Note>
              )}
            </div>
          </div>
          {toStart && (
            <>
              <ul
                className="ob-player__points"
                style={{ visibility: blocked ? "hidden" : undefined }}
              >
                {POINTS.map(([icon, text]) => (
                  <li key={text}>
                    <Icon name={icon} size={20} />
                    {text}
                  </li>
                ))}
              </ul>
              <Button
                block
                harmless
                ariaDisabled={unready}
                iconLeft={<Icon name="play" />}
                onClick={start}
              >
                Start video
              </Button>
            </>
          )}
          {showsLeft && (
            <div>
              <strong>{timeLeft(length - watched)}</strong>
              <p className="admin-note">It marks itself done at the end.</p>
            </div>
          )}
        </div>
        {broken && (
          <ErrorState title="This video didn't load." onRetry={tryAgain}>
            Check the connection, then try again.
          </ErrorState>
        )}
      </div>
    </div>
  );
}

const Blocked = () => (
  <Note icon="clock" title="You can't jump ahead the first time.">
    Once you've watched it all, you can move around freely.
  </Note>
);

function Note(props: { icon: IconName; title: string; children: string }) {
  return (
    <div className="ob-note">
      <Icon name={props.icon} size={20} />
      <div>
        <strong>{props.title}</strong>
        <p>{props.children}</p>
      </div>
    </div>
  );
}
