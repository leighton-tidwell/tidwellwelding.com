/**
 * The rules of the player for a required video: what it does, and what it
 * tells the server (convex/onboardingVideos.ts). No screen and no timers.
 *
 * The page keeps the state, calls `step` with everything that happens and
 * carries out the commands that come back, at once and in order. Only a seek can
 * wait, for about 3 seconds at most, until the move before it has ended. `view`
 * is what to show. All places are milliseconds. `now` is a clock that never goes
 * back, such as `performance.now()`. For a look it is when the page looked, so
 * it can be a little before that of the event told just before.
 *
 * The page seeks at most once in a task, so never on both `input` and `change`
 * of a slider: Safari joins the two places in `played`. And it looks right
 * after the page or the device wakes up.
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
/** For the last report a little less, for the time that reports take. */
const LAST_AHEAD_MS = AHEAD_ALLOWANCE_MS - 1_000;
/** The end of a file is not exactly the measured one. */
const NEAR_END_MS = 1_000;
/** Closer than this past the furthest point goes back without a word. */
const QUIET_MS = 1_000;
/** With no more than this to lose, a trip for the place a jump left costs more
 * than it keeps. */
const SMALL_LOSS_MS = 1_000;
/** Only for rounding. With more, small jumps would add up. */
const ROUND_MS = 1;
/** How much more than there was time for the browser can have as played at any
 * moment: its clock isn't ours. It gets `CLOCK_RATE` of the time back. */
const SPARE_MS = 1_000;
const CLOCK_RATE = 1.05;
/** Without other controls, these rules send the video this far before the
 * furthest point. So what it plays next joins what it played before, also when
 * it lands a little off. At the very start there is nothing before it, so the
 * first part may begin this late. */
const LEAD_MS = 250;
/** The video has settled once nothing more came for this long. Then it goes on
 * from this far before the furthest point. */
const SETTLED_MS = 250;
const STEP_BACK_MS = 500;
/** So many ticks in a row can wait for an event of the video. */
const MOST_SKIPPED = 3;
/** After this long, a tick at the same place no longer waits. */
const LONGEST_WAIT_MS = 5_000;
const NO_ANSWER_MS = 30_000;
/** Ticks further apart than this mean the page was asleep. */
const ASLEEP_MS = 2_000;
/** While playing, a place that was seen longer ago than this is an old one. */
const OLD_PLACE_MS = 500;
const REPLAY_AFTER_MS = 10_000;
const BLOCKED_FOR_MS = 5_000;

/** The video element, everything read together. */
type Video = {
  atMs: number;
  /** `video.played`, read after the place: from and to of each part. */
  played: readonly (readonly [number, number])[];
  paused: boolean;
  seeking: boolean;
  ended: boolean;
  rate: number;
  /** It is on its way with other controls, such as the phone's own. */
  strayed?: boolean;
  /** The file still has to load, or a move the page asked for has to begin. */
  pending?: boolean;
};

export type Event =
  /** `loadedmetadata`: each time the file loads. Not `canplay`, which also comes
   * after a seek. */
  | { type: "loaded" }
  /** After every event of the video element. In a task of its own right after it
   * (`setTimeout`): during the event, Safari's `played` can still be behind.
   * Several events may share one. */
  | ({ type: "video" } & Video)
  /** About four times a second, also while paused. */
  | ({ type: "tick" } & Video)
  /** Other controls than the page's were used, such as the phone's own, or the
   * speed changed, also by the page itself. During the event itself, so before
   * the next look. `toMs` when they moved the video, and `late` when that can be
   * the page's own last move, told late. `ended`: it is at the end by now. */
  | { type: "outside"; toMs?: number; late?: boolean; ended?: boolean }
  /** The page is being left, hidden or locked, or the video starts to play while
   * it is. */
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

