import { type Command, type Event, open, step, view } from "./required-video";

/** A command that waits for an answer of the server. */
export type Call = Extract<Command, { call: number }>;

/** About how often a browser says where a video is. */
export const TICK_MS = 250;

/** Parts that touch are one. */
function join(parts: [number, number][], from: number, to: number) {
  const joins = parts.filter(([a, b]) => a <= to && b >= from);
  const part: [number, number] = [
    Math.min(from, ...joins.map(([a]) => a)),
    Math.max(to, ...joins.map(([, b]) => b)),
  ];
  const rest = parts.filter((other) => !joins.includes(other));
  return [...rest, part].sort(([a], [b]) => a - b);
}

/**
 * A made-up page with a video element: it passes in what happens and carries
 * out what comes back, as the real page has to. Nothing waits for real time,
 * and nothing answers a call by itself.
 */
export function fakePage(
  got: Parameters<typeof open>[0],
  /** How long the file really is. */
  fileMs = got.lengthMs ?? 60_000,
  /** How far from the place it is sent to the video lands. */
  landsOffMs = 0,
) {
  // Not a whole number, like performance.now().
  let now = 1000.5;
  let state = open(got, now);
  const video = { atMs: 0, paused: true, rate: 1 };
  let stalled = false;
  let behindMs = 0;
  /** Like `video.played`: the parts it played since the file loaded. */
  let parts: [number, number][] = [];
  let loading = false;
  /** On its way to where the rules sent it. */
  let landing = false;
  /** What really played, also before the file loaded again. */
  let seen: [number, number][] = [[0, got.furthestMs]];
  /** Every start and report, in the order they were sent. */
  const calls: Call[] = [];

  function emit(event: Event) {
    const next = step(state, event, now);
    state = next.state;
    for (const command of next.commands) {
      if (command.do === "seek") land(command.toMs);
      else if (command.do === "load") load();
      else if (command.do === "pause") pause();
      else if (command.do === "normalSpeed") speed(1);
      else calls.push(command);
    }
    if (next.state.playOn) play();
  }
  const tell = (
    seeking = false,
    type: "video" | "tick" = "video",
    strayed = false,
  ) =>
    emit({
      type,
      ...video,
      played: parts.map(([from, to], i) => [
        from,
        i === parts.length - 1 ? to - behindMs : to,
      ]),
      seeking,
      strayed,
      pending: loading,
      ended: video.atMs >= fileMs,
    });
  /** The file starts to load, and is ready at the next tick. */
  function load() {
    Object.assign(video, { atMs: 0, paused: true });
    parts = [];
    loading = true;
    tell();
  }
  /** A move that doesn't tell the rules of other controls. `movedTo` does. */
  function moveTo(toMs: number) {
    video.atMs = Math.min(Math.max(toMs, 0), fileMs);
    tell(true);
    tell();
  }
  /** Where the rules send it, unless it is there. One such move at a time. */
  function land(toMs: number) {
    if (landing || Math.abs(video.atMs - toMs) < 1) return;
    landing = true;
    moveTo(toMs + landsOffMs);
    landing = false;
  }
  /** With other controls, such as the phone's own. The page may send it back
   * at once. */
  function movedTo(toMs: number) {
    const atMs = Math.min(Math.max(toMs, 0), fileMs);
    video.atMs = atMs;
    emit({ type: "outside", toMs: atMs, ended: atMs >= fileMs });
    tell(true, "video", video.atMs === atMs);
    tell();
  }
  function pause() {
    if (video.paused) return;
    video.paused = true;
    tell();
  }
  function speed(rate: number) {
    video.rate = rate;
    emit({ type: "outside" });
    tell();
  }
  function play() {
    // As a browser does.
    if (video.atMs >= fileMs) moveTo(0);
    video.paused = false;
    tell();
  }
  /** Time goes by, and the page hears nothing of it. */
  function unheard(ms: number) {
    now += ms;
    if (video.paused || stalled) return;
    const from = video.atMs;
    video.atMs = Math.min(from + ms * video.rate, fileMs);
    seen = join(seen, from, video.atMs);
    record(from, video.atMs);
  }
  /** The browser has this as played. */
  function record(from: number, to: number) {
    parts = join(parts, from, to);
  }
  function tick(ms = TICK_MS) {
    unheard(ms);
    const moved = !video.paused && !stalled;
    if (video.atMs === fileMs) video.paused = true;
    if (moved) tell();
    tell(false, "tick");
    if (!loading) return;
    loading = false;
    emit({ type: "loaded" });
  }

  emit({ type: "loaded" });
  return {
    video,
    calls,
    emit,
    tell,
    load,
    play,
    pause,
    speed,
    moveTo,
    movedTo,
    tick,
    /** A tick that comes before the events of the video. */
    early: (seeking = false) => tell(seeking, "tick"),
    unheard,
    record,
    /** Safari: `played` lacks the last part until the video's events came. */
    behind(ms: number) {
      behindMs = ms;
    },
    /** Whether it waits for the network: not paused, and it doesn't move. */
    stall(on: boolean) {
      stalled = on;
    },
    /** How far it really played without a gap. It may begin this late. */
    played: (lateMs = 0) =>
      seen.reduce((end, [from, to]) => {
        return from <= Math.max(end, lateMs) ? Math.max(end, to) : end;
      }, 0),
    shown: () => view(state, now),
    reports: () => calls.filter((call) => call.do === "report"),
  };
}
