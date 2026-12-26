/**
 * The rules of the player for a required video: what it does, and what it
 * tells the server (convex/onboardingVideos.ts). No screen and no timers.
 *
 * The page keeps the state, calls `step` with everything that happens and
 * carries out the commands that come back, at once and in order. `view` is what
 * to show. All places are milliseconds. `now` is a clock that never goes back,
 * such as `performance.now()`.
 *
 * These rules help an honest viewer. The server decides what counts.
 */
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";

type Server = typeof api.onboardingVideos;
type Got = FunctionReturnType<Server["get"]>;
type Started = FunctionReturnType<Server["start"]>;
type Reported = FunctionReturnType<Server["report"]>;

/** While playing, and while waiting at the end. */
const REPORT_EVERY_MS = 10_000;
const END_REPORT_EVERY_MS = 1_000;
/** How far past its limit the server still takes a place, as the limit. */
const AHEAD_ALLOWANCE_MS = 5_000;
/** A video's own clock runs a little unevenly, and its end is not exactly the
 * measured one. Never counted as watched before the time has gone by. */
const JITTER_MS = 1_000;
/** A browser may land this far from the place these rules sent it to. */
const LANDING_MS = 100;
const NO_ANSWER_MS = 30_000;
/** Ticks further apart than this mean the page was asleep. */
const ASLEEP_MS = 2_000;
const REPLAY_AFTER_MS = 10_000;
const BLOCKED_FOR_MS = 5_000;

export type Event =
  /** The file is ready to play. */
  | { type: "loaded" }
  /** After every event of the video element, read from the element then.
   * `seeking` is also true for the "seeking" event itself. */
  | {
      type: "video";
      atMs: number;
      paused: boolean;
      seeking: boolean;
      ended: boolean;
      rate: number;
    }
  /** About four times a second, also while paused. */
  | { type: "tick" }
  /** The page is being left, hidden or locked. */
  | { type: "hidden" }
  /** The person asked: "Try again" or "Watch it here". */
  | { type: "again" }
  /** Every new answer of `get`. */
  | { type: "got"; answer: Got }
  | { type: "started"; call: number; answer: Started }
  | { type: "reported"; call: number; answer: Reported }
  /** A call threw, or `get` did (`call: null`). `refused` when the server said
   * no (a ConvexError), and not when it could not be reached. */
  | { type: "failed"; call: number | null; refused: boolean };

type Video = Extract<Event, { type: "video" }>;

export type Command =
  | { do: "seek"; toMs: number }
  | { do: "pause" }
  | { do: "normalSpeed" }
  | { do: "start"; call: number }
  | ({ do: "report"; call: number } & Pick<
      FunctionArgs<Server["report"]>,
      "play" | "report" | "positionMs"
    >);

/** A place to report, and where a jump forward just before it went, or 0. Once
 * the server has that point too, all that came after it was played. */
type Place = { atMs: number; jumpedToMs: number };

type Call = {
  id: number;
  /** Null for a start. */
  place: Place | null;
  /** Whether it is a place that a jump left. */
  leave: boolean;
  noLength: boolean;
  waitedMs: number;
};

type Stop = "elsewhere" | "lost" | "closed";

/** Begins with the first answer of `get`. */
export const open = ({ furthestMs, lengthMs }: Got, now: number) => ({
  phase: "ready" as "ready" | "on" | "finished" | Stop,
  play: null as number | null,
  lengthMs,
  /** The furthest point: as the server has it, and as played here. */
  savedMs: furthestMs,
  reachedMs: furthestMs,
  atMs: furthestMs,
  paused: true,
  ended: false,
  seenAt: now,
  tickedAt: now,
  endSince: null as number | null,
  blockedAt: null as number | null,
  /** Sent somewhere by these rules, and not there yet. */
  sent: false,
  /** The one call whose answer counts. */
  call: null as Call | null,
  calls: 0,
  reports: 0,
  reportedAt: now,
  /** Still to report: the place a jump left, then where it is now. */
  leave: null as Place | null,
  due: false,
  jumpedToMs: 0,
  /** After "ahead": the furthest place to send, at once. */
  capMs: null as number | null,
  restarted: false,
});

export type WatchState = ReturnType<typeof open>;

const atEnd = ({ lengthMs, atMs, ended }: WatchState) =>
  lengthMs !== null && atMs >= lengthMs - (ended ? JITTER_MS : 0);

const placeOf = (s: WatchState) =>
  s.lengthMs !== null && atEnd(s) ? s.lengthMs : Math.min(s.atMs, s.reachedMs);