export type Command =
  /** `atOnce`: it doesn't wait for the move before. */
  | { do: "seek"; toMs: number; atOnce?: boolean }
  /** `video.load()`: the file again, with nothing played. Then "loaded". */
  | { do: "load" }
  | { do: "pause" }
  | { do: "normalSpeed" }
  | { do: "start"; call: number }
  | ({ do: "report"; call: number } & Pick<
      FunctionArgs<Server["report"]>,
      "play" | "report" | "positionMs"
    >);

type Call = {
  id: number;
  /** The place it reports. Null for a start. */
  placeMs: number | null;
  /** Whether a jump left that place. */
  leave: boolean;
  noLength: boolean;
  waitedMs: number;
};

/** The video is settling, and then goes on. */
type Held = {
  /** When other controls were last used, or the speed last changed. */
  sinceMs: number;
  /** When the page stepped back since. */
  steppedMs: number | null;
  /** Whether it played, and whether it ended by itself since. */
  playing: boolean;
  ended: boolean;
};

type Stop = "elsewhere" | "lost" | "closed";

/** Begins with the first answer of `get`. */
export const open = ({ furthestMs, lengthMs }: Got, now: number) => ({
  phase: "ready" as "ready" | "on" | "finished" | Stop,
  play: null as number | null,
  /** The newest player that `got` told about, here or elsewhere. */
  newestPlay: 0,
  lengthMs,
  /** The furthest point: as the server has it, and as played here. */
  savedMs: furthestMs,
  reachedMs: furthestMs,
  /** The place of the last report that was saved. After "ahead" a lower one went
   * out, and the server can have kept only a part. */
  lastMs: furthestMs,
  atMs: furthestMs,
  /** Since the last report or jump: where it began, when, and how far it got. */
  fromMs: furthestMs,
  fromAt: now,
  farMs: furthestMs,
  paused: true,
  ended: false,
  tickedAt: now,
  /** The browser's record at the last look: when, how much in all, and how much
   * more than the time since it may still have. */
  readAt: now,
  recordMs: 0,
  spareMs: SPARE_MS,
  /** Ticks since then that waited for an event. */
  skipped: 0,
  endSince: null as number | null,
  blockedAt: null as number | null,
  held: null as Held | null,
  /** Only right after a step: the page plays the video on now. */
  playOn: false,
  /** The one call whose answer counts. */
  call: null as Call | null,
  calls: 0,
  reports: 0,
  reportedAt: now,
  /** Still to report: the place a jump left (then `due` too), then where it is
   * now. */
  leaveMs: null as number | null,
  due: false,
  /** After "ahead": the furthest place to send, at once. */
  capMs: null as number | null,
  restarted: false,
});

export type WatchState = ReturnType<typeof open>;

const atEnd = ({ lengthMs, atMs, ended }: WatchState) =>
  lengthMs !== null && atMs >= lengthMs - (ended ? NEAR_END_MS : 0);

/** The place to report: never one that was not reached by playing. */
const placeOf = (s: WatchState) =>
  Math.min(s.reachedMs, atEnd(s) ? Infinity : s.atMs);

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
  const s = { ...before, playOn: false };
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
    const sentMs = Math.max(s.savedMs, s.call?.placeMs ?? 0);
    const looked = "played" in event;
    if (looked && ((event.strayed && !s.held) || event.rate !== 1))
      hold(s, now);
    const early = looked && !s.held && tooEarly(s, event, now);
    if (!early) handle(s, event, now, commands);
    if (event.type === "tick") waited(s, now, commands);
    // After a look that was left out, the place it has now may be an old one.
    // On leaving that is better than nothing: no event may come any more.
    const last = event.type === "hidden" && s.reachedMs > sentMs + ROUND_MS;
    // Nor does an old place go out while it plays: the next look is close.
    const left = (s.leaveMs ?? 0) > s.savedMs;
    const old = !s.paused && !left && now - s.readAt > OLD_PLACE_MS;
    const wait = event.type !== "hidden" && old;
    if ((s.skipped === 0 && !wait) || last) report(s, now, commands);
  }
  s.endSince = s.phase === "on" && atEnd(s) ? (s.endSince ?? now) : null;
  return { state: s, commands };
}

