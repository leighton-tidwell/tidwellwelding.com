"use client";

import { type ConvexReactClient, useConvex } from "convex/react";
import { type FunctionArgs, getFunctionName } from "convex/server";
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
import { failureText } from "./failure-text";

type Task = FunctionArgs<typeof api.onboardingVideos.get>;
type Report = FunctionArgs<typeof api.onboardingVideos.report>;

const TICK_MS = 250;
/** How long "Try again" waits for new access to the files. */
const RENEW_WAIT_MS = 10_000;
/** How long an answer about the file may take, once it didn't load. */
const WHY_WAIT_MS = 5_000;
const BLOCKED_FOR_MS = 5_000;
/** How long the next move waits for one that doesn't get there. */
const MOVE_WAIT_MS = 3_000;
/** How long the next move waits after one that ended. */
const REST_MS = 250;
/** "Checking…" is enough until here. */
const CHECKING_MS = 2_000;
/** What the server says of a task that is finished, or closed by somebody. */
const NOT_OPEN = "That task is not open for you.";
/** The rules go on this far before the furthest point too, or half a second
 * after other controls. */
export const LEAD_MS = 250;
/** A move of the page lands no further off than this. */
const LANDS_OFF_MS = 250;

const MEDIA_EVENTS =
  "abort canplay canplaythrough durationchange emptied ended error loadeddata loadedmetadata loadstart pause play playing progress ratechange seeked seeking stalled suspend timeupdate volumechange waiting".split(
    " ",
  );

const NOTHING = {
  /** Null until the server answered. */
  phase: null as ReturnType<typeof view>["phase"] | null,
  paused: true,
  /** "load": the file didn't load, or the server's first answer was a fault.
   * "file": it can't be played, however often somebody tries. "unsure" until
   * it is known which. */
  broken: null as "unsure" | "load" | "file" | null,
  /** After "Try again", until the page has asked for new access to the files,
   * asking failed, or 10 seconds passed. */
  renewing: false,
  /** "Try again" is over, and the file or the server's answer isn't here yet. */
  renewed: false,
  fileComes: false,
  /** Why nothing is saved any more, until the server answers a new start. */
  stopped: null as "elsewhere" | "lost" | null,
  offline: false,
  /** The server's own words when it said no, and not because the task is no
   * longer open. */
  refusal: null as string | null,
  /** "You can't jump ahead the first time." */
  blocked: false,
  /** At the end, and the server takes a while to say that it is finished. */
  almost: false,
  /** At the end of a file that is more than about a second (a tenth of a video
   * under 10 seconds) shorter than the server measured. */
  short: false,
  atMs: 0,
  /** How far somebody can move around. */
  furthestMs: 0,
  /** How much was watched. Null while it isn't known, as for one that was
   * closed before the page opened. */
  watchedMs: null as number | null,
  /** From where it goes on after it stopped. */
  savedMs: 0,
  /** 0 while it isn't known. */
  lengthMs: 0,
  /** Whether the server knows the length. Without it, it can't be finished. */
  measured: false,
};

type Shown = typeof NOTHING;

/** The rules leave these alone, so somebody can move around freely. */
const isFree = (phase: Shown["phase"]) =>
  phase === "finished" || phase === "closed";

const lengthOf = (played: (readonly [number, number])[]) =>
  played.reduce((sum, [from, to]) => sum + to - from, 0);

/** The page is going, and its open connection goes with it, together with what
 * is on the way. The browser still finishes this request after the page. */
const sendWhileLeaving = ({ url }: ConvexReactClient, report: Report) =>
  void fetch(`${url}/api/mutation`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      path: getFunctionName(api.onboardingVideos.report),
      args: report,
      format: "json",
    }),
    keepalive: true,
  }).catch(() => {});

/** Connects a video element to the rules (src/lib/required-video.ts) and the
 * server. The state lives here and not in React, so that nothing is judged
 * against an older render. */
