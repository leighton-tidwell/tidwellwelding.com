"use client";

import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button, Icon, type IconName } from "@/components/ds";
import type { Id } from "../../../convex/_generated/dataModel";
import { cannotFocus, keepFocusInView, useFailureInView } from "./focus";
import { Note } from "./note";
import { ErrorState } from "./shell";
import { LEAD_MS, useRequiredVideo } from "./use-required-video";

const BACK_MS = 10_000;
/** "Trying again…" can be read, also when it fails at once. */
const TRYING_MS = 700;
/** How long the first answers may take before it says that something is wrong. */
const LATE_MS = 10_000;

type Props = {
  token: string;
  assignmentId: Id<"onboardingAssignments">;
  title: string;
  /** Addresses, each undefined when there is none (yet). */
  files: { video?: string; cover?: string };
  /** The measured length, only for a task that is finished. For an open one the
   * page may have a length that nobody measured. */
  finishedSeconds?: number | null;
  /** Asks again for access to the files, and resolves to whether it got it. */
  renew: () => Promise<boolean>;
  /** Whether that failed the last time. */
  failed?: boolean;
  /** "Start video" was pressed just before the player came on the page. */
  pressed?: boolean;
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

function Player(props: Props) {
  const { token, assignmentId, title, files, renew } = props;
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const { shown, player } = useRequiredVideo(
    video,
    { token, assignmentId },
    props.finishedSeconds ?? null,
  );
  /** Seconds, while the slider is held. */
  const [held, setHeld] = useState<number | null>(null);
  const [trying, setTrying] = useState(false);
  useEffect(() => {
    if (!trying) return;
    const read = setTimeout(() => setTrying(false), TRYING_MS);
    return () => clearTimeout(read);
  }, [trying]);
  /** A finger is on the slider, and may still scroll the page. */
  const unsure = useRef(false);
  const { phase, paused, blocked, furthestMs, watchedMs, lengthMs } = shown;
  const toStart = phase === "ready" || (!phase && !props.finishedSeconds);
  const unanswered = !phase || !files.video;
  const waiting = unanswered || shown.fileComes;
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting || shown.renewing) return;
    const timer = setTimeout(() => setLate(true), LATE_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [waiting, shown.renewing]);
  const missing =
    (late && waiting) || (!files.video && (props.failed || shown.renewed));
  const broken = shown.broken ?? (missing && !shown.renewing ? "load" : null);
  const unready = unanswered || !!broken || shown.renewing;
  const settled = broken && broken !== "unsure";
  const done = phase === "finished" || !!props.finishedSeconds;
  const over = phase === "finished" || phase === "closed";
  /** Somebody can watch a finished one again. Any other that is over only says
   * so. */
  const canWatch = done || !over;
  /** Until everything has come, or it is known that it doesn't. */
  const loadsAgain =
    canWatch && (shown.renewing || (shown.renewed && !settled));
  /** Nobody can press Play then: the server still has to answer. */
  const ending = phase === "ending" && !shown.short;
  /** A message shows under the video. Before Start, it takes the points' place. */
  const says =
    trying ||
    loadsAgain ||
    over ||
    (!broken && (ending || shown.stopped || shown.short || blocked));
  const showsBroken = settled && !trying && canWatch;
  const showsStopped = says && !trying && !loadsAgain && !over && !ending;
  /** Both are under the video, which can fill the screen by itself. */
  const failure = useFailureInView<HTMLDivElement>(
    (showsBroken ? broken : showsStopped && shown.stopped) || "",
  );
  const showsLeft =
    shown.measured &&
    !toStart &&
    !over &&
    !shown.stopped &&
    !shown.short &&
    // Else it would push the message about the file down.
    !broken &&
    !loadsAgain;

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
      let to = 0;
      let from = { x: 0, y: 0 };
      /** Pulled as far as it goes. That point moves on while the video plays. */
      let toEnd = false;
      const letGo = () => {
        if (goes) player.current?.moveTo(toEnd ? Infinity : to * 1000);
        goes = false;
        unsure.current = false;
        setHeld(null);
      };
      /** Past the dot's place at the end. The slider is half a dot longer than
       * the watched part on both sides. */
      const isPast = (x: number) => {
        const { left, right } = input.getBoundingClientRect();
        const line = input.parentElement?.getBoundingClientRect();
        return x > right - ((line?.left ?? left) - left);
      };
      input.onpointerdown = ({ pointerType, clientX: x, clientY: y }) => {
        from = { x, y };
        goes = false;
        toEnd = false;
        unsure.current = pointerType === "touch";
      };
      input.oninput = () => {
        goes = true;
        to = Number(input.value);
        toEnd = to >= Number(input.max);
      };
      input.onpointermove = ({ clientX: x, clientY: y }) => {
        // No `input` comes when the dot is at the end already.
        toEnd = isPast(x);
        const sideways = Math.abs(x - from.x) > Math.abs(y - from.y);
        if (!unsure.current || !sideways) return;
        unsure.current = false;
        if (goes) setHeld(to);
      };
      // Once, when it is let go. React's onChange also comes while it is held.
      input.onchange = letGo;
      // Before `change`, which doesn't come when it is let go where it was.
      input.onpointerup = ({ clientX }) => {
        if (toEnd || isPast(clientX)) {
          player.current?.notYet();
          if (player.current?.atFurthest()) goes = false;
        }
        // Not shown yet, so for the browser it never moved.
        if (unsure.current) letGo();
        setTimeout(() => setHeld(null));
      };
      // The finger scrolls the page.
      input.onpointercancel = () => {
        goes = false;
        letGo();
      };
      // It can go while it is held.
      return () => setHeld(null);
    },
    [player],
  );

  /** Its button goes away, so the focus moves first. Also goes on after it
   * stopped. */
  const start = () => {
    if (unready) return;
    playButton.current?.focus();
    player.current?.play();
  };
  /** The press that brought the player here. Its button is gone. */
  const pressed = useRef(props.pressed);
  useEffect(() => {
    if (!pressed.current) return;
    if (cannotFocus(document.activeElement)) playButton.current?.focus();
    if (unready) return;
    pressed.current = false;
    // Only while the browser still counts it as a press. Else they press again.
    if (navigator.userActivation?.isActive) player.current?.play();
  }, [unready, player]);
  /** A message can go while the focus is on its button, or on itself: then what
   * it took the focus from gets it back. */
  const message = useCallback(
    (box: HTMLDivElement) => {
      failure.current = box;
      let from: EventTarget | null = null;
      box.onfocus = ({ relatedTarget }) => {
        // None after a look at another window. Its own button goes with it.
        if (relatedTarget && !box.contains(relatedTarget as Node))
          from = relatedTarget;
      };
      return () => {
        failure.current = null;
        const at = document.activeElement;
        if (!box.contains(at)) return;
        // Once the message is off the page: what had the focus can go with it,
        // and the page gets shorter. Safari doesn't scroll to it by itself then.
        queueMicrotask(() => {
          if (!cannotFocus(document.activeElement)) return;
          const back =
            at === box && from instanceof HTMLElement && !cannotFocus(from)
              ? from
              : playButton.current;
          back?.focus({ preventScroll: true });
          keepFocusInView();
        });
      };
    },
    [failure],
  );
  const goOn = () => {
    // It can fail at once, and then the same message is back.
    if (shown.stopped === "lost" && !unready) setTrying(true);
    start();
  };
  const tryAgain = () => {
    pressed.current = false;
    setTrying(true);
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
      className="adm-split adm-split--alone adm-required-video"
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
            {toStart && <StartOnPicture unready={unready} onClick={start} />}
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
                  onChange={({ target }) => {
                    if (!unsure.current) setHeld(Number(target.value));
                  }}
                />
              )}
            </div>
            <div className="ob-player__controls">
              <button
                type="button"
                className="ob-player__button"
                ref={playButton}
                aria-disabled={unready || ending}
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
            {/* Keeps the room for a short message, so nothing moves when one comes. */}
            <div className="ob-player__room" aria-hidden="true">
              <Blocked />
            </div>
            <div role="status">
              {!says ? null : trying || loadsAgain ? (
                <Note icon="clock" title="Trying again…" />
              ) : over ? (
                <Over done={done} refusal={shown.refusal} />
              ) : ending ? (
                <Ending {...shown} />
              ) : shown.stopped ? (
                <div ref={message}>
                  <Stopped {...shown} unready={unready} onGoOn={goOn} />
                </div>
              ) : shown.short ? (
                <Note icon="circle-alert" title="This video ends too early.">
                  <p>It can't be marked done yet. Need help? Ask the office.</p>
                </Note>
              ) : (
                <Blocked />
              )}
            </div>
          </div>
          {toStart && (
            <>
              <Points hidden={!!says} />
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
        {showsBroken && (
          <div ref={message}>
            {broken === "load" ? (
              <ErrorState title="This video didn't load." onRetry={tryAgain}>
                Check the connection, then try again.
              </ErrorState>
            ) : (
              <ErrorState title="This video can't be played.">
                Need help? Ask the office.
              </ErrorState>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export const StartOnPicture = (props: {
  unready: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    className="ob-player__button ob-player__start"
    aria-label="Start video"
    aria-disabled={props.unready}
    onClick={props.onClick}
  >
    <Icon name="play" size={28} />
  </button>
);

export const Points = ({ hidden = false }) => (
  <ul
    className="ob-player__points"
    style={{ visibility: hidden ? "hidden" : undefined }}
  >
    {POINTS.map(([icon, text]) => (
      <li key={text}>
        <Icon name={icon} size={20} />
        {text}
      </li>
    ))}
  </ul>
);

const Blocked = () => (
  <Note icon="clock" title="You can't jump ahead the first time.">
    <p>Once you've watched it all, you can move around freely.</p>
  </Note>
);

/** The server is a little behind the picture. */
const Ending = ({ almost }: { almost: boolean }) =>
  almost ? (
    <Note icon="clock" title="Almost there.">
      <p>
        This can take a while. Keep this page open. If you start another video
        first, this one isn't done yet.
      </p>
    </Note>
  ) : (
    <Note icon="clock" title="Checking…" />
  );

const Over = (props: { done: boolean; refusal: string | null }) =>
  props.done ? (
    <Note icon="circle-check" title="Done. This one is finished.">
      <p>You can watch it again any time.</p>
    </Note>
  ) : props.refusal ? (
    <Note icon="circle-alert" title={props.refusal}>
      <p>This video isn't saving your time.</p>
    </Note>
  ) : (
    <Note icon="circle-check" title="This task no longer has to be done." />
  );

/** Nothing is saved any more, so it doesn't play on until somebody says so. */
function Stopped(props: {
  stopped: "elsewhere" | "lost" | null;
  offline: boolean;
  savedMs: number;
  unready: boolean;
  onGoOn: () => void;
}) {
  const elsewhere = props.stopped === "elsewhere" && !props.offline;
  const saved = Math.floor((props.savedMs + LEAD_MS) / 1000);
  const place = elsewhere
    ? "Your place is kept."
    : `Your place is kept at ${clock(saved)}.`;
  const kept = saved > 0 ? place : "Nothing is saved yet.";
  return (
    <Note
      icon="circle-alert"
      title={
        elsewhere
          ? "Another video or window is playing."
          : props.offline
            ? "You're offline."
            : "We didn't get an answer."
      }
    >
      <p>This video stopped saving your time.</p>
      <p>
        {elsewhere
          ? `Only one required video counts at a time. ${kept}`
          : `${kept} Check the connection, then try again.`}
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="ob-note__button"
        ariaDisabled={props.unready}
        onClick={props.onGoOn}
      >
        {elsewhere ? "Watch it here" : "Try again"}
      </Button>
    </Note>
  );
}