function handle(s: WatchState, event: Event, now: number, out: Command[]) {
  switch (event.type) {
    case "loaded":
      // It may have played on from somewhere else before.
      s.due = true;
      return seek(s, now, out);
    case "video":
    case "tick":
      return see(s, event, now, out);
    case "outside":
      hold(s, now, event);
      // At once: Chrome may never get back while it still asks for a far place.
      if (event.toMs !== undefined && !event.late) {
        if (event.toMs > s.reachedMs - STEP_BACK_MS) {
          stepBack(s, event.toMs, now, out, true);
        }
      }
      return;
    case "hidden": {
      // The person plays it on when they are back.
      if (s.held) s.held = { ...s.held, playing: false, ended: false };
      // Also when it is paused here: it may play, and nobody heard yet.
      out.push({ do: "pause" });
      // The server had less time than it needed. By now it may take the rest.
      const behind = !s.call && s.reachedMs > s.savedMs + ROUND_MS;
      if (behind && placeOf(s) < s.reachedMs) {
        // It may play on from an earlier place: no further than the server takes.
        const most = s.paused ? Infinity : placeOf(s) + LAST_AHEAD_MS;
        leaving(s, Math.min(s.reachedMs, most));
      }
      // Not `paused` yet: the pause itself still tells how far it got.
      if (behind || !s.paused) s.due = true;
      // There may be no time for the answer that is on its way.
      if (s.call?.placeMs != null && s.due) {
        const { leave, placeMs } = s.call;
        const most = Math.max(AHEAD_ALLOWANCE_MS, now - s.reportedAt);
        if (leave && placeOf(s) < placeMs) leaving(s, placeMs);
        // Once it is past every place it left, where it is now says more. Also
        // no further than the server takes.
        else if (
          (leave || s.leaveMs !== null) &&
          (s.leaveMs ?? 0) <= placeOf(s)
        ) {
          s.leaveMs = Math.min(placeOf(s), placeMs + most);
        }
        s.call = null;
      }
      return;
    }
    case "again":
      if (s.phase === "elsewhere" || s.phase === "lost") restart(s, now, out);
      return;
    case "got": {
      const { play } = event.answer;
      s.newestPlay = Math.max(s.newestPlay, play);
      if (s.play !== null && (play === 0 || play > s.play)) {
        stop(s, "elsewhere", out);
      }
      adopt(s, event.answer);
      if (s.phase === "ready" || s.phase === "on") toSaved(s, now, out);
      return;
    }
    case "started":
      if (event.call !== s.call?.id) return;
      s.call = null;
      s.play = event.answer.play;
      s.reports = 0;
      s.reportedAt = now;
      adopt(s, event.answer);
      if (s.play < s.newestPlay) return stop(s, "elsewhere", out);
      toSaved(s, now, out);
      return;
    case "reported":
      if (event.call === s.call?.id) answered(s, event.answer, out);
      return;
    case "failed": {
      const { call } = s;
      // While a call is on its way, that one tells.
      if (event.call !== (call?.id ?? null)) return;
      if (!event.refused) {
        if (call) stop(s, "lost", out);
      } else if (call?.placeMs != null && call.noLength && !s.restarted) {
        // The length may be known by now, and the place past it.
        s.restarted = true;
        restart(s, now, out);
      } else {
        stop(s, "closed", out);
      }
    }
  }
}

/** One more tick without the answer to a call. */
function waited(s: WatchState, now: number, out: Command[]) {
  if (s.call) {
    const gone = Math.min(now - s.tickedAt, ASLEEP_MS);
    s.call = { ...s.call, waitedMs: s.call.waitedMs + gone };
    if (s.call.waitedMs >= NO_ANSWER_MS) stop(s, "lost", out);
  }
  s.tickedAt = now;
}