function drive(
  video: HTMLVideoElement,
  convex: ConvexReactClient,
  task: Task,
  finishedMs: () => number | null,
  tell: (shown: Shown) => void,
) {
  let state: WatchState | null = null;
  /** The first answer was a no, as it is for a task that is finished. */
  let closed = false;
  /** The first answer was a fault. It isn't asked again by itself. */
  let unknown = false;
  let refusal: string | null = null;
  let broken: Shown["broken"] = video.error ? "load" : null;
  /** "Try again" got new access and loads the file, which isn't here yet. */
  let retried = false;
  let renewing = false;
  let renewed = false;
  let stopped: Shown["stopped"] = null;
  /** The report that has no answer yet. */
  let unanswered: Report | null = null;
  let away = document.hidden;
  /** It began to play while away. */
  let unseen = false;
  /** Asked to go on past the furthest point. */
  let askedAt = -Infinity;
  /** The video was moved then, and isn't ready for the next move yet. */
  let movedAt: number | null = null;
  /** Where it goes after that. */
  let nextMs: number | null = null;
  /** Runs from when the last move ended. */
  let resting: ReturnType<typeof setTimeout> | undefined;
  /** The last place the page itself moved it to, in the file it has now. */
  let ownMs: number | null = null;
  /** When it did, until the first "seeking" after that. */
  let placedAt: number | null = null;
  /** A look that isn't given to the rules yet. */
  let reading: ReturnType<typeof setTimeout> | undefined;
  let soon: ReturnType<typeof setTimeout> | undefined;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const listening = new AbortController();
  const { signal } = listening;
  const leaving = new AbortController();

  /** 0 while it isn't known. */
  const fileMs = () =>
    Number.isFinite(video.duration) ? video.duration * 1000 : 0;

  /** Not while the browser puts it off until somebody presses play. */
  const fileComes = () =>
    !video.readyState && !video.error && video.networkState !== 1;

  /** The measured length. For a task that was finished before, the server gives
   * it to the page and not here. The rules never hear of that one. */
  const measuredMs = () =>
    state ? state.lengthMs : closed ? finishedMs() : null;

  /** By the place: "ended" and its pause can come too early, too late or not at
   * all. A browser can say a place a hair before the one it was given. */
  const isEnd = (atMs: number) =>
    atMs + 1 >= Math.min(fileMs() || Infinity, measuredMs() ?? Infinity);
  const atEnd = () => isEnd(video.currentTime * 1000);
  /** After the rules: they bring a jump to the end back, and it plays on. */
  function stopAtEnd() {
    if (!video.paused && nextMs === null && atEnd()) video.pause();
  }

  /** Nothing while no file is loaded. */
  const played = () =>
    Array.from(
      { length: video.readyState ? video.played.length : 0 },
      (_, i) =>
        [video.played.start(i) * 1000, video.played.end(i) * 1000] as const,
    );

  /** Whether it is where the page last moved it to. */
  const isOwnPlace = () =>
    ownMs !== null &&
    Math.abs(video.currentTime * 1000 - ownMs) <= LANDS_OFF_MS;

  /** Whether it can have played on to here from there since: on a page that was
   * busy, "seeking" is told that late. */
  const isLate = () => {
    if (ownMs === null || placedAt === null) return false;
    const onMs = video.currentTime * 1000 - ownMs;
    return onMs >= 0 && onMs <= performance.now() - placedAt + LANDS_OFF_MS;
  };

  /** The place first: what is played can only be ahead of it then. */
  function look() {
    const atMs = video.currentTime * 1000;
    return {
      atMs,
      played: played(),
      paused: video.paused,
      seeking: video.seeking,
      strayed: video.seeking && !isOwnPlace(),
      pending: nextMs !== null || !video.readyState,
      ended: video.ended || isEnd(atMs),
      rate: video.playbackRate,
    };
  }

  function current(): Shown {
    const now = performance.now();
    const rules = state && view(state, now);
    const phase = rules?.phase ?? (closed ? "closed" : null);
    const free = isFree(phase);
    const lengthMs = measuredMs() ?? fileMs();
    const furthestMs = rules?.furthestMs ?? 0;
    const measured = !!rules?.lengthMs;
    return {
      phase,
      paused: video.paused,
      broken: renewing ? null : (broken ?? (unknown && !state ? "load" : null)),
      renewing,
      renewed,
      fileComes: fileComes(),
      stopped,
      offline: !navigator.onLine,
      refusal: phase === "closed" ? refusal : null,
      blocked: !free && (!!rules?.blocked || now - askedAt < BLOCKED_FOR_MS),
      almost: now - (state?.endSince ?? now) >= CHECKING_MS,
      short:
        measured &&
        fileMs() > 0 &&
        // The server still finishes a file that is up to a second too short,
        // or up to a tenth for one under 10 seconds.
        lengthMs - fileMs() > Math.min(1000, lengthMs / 10) &&
        isEnd(state?.atMs ?? 0),
      atMs: nextMs ?? (state && !free ? state.atMs : video.currentTime * 1000),
      furthestMs: free ? lengthMs : furthestMs,
      watchedMs: phase === "finished" ? lengthMs : rules && furthestMs,
      savedMs: rules?.savedMs ?? 0,
      lengthMs,
      measured,
    };
  }
  const show = () => {
    renewed &&= tooEarly() || fileComes() || broken === "unsure";
    tell(current());
  };

  function send(event: Event, now = performance.now()) {
    if (signal.aborted) return;
    if (state) {
      const next = step(state, event, now);
      state = next.state;
      for (const command of next.commands) carryOut(command);
      const { phase, play } = state;
      if (phase === "elsewhere" || phase === "lost") stopped = phase;
      else if (play !== null) stopped = null;
      if (state.playOn) video.play().catch(() => {});
    }
    show();
  }

  /** Looks now, and gives it to the rules after the events that already wait.
   * Something newer takes its place. */
  function count(type: "video" | "tick") {
    drop();
    const now = performance.now();
    const seen = look();
    const loaded = video.readyState > 0;
    reading = setTimeout(() => {
      reading = undefined;
      if (loaded && !video.readyState) return;
      if (lengthOf(played()) < lengthOf(seen.played) - 1) return;
      send({ type, ...seen }, now);
      stopAtEnd();
    });
  }
  function drop() {
    clearTimeout(reading);
    reading = undefined;
  }

  /** The video moves once per step. A move that comes before the last one ended,
   * or right after, waits. One to where it already is isn't made. Play's move
   * back to the start does not wait. */
  function go(toMs: number) {
    if (movedAt !== null) {
      nextMs = toMs;
      return;
    }
    if (Math.abs(video.currentTime * 1000 - toMs) < 1) {
      // It is still on its way there, so the next one waits for it too.
      if (video.seeking) movedAt = performance.now();
      return;
    }
    // Without a file it only remembers the place.
    if (video.readyState > 0) movedAt = performance.now();
    place(toMs);
  }
  function place(toMs: number) {
    drop();
    ownMs = toMs;
    placedAt = performance.now();
    video.currentTime = toMs / 1000;
  }
  /** Before the look of a tick or after an event, and not on "seeked": that one
   * can stay away. */
  function goOn() {
    if (movedAt === null || resting) return;
    if (!video.seeking) resting = setTimeout(goNext, REST_MS);
    else if (nextMs !== null && performance.now() - movedAt >= MOVE_WAIT_MS) {
      goNext();
    }
  }
  function goNext() {
    const toMs = nextMs;
    forgetMoves();
    if (toMs !== null) go(toMs);
  }
  function forgetMoves() {
    clearTimeout(resting);
    resting = undefined;
    movedAt = null;
    nextMs = null;
  }

  function carryOut(command: Command) {
    if (command.do === "seek") {
      if (command.atOnce) forgetMoves();
      go(command.toMs);
    } else if (command.do === "load") video.load();
    else if (command.do === "pause") video.pause();
    else if (command.do === "normalSpeed") video.playbackRate = 1;
    else if (command.do === "start") {
      const { call } = command;
      wait(call, convex.mutation(api.onboardingVideos.start, task), (answer) =>
        send({ type: "started", call, answer }),
      );
    } else {
      const { do: _, call, ...rest } = command;
      const report = { ...task, ...rest };
      unanswered = report;
      const sent = convex
        .mutation(api.onboardingVideos.report, report)
        .finally(() => {
          if (unanswered === report) unanswered = null;
          if (signal.aborted && !unanswered) leaving.abort();
        });
      wait(call, sent, (answer) => send({ type: "reported", call, answer }));
    }
  }

  const wait = <A>(call: number, sent: Promise<A>, done: (answer: A) => void) =>
    void sent.then(done, (error: unknown) => fail(call, error));

  function fail(call: number | null, error: unknown) {
    const refused = error instanceof ConvexError;
    if (refused) refusal = error.data === NOT_OPEN ? null : failureText(error);
    send({ type: "failed", call, refused });
  }

  /** Nothing counts before the server answered, so nothing plays. */
  const tooEarly = () => !state && !closed;

  const tick = () => {
    goOn();
    count("tick");
  };

  function hide() {
    drop();
    send({ type: "hidden" });
    // The rules leave a finished one alone.
    video.pause();
  }

  function afterEvent() {
    soon = undefined;
    goOn();
    // Before the rules look.
    if (tooEarly()) video.pause();
    if (unseen) hide();
    else count("video");
    unseen = false;
  }

  const watch = convex.watchQuery(api.onboardingVideos.get, task);
  function hear() {
    let answer: ReturnType<typeof watch.localQueryResult>;
    try {
      answer = watch.localQueryResult();
    } catch (error) {
      closed = error instanceof ConvexError;
      unknown = !closed;
      return fail(null, error);
    }
    if (!answer) return;
    if (state && state.phase !== "closed") {
      return send({ type: "got", answer });
    }
    if (state || closed) {
      // Open again after a no, so it counts from the saved place. What played
      // freely until now doesn't, and the person presses play again.
      video.pause();
      forgetMoves();
      drop();
      closed = false;
      refusal = null;
      stopped = null;
    }
    state = open(answer, performance.now());
    if (video.readyState > 0) send({ type: "loaded" });
    else show();
  }

  /** The connection or the server may only have failed for a moment, and the
   * access can have run out. "Try again" settles both. After that, the error
   * still doesn't tell a lost connection from a file that is wrong, so this
   * asks for one byte of it. A fault of the server can be over in a moment. */
  async function findWhy() {
    const { error, src } = video;
    broken = retried ? "unsure" : "load";
    if (!retried) return;
    // Chromium says just before the error that it stopped loading, which ends the
    // sign that it tries. It still does, until the answer is here.
    renewed = true;
    const answer = await fetch(src, {
      headers: { Range: "bytes=0-0" },
      cache: "no-store",
      signal: AbortSignal.timeout(WHY_WAIT_MS),
    }).catch(() => null);
    answer?.body?.cancel().catch(() => {});
    // It has loaded by now, or failed again.
    if (signal.aborted || video.error !== error) return;
    broken = answer && answer.status < 500 ? "file" : "load";
    show();
  }

  /** Other controls than the page's were used, such as the phone's own, or the
   * speed changed. */
  function outside(toMs?: number, late = false) {
    drop();
    // The page's next move waits for this one too, but not the step back.
    if (toMs !== undefined) {
      clearTimeout(resting);
      resting = undefined;
      movedAt = performance.now();
    }
    send({ type: "outside", toMs, late, ended: video.ended });
  }

  function onMedia({ type }: { type: string }) {
    if (type === "loadedmetadata") {
      broken = null;
      retried = false;
      send({ type: "loaded" });
    }
    if (type === "error") {
      void findWhy();
      // It would still say that it plays.
      video.pause();
    }
    // A file that loads again begins at its own place.
    if (type === "emptied") {
      forgetMoves();
      ownMs = null;
      placedAt = null;
    }
    if (type === "ratechange") outside();
    if (type === "seeking") {
      const late = isLate();
      placedAt = null;
      if (!isOwnPlace()) outside(video.currentTime * 1000, late);
    }
    // Nobody sees it, so it must not start here and end what plays in another
    // tab. At once: a hidden page can wait long for its timers.
    if (away && !video.paused) {
      unseen = true;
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
    // The same one again, number and all: the server counts it once.
    if (unanswered) sendWhileLeaving(convex, unanswered);
    if (signal.aborted) leaving.abort();
  }
  for (const name of MEDIA_EVENTS) {
    video.addEventListener(name, onMedia, { signal });
  }
  document.addEventListener("visibilitychange", onPage, { signal });
  window.addEventListener("pageshow", onPage, { signal });
  window.addEventListener("pagehide", onLeave, { signal: leaving.signal });
  const ticking = setInterval(tick, TICK_MS);
  let unwatch = watch.onUpdate(hear);
  // Nothing is known yet, whoever watched here before. An answer that is
  // already here is no update.
  show();
  hear();

  const placeMs = () => nextMs ?? video.currentTime * 1000;

  const noVideo = () => tooEarly() || broken || renewing || !video.readyState;

  /** Only to what was watched, so the rules never have to bring it back. */
  function moveTo(toMs: number) {
    if (noVideo()) return;
    const { phase, furthestMs } = current();
    const lastMs = furthestMs - (isFree(phase) ? 0 : LEAD_MS);
    const atMs = Math.floor(Math.max(0, Math.min(toMs, lastMs)));
    go(atMs);
    // The rules hear of it in a moment.
    tell({ ...current(), atMs });
  }
  /** The video plays on where it is. */
  function notYet() {
    if (noVideo()) return;
    askedAt = performance.now();
    show();
  }

  /** At the furthest point, or up to half a second before it. */
  const atFurthest = () => placeMs() >= current().furthestMs - 2 * LEAD_MS;

  return {
    moveTo,
    notYet,
    atFurthest,
    moveBy(byMs: number) {
      const toMs = placeMs() + byMs;
      if (toMs > current().furthestMs) notYet();
      if (byMs < 0 || !atFurthest()) moveTo(toMs);
    },
    /** Only from the person's own press. What stops it, the next look tells. */
    play() {
      // Without a file it would say that it plays.
      if (tooEarly() || renewing || !video.src || video.error) return;
      const { phase, measured, short } = current();
      if (phase === "elsewhere" || phase === "lost") {
        // The call would wait, and go out long after this press.
        if (!navigator.onLine) return;
        // Loads the file anew, and goes on from the saved place.
        send({ type: "again" });
      } else if (phase === "ending" || isEnd(placeMs())) {
        // The place stays while the page waits for the server.
        const waits = phase === "ending" || phase === "playing";
        if (measured && waits && !short) return;
        forgetMoves();
        place(0);
      } else if (nextMs !== null && video.ended && isFree(phase)) {
        // The browser would show the start until that move.
        goNext();
      }
      video.play().catch(() => {});
    },
    pause: () => video.pause(),
    /** After an error. The person presses play again. */
    async loadAgain(renew: () => Promise<boolean>) {
      const hung = fileComes();
      renewing = true;
      show();
      if (unknown && !state) {
        // Asks the server anew.
        unknown = false;
        unwatch();
        unwatch = watch.onUpdate(hear);
      }
      const longEnough = new Promise<false>((done) => {
        waiting = setTimeout(done, RENEW_WAIT_MS, false);
      });
      // Also when `renew` itself throws.
      const asked = Promise.resolve().then(renew);
      const answered = await Promise.race([asked, longEnough]).catch(
        () => false,
      );
      clearTimeout(waiting);
      if (signal.aborted) return;
      retried = answered && !video.readyState;
      renewing = false;
      // The browser may be loading a new address by now. Without one it loads
      // too: the old one may still work, and if not, the error brings the
      // message back.
      broken = null;
      if (video.error || (hung && fileComes())) video.load();
      renewed = true;
      show();
    },
    stop() {
      hide();
      listening.abort();
      // The last report may still be on its way when the tab closes.
      if (!unanswered) leaving.abort();
      clearInterval(ticking);
      clearTimeout(soon);
      clearTimeout(waiting);
      forgetMoves();
      unwatch();
    },
  };
}

const same = (a: Shown, b: Shown) =>
  (Object.keys(a) as (keyof Shown)[]).every((key) => a[key] === b[key]);

/** What to show for a required video, and what somebody can do with it. */
export function useRequiredVideo(
  video: RefObject<HTMLVideoElement | null>,
  { token, assignmentId }: Task,
  finishedSeconds: number | null,
) {
  const convex = useConvex();
  const [shown, setShown] = useState(NOTHING);
  const player = useRef<ReturnType<typeof drive>>(null);
  // Not a new player when the task is finished while this one plays.
  const finished = useRef(finishedSeconds);
  useEffect(() => {
    finished.current = finishedSeconds;
  }, [finishedSeconds]);
  useEffect(() => {
    if (!video.current) return;
    const driving = drive(
      video.current,
      convex,
      { token, assignmentId },
      () => (finished.current ? finished.current * 1000 : null),
      (next) => setShown((now) => (same(now, next) ? now : next)),
    );
    player.current = driving;
    return driving.stop;
  }, [video, convex, token, assignmentId]);
  return { shown, player };
}