/** What to show. With no `lengthMs` the video can be watched, and not finished.
 * - "ending": at the end, waiting for the server. `replay` comes after 10
 *   seconds: how much is not counted, and where to play again from.
 * - "elsewhere": another tab, device or required video counts now.
 * - "lost": a call failed. `savedMs` is what is kept.
 * - "closed": the task is not open: finished before, or ended by somebody. */
export function view(s: WatchState, now: number) {
  const { phase, savedMs, lengthMs } = s;
  const waitedMs = s.endSince === null ? 0 : now - s.endSince;
  const on: "ending" | "paused" | "playing" = atEnd(s)
    ? "ending"
    : s.paused
      ? "paused"
      : "playing";
  return {
    phase: phase === "on" ? on : phase,
    /** "You can't jump ahead the first time." */
    blocked: s.blockedAt !== null && now - s.blockedAt < BLOCKED_FOR_MS,
    /** How far somebody can move around. */
    furthestMs: Math.min(s.reachedMs, lengthMs ?? Infinity),
    savedMs,
    lengthMs,
    replay:
      lengthMs !== null && waitedMs >= REPLAY_AFTER_MS
        ? { uncountedMs: lengthMs - savedMs, fromMs: savedMs }
        : null,
  };
}

export function step(
  before: WatchState,
  event: Event,
  now: number,
): { state: WatchState; commands: Command[] } {
  const s = { ...before };
  const commands: Command[] = [];
  // Whatever happened since: only this says finished.
  if (
    event.type === "reported" &&
    event.answer.state === "saved" &&
    event.answer.finished
  ) {
    adopt(s, event.answer);
    s.phase = "finished";
    s.call = null;
  }
  if (s.phase !== "finished" && s.phase !== "closed") {
    handle(s, event, now, commands);
    report(s, now, commands);
  }
  s.endSince = s.phase === "on" && atEnd(s) ? (s.endSince ?? now) : null;
  return { state: s, commands };
}

function handle(s: WatchState, event: Event, now: number, out: Command[]) {
  switch (event.type) {
    case "loaded":
      return seek(s, s.reachedMs, out);
    case "video":
      move(s, event, now, out);
      if (event.rate !== 1) out.push({ do: "normalSpeed" });
      // On a pause, and before playing on.
      if (event.paused !== s.paused) s.due = true;
      s.paused = event.paused;
      s.seenAt = now;
      if (event.paused || s.phase === "on") return;
      if (s.phase === "ready") return start(s, out);
      out.push({ do: "pause" });
      return;
    case "tick":
      if (s.call) {
        const gone = Math.min(now - s.tickedAt, ASLEEP_MS);
        s.call = { ...s.call, waitedMs: s.call.waitedMs + gone };
        if (s.call.waitedMs >= NO_ANSWER_MS) stop(s, "lost", out);
      }
      s.tickedAt = now;
      return;
    case "hidden":
      // Not `paused` yet: the pause itself still tells how far it got.
      if (!s.paused) {
        s.due = true;
        out.push({ do: "pause" });
      }
      // There may be no time for the answer that is on its way.
      if (s.call?.place && (s.due || s.leave)) {
        if (s.call.leave) leaving(s, s.call.place);
        else s.jumpedToMs ||= s.call.place.jumpedToMs;
        s.call = null;
      }
      return;
    case "again":
      if (s.phase === "elsewhere" || s.phase === "lost") restart(s, out);
      return;
    case "got": {
      const { play } = event.answer;
      if (s.play !== null && (play === 0 || play > s.play)) {
        stop(s, "elsewhere", out);
      }
      // Once it plays here, only its own calls move it.
      if (!adopt(s, event.answer) || s.play !== null) return;
      if (s.phase === "ready" || s.phase === "on") toSaved(s, out);
      return;
    }
    case "started":
      if (event.call !== s.call?.id) return;
      s.call = null;
      s.play = event.answer.play;
      s.reports = 0;
      s.reportedAt = now;
      if (adopt(s, event.answer)) toSaved(s, out);
      return;
    case "reported":
      if (event.call === s.call?.id) answered(s, event.answer, now, out);
      return;
    case "failed": {
      const { call } = s;
      // While a call is on its way, that one tells.
      if (event.call !== (call?.id ?? null)) return;
      if (!event.refused) {
        if (call) stop(s, "lost", out);
      } else if (call?.place && call.noLength && !s.restarted) {
        // The length may be known by now, and the place past it.
        s.restarted = true;
        restart(s, out);
      } else {
        stop(s, "closed", out);
      }
    }
  }
}

/** Where the video is now. Only time that went by while it played makes the
 * furthest point move, so nothing else can be reported as watched. */