/** Whether to leave this look out, and wait for the next one. Safari's `played`
 * can be behind the place for a moment, and that looks like a jump. It can't
 * tell the two apart every time: what counts is up to the server. */
function tooEarly(s: WatchState, video: Extract<Event, Video>, now: number) {
  // At the same place one less, so that one is left for when it moves.
  const same = video.atMs === s.atMs;
  const most = same ? MOST_SKIPPED - 1 : MOST_SKIPPED;
  const long = same && now - s.readAt >= LONGEST_WAIT_MS;
  // Time that goes by would hide that a record is wrong.
  const wrong = spareWith(s, video, now) < 0;
  const canWait = video.type === "tick" && s.skipped < most && !long && !wrong;
  const early = canWait && eventToCome(s, video);
  s.skipped = early ? s.skipped + 1 : 0;
  return early;
}

/** Whether the video did something that its events still have to tell. */
function eventToCome(s: WatchState, video: Video) {
  if (video.atMs === s.atMs) return video.seeking && !s.paused;
  return video.seeking || video.atMs < s.atMs || !playedOn(video, s.atMs);
}

/** Whether it has all as played from that place to where it is now. */
const playedOn = ({ atMs, played }: Video, fromMs: number) =>
  played.some(
    ([from, to]) => from <= fromMs + ROUND_MS && atMs <= to + ROUND_MS,
  );

function see(s: WatchState, video: Video, now: number, out: Command[]) {
  const before = s.reachedMs;
  move(s, video, now, out);
  if (video.rate !== 1) out.push({ do: "normalSpeed" });
  // On a pause, and before playing on.
  if (video.paused !== s.paused) {
    s.due = true;
    // From an earlier place: the server first gets how far it was before.
    const behind = s.reachedMs > s.savedMs + ROUND_MS;
    const told = (s.call?.placeMs ?? 0) >= s.reachedMs;
    // These rules send it to just before the furthest point: that is not back.
    const back = placeOf(s) < s.reachedMs - LEAD_MS;
    if (s.paused && behind && back && !told) leaving(s, s.reachedMs);
  }
  // It played and paused again between two looks.
  if (video.paused && s.reachedMs > before) s.due = true;
  s.paused = video.paused;
  if (video.paused || s.phase === "on") return;
  if (s.phase === "ready") return start(s, out);
  out.push({ do: "pause" });
}

/** How much the browser has as played in all. */
const lengthOf = ({ played }: Video) =>
  played.reduce((sum, [from, to]) => sum + to - from, 0);

/** How much more its record may still have. Below 0 it is wrong. */
const spareWith = (s: WatchState, video: Video, now: number) =>
  s.spareMs + (now - s.readAt) * CLOCK_RATE - lengthOf(video) + s.recordMs;

/** Where the video is now. Only what the browser itself has as played makes the
 * furthest point move, and only without a gap, so nothing else can be reported
 * as watched. It follows the place the video is at. Safari's record can be
 * wrong after quick seeks: one with more than there was time for counts for
 * nothing, and the file loads again. */
