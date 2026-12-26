"use client";

import { type ConvexReactClient, useConvex } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { ConvexError } from "convex/values";
import { type RefObject, useEffect, useRef, useState } from "react";
import {
  type Command,
  type Event,
  open,
  step,
  view,
  type WatchState,
} from "@/lib/required-video";
import { api } from "../../../convex/_generated/api";

type Task = FunctionArgs<typeof api.onboardingVideos.get>;

const TICK_MS = 250;

const MEDIA_EVENTS =
  "abort canplay canplaythrough durationchange emptied ended error loadeddata loadedmetadata loadstart pause play playing progress ratechange seeked seeking stalled suspend timeupdate volumechange waiting".split(
    " ",
  );

const NOTHING = {
  /** Null until the server answered. */
  phase: null as ReturnType<typeof view>["phase"] | null,
  paused: true,
  /** The file didn't load. */
  broken: false,
};

type Shown = typeof NOTHING;

/** Connects a video element to the rules (src/lib/required-video.ts) and the
 * server. The state lives here and not in React, so that nothing is judged
 * against an older render. */
function drive(
  video: HTMLVideoElement,
  convex: ConvexReactClient,
  task: Task,
  tell: (shown: Shown) => void,
) {
  let state: WatchState | null = null;
  /** The first answer was a no, as it is for a task that is finished. */
  let closed = false;
  let broken = !!video.error;
  let away = document.hidden;
  let soon: ReturnType<typeof setTimeout> | undefined;
  const listening = new AbortController();
  const { signal } = listening;

  /** The place first: what is played can only be ahead of it then. */
  const look = () => ({
    atMs: video.currentTime * 1000,
    played: Array.from(
      { length: video.played.length },
      (_, i) =>
        [video.played.start(i) * 1000, video.played.end(i) * 1000] as const,
    ),
    paused: video.paused,
    seeking: video.seeking,
    ended: video.ended,
    rate: video.playbackRate,
  });

  function show() {
    const unopened = closed ? "closed" : null;
    const phase = state ? view(state, performance.now()).phase : unopened;
    tell({ phase, paused: video.paused, broken });
  }

  function send(event: Event) {
    if (signal.aborted) return;
    if (state) {
      const next = step(state, event, performance.now());
      state = next.state;
      for (const command of next.commands) carryOut(command);
    }
    show();
  }

  function carryOut(command: Command) {
    if (command.do === "seek") video.currentTime = command.toMs / 1000;
    else if (command.do === "load") video.load();
    else if (command.do === "pause") video.pause();
    else if (command.do === "normalSpeed") video.playbackRate = 1;
    else if (command.do === "start") {
      const { call } = command;
      wait(call, convex.mutation(api.onboardingVideos.start, task), (answer) =>
        send({ type: "started", call, answer }),
      );
    } else {
      const { do: _, call, ...report } = command;
      wait(
        call,
        convex.mutation(api.onboardingVideos.report, { ...task, ...report }),
        (answer) => send({ type: "reported", call, answer }),
      );
    }
  }

  const wait = <A>(call: number, sent: Promise<A>, done: (answer: A) => void) =>
    void sent.then(done, (error: unknown) =>
      send({ type: "failed", call, refused: error instanceof ConvexError }),
    );

  /** Nothing counts before the server answered, so nothing plays. */
  const tooEarly = () => !state && !closed;

  const tick = () => send({ type: "tick", ...look() });

  function hide() {
    send({ type: "video", ...look() });
    send({ type: "hidden" });
    // The rules leave a finished one alone.
    video.pause();
  }

  function afterEvent() {
    soon = undefined;
    if (tooEarly()) video.pause();
    if (away && !video.paused) hide();
    else send({ type: "video", ...look() });
  }

  const watch = convex.watchQuery(api.onboardingVideos.get, task);
  function hear() {
    let answer: ReturnType<typeof watch.localQueryResult>;
    try {
      answer = watch.localQueryResult();
    } catch (error) {
      const refused = error instanceof ConvexError;
      closed = refused;
      return send({ type: "failed", call: null, refused });
    }
    if (!answer) return;
    if (state) return send({ type: "got", answer });
    state = open(answer, performance.now());
    if (video.readyState > 0) send({ type: "loaded" });
    else show();
  }

  function onMedia({ type }: { type: string }) {
    if (type === "loadedmetadata") {
      broken = false;
      send({ type: "loaded" });
    }
    if (type === "error") {
      broken = true;
      // It would still say that it plays.
      video.pause();
    }
    soon ??= setTimeout(afterEvent);
  }
  function onPage() {
    away = document.hidden;
    if (away) hide();
    else tick();
  }
  function onLeave() {
    away = true;
    hide();
  }
  for (const name of MEDIA_EVENTS) {
    video.addEventListener(name, onMedia, { signal });
  }
  document.addEventListener("visibilitychange", onPage, { signal });
  window.addEventListener("pageshow", onPage, { signal });
  window.addEventListener("pagehide", onLeave, { signal });
  const ticking = setInterval(tick, TICK_MS);
  const unwatch = watch.onUpdate(hear);
  // An answer that is already here is no update.
  hear();

  return {
    /** Only from the person's own press. What stops it, the next look tells. */
    play() {
      // Without a file it would say that it plays.
      if (tooEarly() || !video.src || video.error) return;
      video.play().catch(() => {});
    },
    pause: () => video.pause(),
    /** After an error. The person presses play again. */
    async loadAgain(renew: () => Promise<void>) {
      broken = false;
      show();
      await renew();
      if (!signal.aborted) video.load();
    },
    stop() {
      hide();
      listening.abort();
      clearInterval(ticking);
      clearTimeout(soon);
      unwatch();
    },
  };
}

const same = (a: Shown, b: Shown) =>
  a.phase === b.phase && a.paused === b.paused && a.broken === b.broken;

/** What to show for a required video, and what somebody can do with it. */
export function useRequiredVideo(
  video: RefObject<HTMLVideoElement | null>,
  { token, assignmentId }: Task,
) {
  const convex = useConvex();
  const [shown, setShown] = useState(NOTHING);
  const player = useRef<ReturnType<typeof drive>>(null);
  useEffect(() => {
    if (!video.current) return;
    const driving = drive(
      video.current,
      convex,
      { token, assignmentId },
      (next) => setShown((now) => (same(now, next) ? now : next)),
    );
    player.current = driving;
    return driving.stop;
  }, [video, convex, token, assignmentId]);
  return { shown, player };
}