function move(s: WatchState, video: Video, now: number, out: Command[]) {
  const at = video.atMs;
  const gone = s.paused ? 0 : now - s.seenAt;
  const from = placeOf(s);
  const landing = s.sent ? LANDING_MS : 0;
  const slack = video.seeking ? landing : JITTER_MS;
  const jumped = Math.abs(at - s.atMs) > slack + (video.seeking ? 0 : gone);
  if (!jumped) {
    s.reachedMs = Math.max(s.reachedMs, Math.min(at, s.reachedMs + gone));
  }
  const ahead = at > s.reachedMs + slack;
  s.sent &&= video.seeking;
  if (ahead) {
    s.blockedAt = now;
    seek(s, s.reachedMs, out);
  } else {
    s.atMs = at;
  }
  s.ended = video.ended && !video.seeking && !ahead;
  if (!jumped || s.atMs === from) return;
  leaving(s, { atMs: from, jumpedToMs: s.jumpedToMs });
  s.jumpedToMs = s.atMs > from ? s.atMs : 0;
  s.due = true;
}

/** Of several places left before one could be sent, the furthest matters. */
function leaving(s: WatchState, place: Place) {
  if (!s.leave || place.atMs > s.leave.atMs) s.leave = place;
}

/** Sends the next report, if there is one to send. One at a time: a new place
 * only goes once the place it left is saved. */
function report(s: WatchState, now: number, out: Command[]) {
  if (s.phase !== "on" || s.play === null || s.call) return;
  const every = atEnd(s) ? END_REPORT_EVERY_MS : REPORT_EVERY_MS;
  const inTime = (atEnd(s) || !s.paused) && now - s.reportedAt >= every;
  if (!s.leave && !s.due && s.capMs === null && !inTime) return;
  const place = s.leave ?? { atMs: placeOf(s), jumpedToMs: s.jumpedToMs };
  const call = calling(s, place);
  if (s.leave) {
    s.leave = null;
  } else {
    s.due = false;
    s.jumpedToMs = 0;
  }
  const most = Math.min(s.capMs ?? Infinity, s.lengthMs ?? Infinity);
  out.push({
    do: "report",
    call,
    play: s.play,
    report: ++s.reports,
    positionMs: Math.floor(Math.min(place.atMs, most)),
  });
  s.capMs = null;
  s.reportedAt = now;
}

function calling(s: WatchState, place: Place | null) {
  const leave = s.leave !== null;
  const noLength = s.lengthMs === null;
  s.call = { id: ++s.calls, place, leave, noLength, waitedMs: 0 };
  return s.calls;
}

function answered(s: WatchState, to: Reported, now: number, out: Command[]) {
  const { call } = s;
  s.call = null;
  adopt(s, to);
  if (to.state === "elsewhere") return stop(s, "elsewhere", out);
  if (to.state !== "ahead" || !call?.place) return;
  if (call.place.jumpedToMs <= s.savedMs + JITTER_MS) {
    // It played its way there, so the server is behind. Not its limit itself:
    // that would lose the time of this trip.
    s.capMs = to.limitMs + AHEAD_ALLOWANCE_MS;
    if (call.leave) leaving(s, call.place);
    return;
  }
  s.leave = null;
  s.jumpedToMs = 0;
  s.due = true;
  s.reachedMs = s.savedMs;
  if (s.atMs > s.savedMs) {
    s.blockedAt = now;
    seek(s, s.savedMs, out);
  }
}

/** Takes over what the server knows. Says whether its furthest point moved. */
function adopt(s: WatchState, to: Pick<Got, "furthestMs" | "lengthMs">) {
  const before = s.savedMs;
  s.lengthMs = to.lengthMs ?? s.lengthMs;
  s.savedMs = Math.min(Math.max(before, to.furthestMs), s.lengthMs ?? Infinity);
  return s.savedMs !== before;
}

function seek(s: WatchState, toMs: number, out: Command[]) {
  s.atMs = toMs;
  s.sent = true;
  s.ended = false;
  out.push({ do: "seek", toMs });
}

/** Goes on from the server's point, and forgets what it doesn't have. */
function toSaved(s: WatchState, out: Command[]) {
  s.reachedMs = s.savedMs;
  s.leave = null;
  s.jumpedToMs = 0;
  seek(s, s.savedMs, out);
}

function start(s: WatchState, out: Command[]) {
  s.phase = "on";
  s.play = null;
  s.leave = null;
  s.due = false;
  s.jumpedToMs = 0;
  s.capMs = null;
  out.push({ do: "start", call: calling(s, null) });
}

function restart(s: WatchState, out: Command[]) {
  toSaved(s, out);
  start(s, out);
}

function stop(s: WatchState, phase: Stop, out: Command[]) {
  s.phase = phase;
  s.play = null;
  s.call = null;
  if (!s.paused) out.push({ do: "pause" });
}