function move(s: WatchState, video: Video, now: number, out: Command[]) {
  const { held } = s;
  // While it settles, the furthest point stays, and the place is never past it.
  // `settle` goes on from there.
  const at = held ? Math.min(video.atMs, s.reachedMs) : video.atMs;
  const before = s.reachedMs;
  s.spareMs = Math.min(SPARE_MS, spareWith(s, video, now));
  s.readAt = now;
  s.recordMs = lengthOf(video);
  const wrong = s.spareMs < 0;
  for (const [from, to] of wrong || held ? [] : video.played) {
    // Its first moment may begin a little late, as a landing does.
    if (from <= Math.max(s.reachedMs, LEAD_MS)) {
      s.reachedMs = Math.max(s.reachedMs, Math.min(to, at));
    }
  }
  // It may have played on before it jumped.
  const { fromMs, fromAt } = s;
  const farMs = s.reachedMs > before ? s.reachedMs : s.farMs;
  s.ended = video.ended;
  if (at > s.reachedMs + ROUND_MS) {
    // It played on from just past the furthest point: nobody jumped.
    const jumped = wrong || !playedOn(video, s.reachedMs);
    if (jumped && at > s.reachedMs + QUIET_MS) s.blockedAt = now;
    seek(s, now, out);
  } else {
    s.atMs = at;
  }
  // Small steps add up, so a slider that is dragged slowly is a jump too.
  // Forward is further than playing on could have brought it.
  const forward = at > fromMs + (now - fromAt) + LEAD_MS;
  if (wrong || forward || at < farMs - LEAD_MS) {
    leaving(s, Math.min(farMs, s.reachedMs));
    s.due = true;
    mark(s, now);
  } else {
    s.farMs = Math.max(farMs, s.atMs);
  }
  if (wrong) load(s, now, out);
  else if (held) settle(s, held, video, now, out);
}

/** The video settles from here on, and `settle` ends that. */
function hold(
  s: WatchState,
  now: number,
  { late = false, ended: atEnd = false } = {},
) {
  const { playing, ended } = s.held ?? { playing: !s.paused, ended: false };
  const steppedMs = late ? (s.held?.steppedMs ?? null) : null;
  s.held = {
    sinceMs: now,
    steppedMs,
    playing,
    ended: ended || (atEnd && playing),
  };
  s.skipped = 0;
}

/** Goes on once the video has settled. The last bit before the furthest point
 * plays once more, so that it joins. */
function settle(
  s: WatchState,
  held: Held,
  video: Video,
  now: number,
  out: Command[],
) {
  const { sinceMs, steppedMs } = held;
  const playing = video.ended ? held.playing : !video.paused;
  const ended = video.ended
    ? held.ended || playing
    : held.ended && video.paused;
  s.held = { ...held, playing, ended };
  if (now - sinceMs < SETTLED_MS || video.rate !== 1 || video.pending) return;
  // Once it was sent back, it may have played on from there, also on a page that
  // was busy. Asking for less would send it back again and again.
  const backMs = s.reachedMs - STEP_BACK_MS;
  const mostMs =
    steppedMs === null
      ? backMs
      : Math.max(0, backMs) + LEAD_MS + now - steppedMs;
  if (video.atMs > mostMs) return stepBack(s, video.atMs, now, out);
  if (video.seeking) return;
  s.held = null;
  s.playOn = ended && video.paused && s.phase === "on";
}

/** From a place that wasn't reached by playing, or too close to that. */
function stepBack(
  s: WatchState,
  fromMs: number,
  now: number,
  out: Command[],
  atOnce = false,
) {
  if (fromMs > s.reachedMs + QUIET_MS) s.blockedAt = now;
  seek(s, now, out, atOnce);
}

/** From here on, a jump is measured from this place. */
function mark(s: WatchState, now: number) {
  s.fromMs = s.atMs;
  s.fromAt = now;
  s.farMs = s.atMs;
}

/** Of several places left before one could be sent, the furthest matters. */
function leaving(s: WatchState, placeMs: number) {
  s.leaveMs = Math.max(s.leaveMs ?? 0, placeMs);
}

/** Whether the place a jump left can stay out: the last saved report was for
 * that place or a later one, the server has it, or the server is close to where
 * the video is now. Sending it would mostly just take one more trip, and that
 * time is lost. Places go out in whole ms. When the video is before it now, it
 * goes out all the same. */
function needless(s: WatchState, leaveMs: number) {
  const placeMs = placeOf(s);
  if (leaveMs > placeMs) return false;
  const sent = leaveMs <= s.lastMs;
  const close = placeMs <= s.savedMs + SMALL_LOSS_MS;
  return sent || close || leaveMs <= s.savedMs + ROUND_MS;
}

/** Sends the next report, if there is one to send. One at a time: a new place
 * only goes once the place it left is saved. */
function report(s: WatchState, now: number, out: Command[]) {
  if (s.phase !== "on" || s.play === null || s.call) return;
  const every = atEnd(s) ? END_REPORT_EVERY_MS : REPORT_EVERY_MS;
  const inTime = (atEnd(s) || !s.paused) && now - s.reportedAt >= every;
  if (!s.due && s.capMs === null && !inTime) return;
  if (s.leaveMs !== null && needless(s, s.leaveMs)) s.leaveMs = null;
  const placeMs = s.leaveMs ?? placeOf(s);
  const call = calling(s, placeMs);
  mark(s, now);
  if (s.leaveMs === null) s.due = false;
  s.leaveMs = null;
  const most = Math.min(s.capMs ?? Infinity, s.lengthMs ?? Infinity);
  out.push({
    do: "report",
    call,
    play: s.play,
    report: ++s.reports,
    positionMs: Math.floor(Math.min(placeMs, most)),
  });
  s.capMs = null;
  s.reportedAt = now;
}

function calling(s: WatchState, placeMs: number | null) {
  const leave = s.leaveMs !== null;
  const noLength = s.lengthMs === null;
  s.call = { id: ++s.calls, placeMs, leave, noLength, waitedMs: 0 };
  return s.calls;
}

function answered(s: WatchState, to: Reported, out: Command[]) {
  const { call } = s;
  s.call = null;
  adopt(s, to);
  if (to.state === "elsewhere") return stop(s, "elsewhere", out);
  if (to.state === "saved") s.lastMs = call?.placeMs ?? s.lastMs;
  if (to.state !== "ahead" || call?.placeMs == null) return;
  // Every place that is sent was played, so the server is behind. Not its limit
  // itself: that would lose the time of this trip.
  s.capMs = to.limitMs + AHEAD_ALLOWANCE_MS;
  if (call.leave) leaving(s, call.placeMs);
}

/** Takes over what the server knows. */
function adopt(s: WatchState, to: Pick<Got, "furthestMs" | "lengthMs">) {
  s.lengthMs = to.lengthMs ?? s.lengthMs;
  const furthestMs = Math.max(s.savedMs, to.furthestMs);
  s.savedMs = Math.min(furthestMs, s.lengthMs ?? Infinity);
}

/** To the furthest point. */
function seek(s: WatchState, now: number, out: Command[], atOnce = false) {
  if (s.held) s.held = { ...s.held, steppedMs: now };
  s.atMs = Math.max(0, s.reachedMs - (s.held ? STEP_BACK_MS : LEAD_MS));
  mark(s, now);
  out.push({ do: "seek", toMs: s.atMs, ...(atOnce && { atOnce }) });
}

/** To where another player got. What was played here since stays. */
function toSaved(s: WatchState, now: number, out: Command[]) {
  if (s.savedMs <= s.reachedMs) return;
  s.reachedMs = s.savedMs;
  seek(s, now, out);
}

function start(s: WatchState, out: Command[]) {
  s.phase = "on";
  s.play = null;
  s.leaveMs = null;
  s.capMs = null;
  s.due = false;
  out.push({ do: "start", call: calling(s, null) });
}

/** Goes on from the server's point, and forgets what it doesn't have. */
function restart(s: WatchState, now: number, out: Command[]) {
  s.reachedMs = s.savedMs;
  // What it played would count again.
  load(s, now, out);
  start(s, out);
}

/** A file that loads again has nothing played, and begins at 0. */
function load(s: WatchState, now: number, out: Command[]) {
  s.atMs = 0;
  mark(s, now);
  s.recordMs = 0;
  s.spareMs = Math.max(0, s.spareMs);
  out.push({ do: "load" });
}

function stop(s: WatchState, phase: Stop, out: Command[]) {
  s.phase = phase;
  s.play = null;
  s.call = null;
  if (!s.paused) out.push({ do: "pause" });
}
