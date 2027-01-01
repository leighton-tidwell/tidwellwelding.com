import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { cloneElement, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { useDoubleClickGuard } from "./double-click";
import { RequiredVideo } from "./required-video";
import { trackPunch } from "./unsaved-changes";

const h = vi.hoisted(() => ({ client: {} as unknown }));
vi.mock("convex/react", async (actual) => ({
  ...(await actual<typeof import("convex/react")>()),
  useConvex: () => h.client,
}));

const LENGTH_MS = 20_000;
const FIRST = "task1" as Id<"onboardingAssignments">;
const NOT_OPEN = "That task is not open for you.";

type Args = {
  assignmentId: string;
  play: number;
  report: number;
  positionMs: number;
};
type Call = { name: string; args: Args };

/** Answers as convex/onboardingVideos.ts does, for one person. */
function fakeServer() {
  const watchers = new Set<() => void>();
  const tasks = new Map<
    string,
    { play: number; report: number; furthestMs: number; open: boolean }
  >();
  const taskOf = (id: string) => {
    const task = tasks.get(id) ?? {
      play: 0,
      report: 0,
      furthestMs: 0,
      open: true,
    };
    tasks.set(id, task);
    return task;
  };
  const server = {
    calls: [] as Call[],
    watchers,
    taskOf,
    /** Whether `get` has an answer. */
    reached: true,
    /** `get` itself goes wrong. */
    faulty: false,
    /** Why it says no to everything. */
    refusal: "",
    /** How often the page asked for `get`. */
    asked: 0,
    /** What one byte of the file is answered with, and null when nothing is. */
    fileStatus: null as number | null,
    lengthMs: LENGTH_MS,
    /** Whether calls arrive and are answered. */
    answers: true,
    /** The others arrive after all. */
    held: [] as (() => void)[],
    /** The answers to what was sent while leaving. */
    copies: [] as unknown[],
    /** Whether it takes the end as reached. */
    finishes: true,
    changed: () => act(() => [...watchers].forEach((tell) => void tell())),
    reports: () => server.calls.filter(({ name }) => name === "report"),
    starts: () => server.calls.filter(({ name }) => name === "start"),
  };
  const get = (id: string) => {
    if (server.faulty) throw new Error("Server Error");
    if (!server.reached) return undefined;
    if (server.refusal) throw new ConvexError(server.refusal);
    const { open, play, furthestMs } = taskOf(id);
    if (!open) throw new ConvexError(NOT_OPEN);
    return { play, furthestMs, lengthMs: server.lengthMs };
  };
  const answer = ({ name, args }: Call) => {
    const task = taskOf(args.assignmentId);
    if (server.refusal) throw new ConvexError(server.refusal);
    if (!task.open) throw new ConvexError(NOT_OPEN);
    if (name === "start") {
      task.play += 1;
      task.report = 0;
      return get(args.assignmentId);
    }
    if (args.report <= task.report) {
      const { furthestMs } = task;
      return { state: "repeat", furthestMs, lengthMs: server.lengthMs };
    }
    task.report = args.report;
    task.furthestMs = Math.max(task.furthestMs, args.positionMs);
    const { furthestMs } = task;
    const finished = server.finishes && furthestMs >= server.lengthMs - 1000;
    if (finished) task.open = false;
    return { state: "saved", finished, furthestMs, lengthMs: server.lengthMs };
  };
  /** What the browser still sends after the page is gone. */
  vi.stubGlobal(
    "fetch",
    vi.fn(async (address: string, { body, headers }: RequestInit) => {
      if (typeof body !== "string") {
        player.log.push(`ask ${address} ${JSON.stringify(headers)}`);
        if (!server.fileStatus) throw new TypeError("Failed to fetch");
        return new Response(null, { status: server.fileStatus });
      }
      const { path, args } = JSON.parse(body);
      server.copies.push(answer({ name: path.split(":")[1], args }));
    }),
  );
  h.client = {
    url: "https://made-up.test",
    watchQuery: (_: unknown, { assignmentId }: Args) => ({
      onUpdate: (tell: () => void) => {
        // Another listener for the same query doesn't ask the server again.
        if (!watchers.size) server.asked += 1;
        watchers.add(tell);
        return () => watchers.delete(tell);
      },
      localQueryResult: () => get(assignmentId),
    }),
    mutation: async (fn: FunctionReference<"mutation">, args: Args) => {
      const call = { name: getFunctionName(fn).split(":")[1] ?? "", args };
      server.calls.push(call);
      player.log.push(call.name);
      const arrive = () => {
        const result = answer(call);
        // The query tells first, as it does in the browser.
        for (const tell of watchers) tell();
        return result;
      };
      if (server.answers) return arrive();
      return new Promise((done) => {
        server.held.push(() => done(arrive()));
      });
    },
  };
  return server;
}

/** jsdom plays nothing, so this stands in for the browser's own player. */
const player = {
  playing: new Set<HTMLVideoElement>(),
  /** Everything that was done to a video, or read from it, in order. */
  log: [] as string[],
  reachable: true,
  loadMs: 100,
  /** Where the file ends, whatever length was measured. */
  endMs: LENGTH_MS,
  /** The sound goes on this long after that. The place stays there, and the
   * browser says nothing. */
  soundMs: 0,
  /** What a move does: goes well, says nothing, or never gets there. */
  move: "ends" as "ends" | "says nothing" | "never ends",
  /** After a move that comes this soon after the last one ended, `played` goes
   * on with the time and not with the place. */
  tooSoonMs: 0,
  /** After a move the browser says a place this much before the one asked. */
  hairMs: 0,
  /** It loads nothing before somebody presses play. */
  putsOff: false,
  /** How much later than asked a move lands. */
  lateMs: 0,
};
type Film = {
  at: number;
  paused: boolean;
  seeking: boolean;
  rate: number;
  ready: number;
  error: object | null;
  parts: [number, number][];
  endedAt: number;
  /** Where `played` goes on, if not at the place. */
  astray: number | null;
  /** How much of the sound after the end was heard. */
  heardMs: number;
};
const films = new WeakMap<HTMLMediaElement, Film>();
const filmOf = (video: HTMLMediaElement) => {
  const film = films.get(video) ?? {
    at: 0,
    paused: true,
    seeking: false,
    rate: 1,
    ready: 0,
    error: null,
    parts: [],
    endedAt: -Infinity,
    astray: null,
    heardMs: 0,
  };
  films.set(video, film);
  return film;
};
const say = (video: HTMLMediaElement, ...names: string[]) => {
  for (const name of names) {
    setTimeout(() => {
      if (name === "seeked") {
        Object.assign(filmOf(video), {
          seeking: false,
          endedAt: performance.now(),
        });
      }
      video.dispatchEvent(new Event(name));
    });
  }
};
const count = (what: string) =>
  player.log.filter((entry) => entry.startsWith(what)).length;

/** The file loads: by itself at first, and after `load()`. */
function loadFile(video: HTMLMediaElement) {
  Object.assign(filmOf(video), {
    at: 0,
    paused: true,
    rate: 1,
    ready: 0,
    error: null,
    parts: [],
    astray: null,
  });
  say(video, "emptied", "loadstart");
  // Without an address nothing comes, not even an error.
  if (!video.getAttribute("src")) return;
  setTimeout(() => {
    if (player.reachable) {
      filmOf(video).ready = 4;
      return say(video, "loadedmetadata", "loadeddata", "canplay");
    }
    filmOf(video).error = {};
    say(video, "error");
  }, player.loadMs);
}

const on = <T,>(read: (film: Film) => T, set?: (film: Film, to: T) => void) =>
  ({
    configurable: true,
    get(this: HTMLMediaElement) {
      return read(filmOf(this));
    },
    set(this: HTMLMediaElement, to: T) {
      set?.(filmOf(this), to);
    },
  }) satisfies PropertyDescriptor;

const FAKES: Record<string, PropertyDescriptor> = {
  paused: on((film) => film.paused),
  seeking: on((film) => film.seeking),
  ended: on((film) => film.at >= player.endMs && !player.soundMs),
  readyState: on((film) => film.ready),
  networkState: on((film) => (film.ready || player.putsOff ? 1 : 2)),
  duration: on((film) => (film.ready ? player.endMs / 1000 : Number.NaN)),
  error: on((film) => film.error),
  playbackRate: on(
    (film) => film.rate,
    (film, to) => {
      film.rate = to;
    },
  ),
  played: on(({ parts }) => {
    player.log.push("read played");
    return {
      length: parts.length,
      start: (i: number) => parts[i]![0] / 1000,
      end: (i: number) => parts[i]![1] / 1000,
    };
  }),
  currentTime: {
    configurable: true,
    get(this: HTMLMediaElement) {
      player.log.push("read place");
      return filmOf(this).at / 1000;
    },
    set(this: HTMLMediaElement, to: number) {
      player.log.push(`seek ${to}`);
      const film = filmOf(this);
      const landsMs = Math.min(to * 1000 + player.lateMs, player.endMs);
      film.at = Math.max(landsMs - player.hairMs, 0);
      // Without a file it only remembers the place.
      if (!film.ready) return;
      const tooSoon = performance.now() - film.endedAt < player.tooSoonMs;
      film.astray = tooSoon ? (film.astray ?? film.at) : null;
      film.seeking = player.move !== "says nothing";
      if (player.move === "never ends") say(this, "seeking");
      if (player.move === "ends") say(this, "seeking", "seeked", "timeupdate");
    },
  },
  play: {
    configurable: true,
    value: async function play(this: HTMLVideoElement) {
      player.log.push("play");
      const film = filmOf(this);
      if (this.ended) film.at = 0;
      film.paused = false;
      player.playing.add(this);
      say(this, "play", "playing");
    },
  },
  pause: {
    configurable: true,
    value: function pause(this: HTMLVideoElement) {
      player.log.push("pause");
      if (filmOf(this).paused) return;
      filmOf(this).paused = true;
      say(this, "pause");
    },
  },
  load: {
    configurable: true,
    value: function load(this: HTMLMediaElement) {
      player.log.push("load");
      loadFile(this);
    },
  },
};

const STEP_MS = 50;
/** In here the last look that counted is this old when a wait ends. */
const LOOK_MS = 150;
/** The videos play on, and the page hears nothing of it yet. */
function playOn(ms: number) {
  for (const video of player.playing) {
    const film = filmOf(video);
    if (film.paused || !film.ready) continue;
    const from = film.astray ?? film.at;
    const to = Math.min(from + ms * film.rate, player.endMs);
    film.at = Math.min(film.at + ms * film.rate, player.endMs);
    if (film.astray !== null) film.astray = to;
    const part = film.parts.find(([a, b]) => a <= from && from <= b);
    if (part) part[1] = Math.max(part[1], to);
    else film.parts.push([from, to]);
    if (film.at < player.endMs) continue;
    if (film.heardMs < player.soundMs) {
      film.heardMs += ms;
      continue;
    }
    film.paused = true;
    say(video, "timeupdate", "pause", "ended");
  }
}
/** Time goes by. */
const wait = (ms: number) =>
  act(async () => {
    for (let gone = 0; gone < ms; gone += STEP_MS) {
      playOn(STEP_MS);
      await vi.advanceTimersByTimeAsync(STEP_MS);
      if (gone % 250) continue;
      for (const video of player.playing) {
        if (!filmOf(video).paused) say(video, "timeupdate");
      }
    }
  });

let hidden = false;
const hidePage = (to: boolean) => {
  hidden = to;
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
};

const before = new Map<string, PropertyDescriptor | undefined>();
let server: ReturnType<typeof fakeServer>;
beforeEach(() => {
  vi.useFakeTimers();
  for (const [name, fake] of Object.entries(FAKES)) {
    const { prototype } = HTMLMediaElement;
    before.set(name, Object.getOwnPropertyDescriptor(prototype, name));
    Object.defineProperty(prototype, name, fake);
  }
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  hidden = false;
  player.playing.clear();
  player.log = [];
  Object.assign(player, {
    reachable: true,
    loadMs: 100,
    endMs: LENGTH_MS,
    soundMs: 0,
    move: "ends",
    tooSoonMs: 0,
    hairMs: 0,
    putsOff: false,
    lateMs: 0,
  });
  server = fakeServer();
});
afterEach(() => {
  cleanup();
  // A page whose last report got no answer sends it once more here.
  window.dispatchEvent(new Event("pagehide"));
  for (const [name, own] of before) {
    if (own) Object.defineProperty(HTMLMediaElement.prototype, name, own);
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const renew = vi.fn(async () => true);
const theVideo = (within = document.body) =>
  within.querySelector("video") as HTMLVideoElement;
/** One on the picture and one below the player, always in the same state. */
function startButtons() {
  const both = screen.getAllByRole("button", { name: "Start video" });
  const [onPicture, below] = both as [HTMLElement, HTMLElement];
  expect(both).toHaveLength(2);
  expect(theVideo().parentElement).toContainElement(onPicture);
  expect(theVideo().closest(".ob-player")).not.toContainElement(below);
  expect(below.ariaDisabled === "true").toBe(onPicture.ariaDisabled === "true");
  return { onPicture, below };
}
const button = (name: string) =>
  name === "Start video"
    ? startButtons().below
    : screen.getByRole("button", { name });
const press = (name: string) => fireEvent.click(button(name));
const atMs = () => filmOf(theVideo()).at;
const seeks = () => player.log.filter((entry) => entry.startsWith("seek"));

const one = (id = FIRST, token = "t1") => (
  <RequiredVideo
    token={token}
    assignmentId={id}
    title="Ladder safety"
    files={{ video: "/made-up.mp4" }}
    renew={renew}
  />
);
/** What the page says while it is still to be finished. */
const LEFT = /\d sec left|It marks itself done at the end\./;
/** The calls get lost from here on. */
const lose = () =>
  vi
    .spyOn(h.client as { mutation: () => Promise<unknown> }, "mutation")
    .mockImplementation(async () => {
      player.log.push("lost");
      throw new Error("Server Error");
    });
/** As the whole console has it. */
function Guarded() {
  useDoubleClickGuard();
  return one();
}
/** Opens the page, and the file loads. */
async function openPage(page = one()) {
  const shown = render(page);
  act(() => document.querySelectorAll("video").forEach(loadFile));
  await wait(200);
  return shown;
}
async function startAndPlay(ms: number) {
  await openPage();
  press("Start video");
  await wait(ms);
}

describe("from start to done", () => {
  test("starts, reports, and says Done once the server has", async () => {
    await openPage();
    expect(server.calls).toEqual([]);
    press("Start video");
    await wait(LENGTH_MS - 100);
    expect(theVideo().paused).toBe(false);
    await wait(200);
    expect(server.starts()).toHaveLength(1);
    expect(server.reports().map(({ args }) => args.report)).toEqual([1, 2]);
    expect(server.reports().at(-1)?.args).toMatchObject({
      token: "t1",
      assignmentId: FIRST,
      play: 1,
      positionMs: LENGTH_MS,
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Done. This one is finished.You can watch it again any time.",
    );
    // `get` throws from now on.
    server.changed();
    await wait(1000);
    expect(screen.getByRole("status")).toHaveTextContent("Done.");
    expect(button("Play")).toBeEnabled();
  });

  test("the end of the video alone is not Done, and it asks again while paused", async () => {
    server.finishes = false;
    await startAndPlay(LENGTH_MS + 2000);
    expect(theVideo().ended).toBe(true);
    expect(theVideo().paused).toBe(true);
    expect(screen.getByRole("status")).toHaveTextContent(/^Checking…$/);
    const asked = server.reports().length;
    await wait(3000);
    expect(server.reports().length).toBeGreaterThanOrEqual(asked + 2);
    server.finishes = true;
    await wait(1500);
    expect(screen.getByRole("status")).toHaveTextContent("Done.");
  });

  test("a file that ends a little before its measured length is Done too", async () => {
    player.endMs = LENGTH_MS - 200;
    server.finishes = false;
    await startAndPlay(LENGTH_MS + 100);
    await wait(1500);
    expect(screen.getByRole("status")).toHaveTextContent(/^Checking…$/);
    // It keeps asking, although it doesn't play.
    server.finishes = true;
    await wait(1500);
    expect(screen.getByRole("status")).toHaveTextContent("Done.");
  });

  test("a finished one can be played again, and reports nothing", async () => {
    server.taskOf(FIRST).open = false;
    await openPage();
    press("Play");
    await wait(2000);
    expect(button("Pause")).toBeVisible();
    expect(server.calls).toEqual([]);
    // Closed can also be ended by somebody.
    expect(screen.getByRole("status")).toHaveTextContent(
      /^This task no longer has to be done\.$/,
    );
    expect(within(screen.getByRole("status")).queryByRole("button")).toBeNull();
    hidePage(true);
    expect(theVideo().paused).toBe(true);
  });

  test("can't start before it has the file's address", async () => {
    const page = one();
    const { rerender } = await openPage(cloneElement(page, { files: {} }));
    // They may still come.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Start video")).toHaveAttribute("aria-disabled", "true");
    press("Start video");
    await wait(500);
    expect(server.calls).toEqual([]);
    rerender(page);
    press("Start video");
    await wait(500);
    expect(server.starts()).toHaveLength(1);
  });

  test("can't start before the server answered", async () => {
    server.reached = false;
    await openPage();
    expect(button("Start video")).toHaveAttribute("aria-disabled", "true");
    press("Start video");
    // The browser's own keys or a headset.
    void theVideo().play();
    await wait(100);
    expect(theVideo().paused).toBe(true);
    server.reached = true;
    server.taskOf(FIRST).furthestMs = 8000;
    server.changed();
    await wait(100);
    expect(button("Start video")).not.toHaveAttribute("aria-disabled", "true");
    expect(atMs()).toBe(7750);
    expect(server.calls).toEqual([]);
  });
});

describe("at the end", () => {
  const said = () => screen.getByRole("status");
  const finishedOne = (seconds: number | null) =>
    cloneElement(one(), { finishedSeconds: seconds });
  /** The browser would play on for long, and it says nothing about the end. */
  const soundGoesOn = () => {
    player.soundMs = 30_000;
  };
  const heardMs = () => filmOf(theVideo()).heardMs;

  test.each([0, 200])(
    "it stops there by the place, also when the browser doesn't, and is Done, %i ms before the measured end",
    async (ms) => {
      player.endMs = LENGTH_MS - ms;
      soundGoesOn();
      await startAndPlay(LENGTH_MS + 500);
      expect(theVideo().ended).toBe(false);
      expect(theVideo().paused).toBe(true);
      expect(heardMs()).toBeLessThanOrEqual(300);
      expect(server.reports().at(-1)?.args.positionMs).toBe(player.endMs);
      expect(said()).toHaveTextContent("Done.");
      expect(button("Play")).toBeEnabled();
    },
  );

  test("Play begins at the start again, and stops at the end again", async () => {
    soundGoesOn();
    await startAndPlay(LENGTH_MS + 500);
    const before = heardMs();
    press("Play");
    await wait(1000);
    expect(heardMs()).toBe(before);
    expect(theVideo().paused).toBe(false);
    expect(atMs()).toBeGreaterThan(500);
    expect(atMs()).toBeLessThanOrEqual(1000);
    await wait(LENGTH_MS);
    expect(theVideo().paused).toBe(true);
    expect(heardMs() - before).toBeLessThanOrEqual(300);
  });

  test("one that was finished before stops there too", async () => {
    server.taskOf(FIRST).open = false;
    soundGoesOn();
    await openPage();
    press("Play");
    await wait(LENGTH_MS + 500);
    expect(theVideo().paused).toBe(true);
    expect(heardMs()).toBeLessThanOrEqual(300);
    press("Play");
    await wait(500);
    expect(atMs()).toBeLessThanOrEqual(500);
    expect(theVideo().paused).toBe(false);
  });

  test("one that was finished before stops at its measured end, also when the file is longer", async () => {
    server.taskOf(FIRST).open = false;
    player.endMs = LENGTH_MS + 10_000;
    await openPage(finishedOne(LENGTH_MS / 1000));
    expect(document.body).toHaveTextContent("0:00 of 0:20");
    expect(screen.getByRole("slider")).toHaveAttribute("max", "20");
    for (const _ of ["first", "again"]) {
      press("Play");
      await wait(LENGTH_MS - 500);
      expect(theVideo().paused).toBe(false);
      await wait(1000);
      expect(theVideo().paused).toBe(true);
      expect(atMs()).toBeGreaterThanOrEqual(LENGTH_MS);
      expect(atMs()).toBeLessThanOrEqual(LENGTH_MS + 300);
      expect(document.body).toHaveTextContent("0:20 of 0:20");
    }
    expect(server.calls).toEqual([]);
  });

  test("one that was finished before plays the whole file until its measured length is known", async () => {
    server.taskOf(FIRST).open = false;
    player.endMs = LENGTH_MS + 10_000;
    const { rerender } = await openPage(finishedOne(null));
    press("Play");
    await wait(LENGTH_MS + 5000);
    expect(theVideo().paused).toBe(false);
    expect(document.body).toHaveTextContent("0:25 of 0:30");
    rerender(finishedOne(LENGTH_MS / 1000));
    await wait(500);
    expect(theVideo().paused).toBe(true);
    press("Play");
    await wait(LENGTH_MS - 500);
    expect(theVideo().paused).toBe(false);
    await wait(1000);
    expect(theVideo().paused).toBe(true);
    expect(document.body).toHaveTextContent("0:20 of 0:20");
  });

  test("a length from the page changes nothing for a task that was open, also once it is finished", async () => {
    player.endMs = LENGTH_MS + 10_000;
    const { rerender } = await openPage(finishedOne(5));
    press("Start video");
    await wait(6000);
    expect(theVideo().paused).toBe(false);
    expect(document.body).toHaveTextContent("0:06 of 0:20");
    await wait(LENGTH_MS - 5000);
    expect(theVideo().paused).toBe(true);
    expect(server.reports().at(-1)?.args.positionMs).toBe(LENGTH_MS);
    expect(said()).toHaveTextContent("Done.");
    rerender(finishedOne(LENGTH_MS / 1000));
    await wait(1000);
    expect(said()).toHaveTextContent("Done.");
    expect(server.starts()).toHaveLength(1);
    expect(server.watchers.size).toBe(1);

    // Nor while nobody measured it.
    cleanup();
    player.endMs = LENGTH_MS;
    server = fakeServer();
    Object.assign(server, { lengthMs: null, finishes: false });
    await openPage(finishedOne(5));
    press("Start video");
    await wait(6000);
    expect(theVideo().paused).toBe(false);
    expect(document.body).toHaveTextContent("0:06 of 0:20");
    expect(said()).toBeEmptyDOMElement();
    expect(server.taskOf(FIRST).open).toBe(true);
  });

  test("Play right after a move back from the end never shows the start; a browser that ends far too early goes back to the furthest point", async () => {
    server.taskOf(FIRST).open = false;
    await openPage(finishedOne(LENGTH_MS / 1000));
    const slider = screen.getByRole("slider");
    const moveTo = (value: string) => {
      fireEvent.input(slider, { target: { value } });
      fireEvent.change(slider);
    };
    moveTo("20");
    await wait(50);
    expect(atMs()).toBe(LENGTH_MS);
    moveTo("6");
    expect(atMs()).toBe(LENGTH_MS);
    press("Play");
    expect(atMs()).toBe(6000);
    await wait(1000);
    expect(theVideo().paused).toBe(false);
    expect(atMs()).toBeGreaterThan(6500);
    expect(atMs()).toBeLessThanOrEqual(7000);

    // The browser ends far too early and has it all as played.
    cleanup();
    server = fakeServer();
    await startAndPlay(3000);
    const film = filmOf(theVideo());
    Object.assign(film, { at: LENGTH_MS, paused: true });
    film.parts = [[0, LENGTH_MS]];
    say(theVideo(), "timeupdate", "pause", "ended");
    await wait(LENGTH_MS * 2);
    expect(atMs()).toBe(3000 - LOOK_MS - 500);
    expect(said()).not.toHaveTextContent(/Almost|Checking|Done/);
    expect(server.taskOf(FIRST).open).toBe(true);
    expect(server.taskOf(FIRST).furthestMs).toBeLessThanOrEqual(3000);
    press("Play");
    await wait(1000);
    expect(atMs()).toBeGreaterThan(3000);
    await wait(LENGTH_MS);
    expect(said()).toHaveTextContent("Done.");
  });

  test("Play begins at the start after a move to the end, also when the browser says a hair less", async () => {
    server.taskOf(FIRST).open = false;
    player.hairMs = 0.001;
    await openPage(finishedOne(LENGTH_MS / 1000));
    fireEvent.input(screen.getByRole("slider"), { target: { value: "20" } });
    fireEvent.change(screen.getByRole("slider"));
    await wait(1000);
    expect(atMs()).toBe(LENGTH_MS - 0.001);
    press("Play");
    await wait(1000);
    expect(theVideo().paused).toBe(false);
    expect(atMs()).toBeGreaterThan(500);
    expect(atMs()).toBeLessThanOrEqual(1000);
  });

  test("it stops at the measured end of a file that is longer", async () => {
    player.endMs = LENGTH_MS + 10_000;
    await startAndPlay(LENGTH_MS + 1000);
    expect(theVideo().paused).toBe(true);
    expect(atMs()).toBeGreaterThanOrEqual(LENGTH_MS);
    expect(atMs()).toBeLessThanOrEqual(LENGTH_MS + 300);
    expect(said()).toHaveTextContent("Done.");
  });

  test("until the server says Done the page says it is checking, and Play leaves the place", async () => {
    server.finishes = false;
    player.endMs = LENGTH_MS - 200;
    soundGoesOn();
    await startAndPlay(LENGTH_MS + 500);
    expect(said()).toHaveTextContent(/^Checking…$/);
    expect(button("Play")).toHaveAttribute("aria-disabled", "true");
    player.log = [];
    press("Play");
    await wait(1000);
    expect(said()).toHaveTextContent(/^Checking…$/);
    await wait(1000);
    expect(said()).toHaveTextContent(
      /^Almost there\.This can take a while\. Keep this page open\. If you start another video first, this one isn't done yet\.$/,
    );
    press("Play");
    await wait(1000);
    expect(seeks()).toEqual([]);
    expect(count("play")).toBe(0);
    expect(atMs()).toBe(player.endMs);
    server.finishes = true;
    await wait(1500);
    expect(said()).toHaveTextContent(/^Done\./);
    expect(button("Play")).not.toHaveAttribute("aria-disabled", "true");
    press("Play");
    await wait(500);
    expect(atMs()).toBeLessThanOrEqual(500);

    // The browser ends a hair early.
    cleanup();
    server = fakeServer();
    server.finishes = false;
    player.endMs = LENGTH_MS;
    await startAndPlay(LENGTH_MS + 500);
    filmOf(theVideo()).at = LENGTH_MS - 10;
    Object.defineProperty(theVideo(), "ended", { value: true });
    await wait(300);
    expect(said()).toHaveTextContent(/^Checking…$/);
    press("Play");
    await wait(500);
    expect(atMs()).toBe(LENGTH_MS - 10);
    expect(theVideo().paused).toBe(true);
  });

  test("Play while a move waits goes by the place it moves to", async () => {
    server.taskOf(FIRST).open = false;
    await openPage();
    for (const [first, then, fromMs] of [
      ["20", "5", 5000],
      ["5", "20", 0],
    ] as const) {
      for (const value of [first, then]) {
        fireEvent.input(screen.getByRole("slider"), { target: { value } });
        fireEvent.change(screen.getByRole("slider"));
      }
      press("Play");
      await wait(1000);
      expect(theVideo().paused).toBe(false);
      expect(atMs()).toBeGreaterThan(fromMs);
      expect(atMs()).toBeLessThanOrEqual(fromMs + 1000);
      press("Pause");
    }
  });

  test("while nobody measured the length it stops at the end of the file, and Play begins at the start", async () => {
    Object.assign(server, { lengthMs: null, finishes: false });
    soundGoesOn();
    await startAndPlay(LENGTH_MS + 500);
    expect(theVideo().paused).toBe(true);
    expect(atMs()).toBe(LENGTH_MS);
    expect(said()).toBeEmptyDOMElement();
    press("Play");
    await wait(1000);
    expect(theVideo().paused).toBe(false);
    expect(atMs()).toBeLessThanOrEqual(1000);
  });

  test("a file too short to finish says so before Start and at its end, and Play begins at the start; one the server can finish gets Done", async () => {
    server.taskOf(FIRST).furthestMs = LENGTH_MS - 1100;
    player.endMs = LENGTH_MS - 1500;
    await openPage();
    expect(said()).toHaveTextContent("This video ends too early.");
    press("Start video");
    await wait(1000);
    expect(theVideo().paused).toBe(false);
    expect(said()).toBeEmptyDOMElement();
    await wait(LENGTH_MS);
    expect(atMs()).toBe(player.endMs);
    expect(said()).toHaveTextContent("This video ends too early.");
    expect(server.taskOf(FIRST).open).toBe(true);

    // Watched from the start.
    cleanup();
    server = fakeServer();
    await startAndPlay(LENGTH_MS);
    expect(atMs()).toBe(player.endMs);
    expect(said()).toHaveTextContent("This video ends too early.");
    press("Play");
    await wait(1000);
    expect(theVideo().paused).toBe(false);
    expect(atMs()).toBeGreaterThan(500);
    expect(atMs()).toBeLessThanOrEqual(1000);

    // The server can finish it.
    cleanup();
    server = fakeServer();
    server.taskOf(FIRST).furthestMs = LENGTH_MS - 100;
    player.endMs = LENGTH_MS - 500;
    await openPage();
    expect(atMs()).toBe(player.endMs);
    // The server still finishes it.
    expect(said()).toBeEmptyDOMElement();
    press("Start video");
    await wait(1000);
    expect(theVideo().paused).toBe(false);
    await wait(LENGTH_MS);
    expect(said()).toHaveTextContent("Done.");
  });

  test("when the length comes later Start plays, also with the kept place after it, and at the end it gets Done by itself", async () => {
    server.taskOf(FIRST).furthestMs = LENGTH_MS + 5000;
    player.endMs = LENGTH_MS + 5000;
    const { lengthMs } = server;
    Object.assign(server, { lengthMs: null });
    await openPage();
    Object.assign(server, { lengthMs });
    server.changed();
    await wait(1000);
    press("Start video");
    await wait(1000);
    expect(server.starts()).toHaveLength(1);
    await wait(LENGTH_MS);
    expect(said()).toHaveTextContent("Done.");

    // It comes at the end.
    cleanup();
    server = fakeServer();
    // The browser's end is a little before the measured one.
    player.endMs = LENGTH_MS - 200;
    Object.assign(server, { lengthMs: null, finishes: false });
    await startAndPlay(LENGTH_MS + 30_000);
    expect(said()).toBeEmptyDOMElement();
    Object.assign(server, { lengthMs, finishes: true });
    server.changed();
    await wait(1500);
    expect(said()).toHaveTextContent("Done.");
  });

  test("the place stays when the answer never comes", async () => {
    await startAndPlay(LENGTH_MS - 1000);
    server.answers = false;
    await wait(3000);
    press("Play");
    await wait(40_000);
    expect(seeks()).toEqual([]);
    expect(atMs()).toBe(LENGTH_MS);
    expect(theVideo().paused).toBe(true);
    expect(said()).not.toHaveTextContent("Done.");
    expect(said()).toHaveTextContent("We didn't get an answer.");
    expect(document.body).not.toHaveTextContent(LEFT);
  });
});

describe("the rules for the page", () => {
  test("1: goes to the kept place each time the file loads, and not when it can play", async () => {
    server.taskOf(FIRST).furthestMs = 8000;
    await openPage();
    expect(player.log.filter((entry) => entry.startsWith("seek"))).toEqual([
      "seek 7.75",
    ]);
    act(() => say(theVideo(), "canplay"));
    await wait(50);
    expect(count("seek")).toBe(1);
    act(() => loadFile(theVideo()));
    await wait(200);
    expect(count("seek")).toBe(2);
    expect(atMs()).toBe(7750);
  });

  test("2: looks right after a media event and not during it, once for several, the place first", async () => {
    await openPage();
    await wait(250);
    player.log = [];
    act(() => {
      theVideo().dispatchEvent(new Event("timeupdate"));
      theVideo().dispatchEvent(new Event("progress"));
      expect(player.log).toEqual([]);
      vi.advanceTimersByTime(1);
    });
    // The second time just before it counts.
    expect(player.log).toEqual(["read place", "read played", "read played"]);
  });

  test("2: a file that is emptied counts as leaving that place", async () => {
    await startAndPlay(3000);
    expect(server.reports()).toEqual([]);
    Object.assign(filmOf(theVideo()), { at: 0, paused: true, parts: [] });
    act(() => say(theVideo(), "emptied"));
    await wait(50);
    const { positionMs } = server.reports()[0]!.args;
    // As it was at the last event before.
    expect(positionMs).toBeGreaterThanOrEqual(2700);
    expect(positionMs).toBeLessThanOrEqual(3100);
  });

  test("3: looks four times a second, also while paused, and at once on waking", async () => {
    await openPage();
    const looks = async () => {
      player.log = [];
      await wait(2000);
      return count("read place");
    };
    expect(await looks()).toBe(8);
    // Nothing else tells here that the speed changed.
    hidePage(true);
    theVideo().playbackRate = 2;
    hidePage(false);
    act(() => void vi.advanceTimersByTime(1));
    expect(theVideo().playbackRate).toBe(1);
    theVideo().playbackRate = 2;
    act(() => void window.dispatchEvent(new Event("pageshow")));
    act(() => void vi.advanceTimersByTime(1));
    expect(theVideo().playbackRate).toBe(1);
  });

  test("4: sent past the furthest point, it goes back with one seek", async () => {
    await startAndPlay(3000);
    player.log = [];
    act(() => {
      theVideo().currentTime = 15;
    });
    await wait(600);
    expect(player.log.filter((entry) => entry.startsWith("seek"))).toEqual([
      "seek 15",
      expect.stringMatching(/^seek 2\./),
    ]);
    expect(atMs()).toBeLessThan(3500);
  });

  test("5: hidden or left, it stops and reports what was counted", async () => {
    const leave = [
      () => hidePage(true),
      () => act(() => void window.dispatchEvent(new Event("pagehide"))),
    ];
    for (const [i, away] of leave.entries()) {
      server.calls = [];
      hidden = false;
      await startAndPlay(3000);
      const place = atMs() - LOOK_MS;
      // Since the last look.
      playOn(200);
      away();
      // Both within the event: there may be no time after it.
      expect(theVideo().paused, `${i}`).toBe(true);
      expect(server.reports()[0]?.args.positionMs).toBe(place);
      cleanup();
      server.taskOf(FIRST).furthestMs = 0;
      player.playing.clear();
    }
  });

  test("5: it doesn't play on while hidden", async () => {
    await startAndPlay(3000);
    hidePage(true);
    await wait(100);
    void theVideo().play();
    // Within the event: a hidden page's timers can be slow.
    theVideo().dispatchEvent(new Event("play"));
    expect(theVideo().paused).toBe(true);
    await wait(50);
    expect(theVideo().paused).toBe(true);
    // What played before is saved, also when an earlier report has no answer yet.
    hidePage(false);
    press("Play");
    await wait(1000);
    server.answers = false;
    hidePage(true);
    await wait(50);
    server.calls = [];
    void theVideo().play();
    const place = atMs();
    playOn(600);
    theVideo().dispatchEvent(new Event("play"));
    await wait(50);
    expect(server.reports()[0]?.args.positionMs).toBe(place);
    server.answers = true;
    // It would end what plays in another tab.
    cleanup();
    await openPage();
    server.calls = [];
    hidePage(true);
    void theVideo().play();
    await wait(300);
    expect(theVideo().paused).toBe(true);
    expect(server.calls).toEqual([]);
    hidePage(false);
    await wait(1000);
    // Coming back plays nothing either.
    expect(theVideo().paused).toBe(true);
    expect(button("Start video")).toBeEnabled();
  });

  test("5: a play while hidden doesn't stop the ones after it", async () => {
    await startAndPlay(1000);
    hidePage(true);
    act(() => void theVideo().play());
    await wait(100);
    hidePage(false);
    press("Play");
    await wait(1000);
    expect(button("Pause")).toBeVisible();
  });

  test("6: only a press plays it", async () => {
    server.taskOf(FIRST).furthestMs = 5000;
    await openPage();
    await wait(1000);
    expect(count("play")).toBe(0);
    press("Start video");
    await wait(1000);
    press("Pause");
    await wait(1000);
    expect(theVideo().paused).toBe(true);
    press("Play");
    await wait(1000);
    act(() => loadFile(theVideo()));
    await wait(1000);
    expect(theVideo().paused).toBe(true);
    expect(count("play")).toBe(2);
  });

  test("6: what the rules say is done at once and in order", async () => {
    await startAndPlay(1000);
    player.log = [];
    hidePage(true);
    expect(player.log.filter((entry) => !entry.startsWith("read"))).toEqual([
      "pause",
      "report",
      // Its own, for a finished one.
      "pause",
    ]);
    hidePage(false);
    press("Play");
    await wait(1000);
    // Another tab starts.
    server.taskOf(FIRST).play = 2;
    server.changed();
    expect(theVideo().paused).toBe(true);
  });

  test("7: a file that didn't load gets new access and loads again, and waits for a press", async () => {
    await startAndPlay(3000);
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This video didn't load.Check the connection, then try again.",
    );
    player.log = [];
    press("Play");
    expect(count("play")).toBe(0);
    player.reachable = true;
    renew.mockImplementationOnce(async () => {
      player.log.push("renew");
      return true;
    });
    button("Try again").focus();
    press("Try again");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Play")).toHaveFocus();
    await wait(300);
    expect(
      player.log.filter((entry) => /^(renew|load|play|seek)/.test(entry)),
    ).toEqual(["renew", "load", expect.stringMatching(/^seek 2\.[67]/)]);
    press("Play");
    await wait(1000);
    expect(button("Pause")).toBeVisible();
    expect(atMs()).toBeGreaterThan(3500);
  });

  test.each([
    ["is refused", () => Promise.reject(new Error("offline")), 0],
    ["never comes", () => new Promise<boolean>(() => {}), 10_000],
  ])(
    "7: when new access %s, the message comes back, and the next try works",
    async (_, answer, afterMs) => {
      await openPage();
      player.reachable = false;
      act(() => loadFile(theVideo()));
      await wait(200);
      renew.mockImplementationOnce(answer);
      press("Try again");
      // It can't start while it waits.
      expect(screen.queryByRole("alert")).toBeNull();
      expect(button("Start video")).toHaveAttribute("aria-disabled", "true");
      await wait(afterMs + 800);
      expect(screen.getByRole("alert")).toHaveTextContent(
        "This video didn't load.",
      );
      expect(button("Start video")).toHaveAttribute("aria-disabled", "true");
      player.reachable = true;
      press("Try again");
      await wait(200);
      expect(screen.queryByRole("alert")).toBeNull();
      press("Start video");
      await wait(1000);
      expect(button("Pause")).toBeVisible();
    },
  );

  test("7: a new address that loads while it waits isn't loaded again", async () => {
    await openPage();
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
    let renewed = () => {};
    renew.mockImplementationOnce(
      () =>
        new Promise((done) => {
          renewed = () => done(true);
        }),
    );
    press("Try again");
    player.reachable = true;
    act(() => loadFile(theVideo()));
    await wait(200);
    player.log = [];
    press("Start video");
    expect(count("play")).toBe(0);
    renewed();
    await wait(100);
    expect(count("load")).toBe(0);
    press("Start video");
    await wait(1000);
    expect(button("Pause")).toBeVisible();
  });

  test("7: a new address that still loads after the wait isn't an error", async () => {
    await openPage();
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
    Object.assign(player, { reachable: true, loadMs: 3000, log: [] });
    renew.mockImplementationOnce(async () => {
      loadFile(theVideo());
      return true;
    });
    press("Try again");
    for (let gone = 0; gone < 3500; gone += 500) {
      await wait(500);
      expect(screen.queryByRole("alert")).toBeNull();
    }
    expect(count("load")).toBe(0);
    press("Start video");
    await wait(1000);
    expect(button("Pause")).toBeVisible();
  });

  test("7: while a new address still loads, the button does what it says", async () => {
    await openPage();
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
    Object.assign(player, { reachable: true, loadMs: 3000 });
    renew.mockImplementationOnce(async () => {
      loadFile(theVideo());
      return true;
    });
    press("Try again");
    await wait(500);
    expect(button("Start video")).not.toHaveAttribute("aria-disabled", "true");
    press("Start video");
    await wait(500);
    expect(button("Pause")).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("alert")).toBeNull();
    await wait(3500);
    expect(atMs()).toBeGreaterThan(500);
  });

  test("7: a new address that fails after the wait brings the message back", async () => {
    await openPage();
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
    player.loadMs = 3000;
    renew.mockImplementationOnce(async () => {
      loadFile(theVideo());
      return true;
    });
    press("Try again");
    await wait(2500);
    expect(screen.queryByRole("alert")).toBeNull();
    await wait(1000);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This video didn't load.",
    );
    expect(button("Start video")).toHaveAttribute("aria-disabled", "true");
  });

  test("7: the message goes when a file loads without a press", async () => {
    await openPage();
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
    expect(screen.getByRole("alert")).toBeVisible();
    player.reachable = true;
    act(() => loadFile(theVideo()));
    await wait(200);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("7: the keyboard keeps its place, also before the server answered", async () => {
    server.reached = false;
    player.reachable = false;
    await openPage();
    button("Try again").focus();
    press("Try again");
    expect(startButtons().onPicture).toHaveFocus();
  });

  test("7: a late answer to an earlier try doesn't disturb a later one", async () => {
    await openPage();
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
    let late = () => {};
    renew.mockImplementationOnce(
      () =>
        new Promise((done) => {
          late = () => done(true);
        }),
    );
    press("Try again");
    await wait(10_200);
    player.reachable = true;
    press("Try again");
    await wait(200);
    press("Start video");
    await wait(1000);
    player.log = [];
    late();
    await wait(1000);
    expect(count("load")).toBe(0);
    expect(button("Pause")).toBeVisible();
  });

  test("7: gone while it waits, it loads nothing any more", async () => {
    const { unmount } = await openPage();
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
    let late = () => {};
    renew.mockImplementationOnce(
      () =>
        new Promise((done) => {
          late = () => done(true);
        }),
    );
    press("Try again");
    await wait(100);
    unmount();
    await wait(100);
    expect(vi.getTimerCount()).toBe(0);
    player.log = [];
    late();
    await wait(100);
    expect(player.log).toEqual([]);
  });

  test("7: an error while playing stops it, and still shows after signing in again", async () => {
    const { rerender } = await openPage();
    press("Start video");
    await wait(1000);
    filmOf(theVideo()).error = {};
    act(() => say(theVideo(), "error"));
    await wait(50);
    expect(button("Play")).toBeVisible();
    rerender(one(FIRST, "t2"));
    await wait(50);
    expect(screen.getByRole("alert")).toBeVisible();
  });

  test("8: a changed clock on the computer changes nothing", async () => {
    await startAndPlay(3000);
    player.log = [];
    vi.setSystemTime(Date.now() - 3_600_000);
    await wait(3000);
    vi.setSystemTime(Date.now() + 7_200_000);
    await wait(3000);
    expect(count("load")).toBe(0);
    expect(server.reports()).toHaveLength(0);
    expect(button("Pause")).toBeVisible();
  });
});

describe("the page goes while it plays", () => {
  const leave = () =>
    act(() => void window.dispatchEvent(new Event("pagehide")));
  const comeBack = () => {
    hidden = false;
    act(() => void window.dispatchEvent(new Event("pageshow")));
  };
  const sent = () =>
    vi.mocked(fetch).mock.calls.map(([address, init]) => ({
      address,
      keepalive: init?.keepalive,
      ...JSON.parse(String(init?.body)),
    }));

  test.each([
    ["at once", () => {}],
    ["after it was hidden", () => hidePage(true)],
  ])("%s: the last report is sent again, the same", async (_, first) => {
    await startAndPlay(3000);
    server.answers = false;
    const place = atMs() - LOOK_MS;
    playOn(200);
    first();
    leave();
    const { args } = server.reports().at(-1)!;
    expect(args.positionMs).toBe(place);
    // The token is in the body alone.
    expect(sent()).toEqual([
      {
        address: "https://made-up.test/api/mutation",
        keepalive: true,
        path: "onboardingVideos:report",
        format: "json",
        args,
      },
    ]);
  });

  test("an earlier report without an answer doesn't hold back the last place", async () => {
    await startAndPlay(3000);
    server.answers = false;
    await wait(8000);
    expect(server.reports()).toHaveLength(1);
    const place = atMs() - LOOK_MS;
    leave();
    expect(sent().map(({ args }) => args.positionMs)).toEqual([place]);
    expect(server.taskOf(FIRST).furthestMs).toBe(place);
    // The earlier one arrives last.
    for (const arrive of server.held.reverse()) arrive();
    expect(server.taskOf(FIRST).furthestMs).toBe(place);
  });

  test("the answer to an earlier report doesn't stand for the last one", async () => {
    await startAndPlay(3000);
    server.answers = false;
    await wait(8000);
    press("Pause");
    await wait(100);
    const place = atMs();
    hidePage(true);
    expect(server.held).toHaveLength(2);
    await act(async () => server.held[0]?.());
    leave();
    expect(sent().map(({ args }) => args.positionMs)).toEqual([place]);
  });

  test("nothing is sent before it started, or when all is answered", async () => {
    await openPage();
    leave();
    comeBack();
    server.answers = false;
    press("Start video");
    await wait(300);
    leave();
    comeBack();
    act(() => server.held.forEach((arrive) => void arrive()));
    server.answers = true;
    await wait(300);
    press("Play");
    await wait(2000);
    press("Pause");
    await wait(300);
    expect(server.reports().length).toBeGreaterThan(0);
    leave();
    expect(sent()).toEqual([]);
  });

  test.each([
    ["first", true],
    ["last", false],
  ])(
    "the open connection's copy arrives %s: it counts once, and a page that comes back plays on",
    async (_, answers) => {
      await startAndPlay(3000);
      server.answers = answers;
      const place = atMs() - LOOK_MS;
      leave();
      comeBack();
      act(() => server.held.forEach((arrive) => void arrive()));
      server.answers = true;
      await wait(300);
      expect(server.copies).toEqual([
        expect.objectContaining({
          state: answers ? "repeat" : "saved",
          furthestMs: place,
        }),
      ]);
      // The page stayed after all, so what played since that look counts too.
      expect(server.taskOf(FIRST).furthestMs).toBe(place + LOOK_MS);
      expect(theVideo().paused).toBe(true);
      press("Play");
      await wait(LENGTH_MS);
      expect(screen.getByRole("status")).toHaveTextContent("Done.");
      expect(sent()).toHaveLength(1);
    },
  );

  test("when that fails too, it says nothing", async () => {
    // Not a mock: that one would catch the error itself.
    let tries = 0;
    vi.stubGlobal("fetch", async () => {
      tries += 1;
      throw new TypeError("Failed to fetch");
    });
    const said = vi.spyOn(console, "error");
    await startAndPlay(3000);
    leave();
    await wait(100);
    expect(tries).toBe(1);
    expect(said).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the watched line and going back", () => {
  const line = () => screen.getByRole("progressbar", { name: "Watched" });
  const slider = () =>
    screen.getByRole<HTMLInputElement>("slider", {
      name: "Place in the video",
    });
  const note = () => screen.getByRole("status");
  const time = () => document.querySelector(".ob-player__time");
  const key = (name: string, more = {}) =>
    fireEvent.keyDown(screen.getByRole("group"), { key: name, ...more });
  /** As the browser says it: while it moves, and when it is let go. */
  const slideTo = (value: string) => {
    fireEvent.input(slider(), { target: { value } });
    fireEvent.change(slider());
  };
  /** What the server has. */
  const kept = () => server.taskOf(FIRST).furthestMs;
  const YET =
    "You can't jump ahead the first time.Once you've watched it all, you can move around freely.";
  async function playAndLook(ms: number) {
    await startAndPlay(ms);
    player.log = [];
  }

  test.each(["onPicture", "below"] as const)(
    "the start button %s starts it once, and the focus stays in the player",
    async (which) => {
      server.reached = false;
      await openPage();
      expect(startButtons()[which]).toHaveAttribute("aria-disabled", "true");
      startButtons()[which].focus();
      fireEvent.click(startButtons()[which]);
      await wait(100);
      expect(count("play")).toBe(0);
      expect(startButtons()[which]).toHaveFocus();
      server.reached = true;
      server.changed();
      expect(startButtons()[which]).not.toHaveAttribute(
        "aria-disabled",
        "true",
      );
      const pressed = startButtons()[which];
      pressed.focus();
      fireEvent.click(pressed);
      await wait(300);
      expect(count("play")).toBe(1);
      expect(server.starts()).toHaveLength(1);
      expect(button("Pause")).toHaveFocus();
      expect(screen.queryByRole("button", { name: "Start video" })).toBeNull();
    },
  );

  test("both start buttons wait while a file that didn't load loads again", async () => {
    player.reachable = false;
    await openPage();
    expect(startButtons().below).toHaveAttribute("aria-disabled", "true");
    let answered = () => {};
    renew.mockImplementationOnce(
      () =>
        new Promise((done) => {
          answered = () => done(true);
        }),
    );
    player.reachable = true;
    press("Try again");
    await wait(100);
    expect(startButtons().below).toHaveAttribute("aria-disabled", "true");
    answered();
    await wait(300);
    expect(startButtons().below).not.toHaveAttribute("aria-disabled", "true");
  });

  test("says before it starts what somebody can and can't do", async () => {
    await openPage();
    const points = () => screen.queryAllByRole("listitem");
    expect(points().map((point) => point.textContent)).toEqual([
      "Pause or go back any time.",
      "You can't jump ahead the first time.",
      "If you leave, your place is kept.",
    ]);
    // The message comes in their place.
    fireEvent.click(line());
    expect(note()).toHaveTextContent(YET);
    expect(points()).toEqual([]);
    press("Start video");
    await wait(300);
    expect(points()).toEqual([]);
  });

  describe("the points before Start", () => {
    const POINTS = [
      "Pause or go back any time.",
      "You can't jump ahead the first time.",
      "If you leave, your place is kept.",
    ];
    /** The ones that can be seen. */
    const points = () =>
      screen.queryAllByRole("listitem").map((point) => point.textContent);
    /** They still take their room, so nothing moves. */
    const expectRoom = () =>
      expect(document.querySelectorAll(".ob-player__points li")).toHaveLength(
        POINTS.length,
      );

    test('make room for "Trying again…" until the file has come', async () => {
      player.reachable = false;
      await openPage();
      expect(points()).toEqual(POINTS);
      let answered = () => {};
      renew.mockImplementationOnce(
        () =>
          new Promise((done) => {
            answered = () => done(true);
          }),
      );
      player.reachable = true;
      press("Try again");
      // At first for the press, and then for as long as it loads.
      for (const ms of [100, 2000]) {
        await wait(ms);
        expect(note()).toHaveTextContent("Trying again…");
        expect(points()).toEqual([]);
        expectRoom();
      }
      answered();
      await wait(300);
      expect(note()).toBeEmptyDOMElement();
      expect(points()).toEqual(POINTS);
    });

    test('make room for "This video ends too early."', async () => {
      server.taskOf(FIRST).furthestMs = LENGTH_MS - 1100;
      player.endMs = LENGTH_MS - 1500;
      await openPage();
      expect(note()).toHaveTextContent("This video ends too early.");
      expect(points()).toEqual([]);
      expectRoom();
    });

    test("stay without a message, make room for the one about jumping ahead, and stay when the file fails just after it", async () => {
      await openPage();
      expect(note()).toBeEmptyDOMElement();
      expect(points()).toEqual(POINTS);
      fireEvent.click(line());
      expect(note()).toHaveTextContent(YET);
      expect(points()).toEqual([]);
      expectRoom();
      await wait(10_000);
      expect(note()).toBeEmptyDOMElement();
      expect(points()).toEqual(POINTS);
      fireEvent.click(line());
      expect(points()).toEqual([]);
      player.reachable = false;
      act(() => loadFile(theVideo()));
      await wait(200);
      expect(screen.getByRole("alert")).toHaveTextContent(
        "This video didn't load.",
      );
      expect(note()).toBeEmptyDOMElement();
      expect(points()).toEqual(POINTS);
    });
  });

  test("a press ahead on the line says why not, and the video plays on where it was", async () => {
    await playAndLook(6000);
    expect(note()).toBeEmptyDOMElement();
    const place = atMs();
    fireEvent.click(line());
    expect(note()).toHaveTextContent(YET);
    await wait(1000);
    expect(seeks()).toEqual([]);
    expect(atMs()).toBe(place + 1000);
    await wait(3500);
    expect(note()).toHaveTextContent(YET);
    await wait(1000);
    expect(note()).toBeEmptyDOMElement();
    expect(count("pause")).toBe(0);
  });

  test("Right at the watched point does the same", async () => {
    await playAndLook(6000);
    const place = atMs();
    key("ArrowRight");
    expect(note()).toHaveTextContent(YET);
    await wait(1000);
    expect(seeks()).toEqual([]);
    expect(atMs()).toBe(place + 1000);
  });

  test("the room for the note is there before it comes", async () => {
    await startAndPlay(1000);
    const room = note().previousElementSibling;
    expect(room).toHaveAttribute("aria-hidden", "true");
    expect(room).toHaveTextContent(YET);
  });

  test("Left goes back 10 seconds, and Right the same only up to the watched point", async () => {
    await playAndLook(13_000);
    press("Pause");
    await wait(100);
    player.log = [];
    key("ArrowLeft");
    await wait(300);
    expect(atMs()).toBe(3000);
    key("ArrowRight");
    await wait(100);
    // As far as the rules let it, so that they don't bring it back.
    expect(atMs()).toBe(12_750);
    expect(seeks()).toEqual(["seek 3", "seek 12.75"]);
    expect(note()).toBeEmptyDOMElement();
    key("ArrowRight");
    await wait(100);
    expect(seeks()).toHaveLength(2);
    expect(note()).toHaveTextContent(YET);
  });

  test("Back 10 seconds goes back with one seek, not under the start, and plays on", async () => {
    await playAndLook(12_000);
    press("Back 10 seconds");
    // At once, before the rules hear of it.
    expect(time()).toHaveTextContent("0:02 of 0:20");
    await wait(1000);
    expect(seeks()).toEqual(["seek 2"]);
    expect(atMs()).toBe(3000);
    press("Back 10 seconds");
    await wait(1000);
    expect(seeks()).toEqual(["seek 2", "seek 0"]);
    expect(theVideo().paused).toBe(false);
    expect(server.starts()).toHaveLength(1);
  });

  test("watching a part again adds nothing, and the furthest point stays", async () => {
    await startAndPlay(12_000);
    press("Back 10 seconds");
    await wait(8000);
    expect(atMs()).toBe(10_000);
    expect(kept()).toBe(12_000 - LOOK_MS);
    expect(line()).toHaveAttribute("aria-valuetext", "Watched 0:12 of 0:20");
    expect(time()).toHaveTextContent("0:10 of 0:20");
    expect(document.body).toHaveTextContent("8 sec left");
    hidePage(true);
    expect(kept()).toBe(12_000 - LOOK_MS);
    expect(
      server.reports().every(({ args }) => args.positionMs <= 12_000),
    ).toBe(true);
  });

  test("the slider goes there once, when it is let go", async () => {
    await playAndLook(12_000);
    expect(line()).not.toHaveAttribute("tabindex");
    expect(Number(slider().max)).toBeCloseTo(12, 0);
    expect(Number(slider().max)).toBeLessThanOrEqual(12);
    for (const value of ["9", "7", "4.5678"]) {
      fireEvent.input(slider(), { target: { value } });
      await wait(100);
    }
    expect(seeks()).toEqual([]);
    // It follows the finger, not the video.
    expect(slider()).toHaveValue("4.5678");
    expect(time()).toHaveTextContent("0:04 of 0:20");
    fireEvent.change(slider());
    await wait(1000);
    expect(seeks()).toEqual(["seek 4.567"]);
    expect(atMs()).toBe(5567);
    // It follows the video again.
    expect(Number(slider().value)).toBeCloseTo(5.5, 0);
    // It played on while the slider was held.
    expect(kept()).toBe(12_300);
  });

  test("the slider let go at its end stays inside the watched part", async () => {
    await playAndLook(12_000);
    fireEvent.input(slider(), { target: { value: "3" } });
    slideTo("99");
    await wait(100);
    expect(seeks()).toHaveLength(1);
    expect(atMs()).toBeLessThanOrEqual(12_000);
    expect(note()).toBeEmptyDOMElement();
  });

  test.each(["pointerUp", "pointerCancel"] as const)(
    "the slider let go where it was follows the video again: %s",
    async (letGo) => {
      await playAndLook(6000);
      fireEvent.input(slider(), { target: { value: "2" } });
      fireEvent[letGo](slider());
      await wait(1000);
      expect(seeks()).toEqual([]);
      expect(time()).toHaveTextContent("0:07 of 0:20");
    },
  );

  const letGoPastTheEnd = () => {
    fireEvent.input(slider(), { target: { value: "99" } });
    fireEvent.pointerUp(slider(), { clientX: 1 });
    fireEvent.change(slider());
  };
  test.each<[step: string, take: () => void, moves: number]>([
    ["Back 10 seconds", () => press("Back 10 seconds"), 1],
    ["the left arrow", () => key("ArrowLeft"), 1],
    ["the right arrow at the watched point", () => key("ArrowRight"), 0],
    ["End there", () => fireEvent.keyDown(slider(), { key: "End" }), 0],
    ["a press ahead on the line", () => fireEvent.click(line()), 0],
    ["the slider let go further back", () => slideTo("5"), 1],
    ["the slider let go past the end", letGoPastTheEnd, 0],
  ])("%s moves the video once at most", async (_, take, moves) => {
    await playAndLook(12_000);
    take();
    expect(seeks()).toHaveLength(moves);
    await wait(1000);
    expect(seeks()).toHaveLength(moves);
  });

  test("the slider let go past the end from further back moves the video once, with the note", async () => {
    await playAndLook(12_000);
    key("ArrowLeft");
    await wait(1000);
    player.log = [];
    letGoPastTheEnd();
    expect(note()).toHaveTextContent(YET);
    expect(seeks()).toHaveLength(1);
    await wait(1000);
    expect(seeks()).toHaveLength(1);
  });

  test("quick moves go one at a time, and end where the last one asked", async () => {
    await playAndLook(12_000);
    slideTo("11.5");
    key("ArrowLeft");
    key("ArrowLeft");
    expect(seeks()).toEqual(["seek 11.5"]);
    expect(time()).toHaveTextContent("0:00 of 0:20");
    await wait(200);
    expect(seeks()).toEqual(["seek 11.5"]);
    await wait(100);
    expect(seeks()).toEqual(["seek 11.5", "seek 0"]);
    await wait(1000);
    expect(seeks()).toHaveLength(2);
    expect(count("load")).toBe(0);
  });

  test("Back pressed on at the start asks for the start once", async () => {
    await playAndLook(12_000);
    press("Back 10 seconds");
    await wait(300);
    press("Back 10 seconds");
    // Every press comes while the video still moves there.
    act(() => {
      for (let i = 0; i < 10; i++) {
        if (filmOf(theVideo()).seeking) key("ArrowLeft");
        vi.advanceTimersToNextTimer();
      }
    });
    expect(seeks()).toEqual(["seek 2", "seek 0"]);
    await wait(1000);
    expect(seeks()).toHaveLength(2);
    expect(atMs()).toBeLessThan(1500);
    expect(theVideo().paused).toBe(false);
  });

  test("a move waits until the one before it has ended", async () => {
    await playAndLook(12_000);
    const meanwhile: string[] = [];
    theVideo().addEventListener(
      "seeking",
      () => {
        key("ArrowLeft");
        meanwhile.push(...seeks());
      },
      { once: true },
    );
    key("ArrowLeft");
    await wait(200);
    expect(meanwhile).toEqual(["seek 2"]);
    expect(seeks()).toEqual(["seek 2"]);
    await wait(100);
    expect(seeks()).toEqual(["seek 2", "seek 0"]);
    await wait(1000);
    // Almost all of the rest, counted from the moment that a move ended.
    slideTo("9");
    act(() => {
      while (theVideo().seeking) vi.advanceTimersByTime(1);
    });
    slideTo("5");
    act(() => void vi.advanceTimersByTime(240));
    expect(seeks()).toEqual(["seek 2", "seek 0", "seek 9"]);
    await wait(50);
    expect(seeks()).toEqual(["seek 2", "seek 0", "seek 9", "seek 5"]);
  });

  test("a move that takes long is waited for, and then the video rests too", async () => {
    await playAndLook(12_000);
    player.move = "never ends";
    slideTo("5");
    slideTo("3");
    await wait(1000);
    expect(seeks()).toEqual(["seek 5"]);
    await wait(1900);
    expect(seeks()).toEqual(["seek 5"]);
    say(theVideo(), "seeked");
    await wait(200);
    expect(seeks()).toEqual(["seek 5"]);
    await wait(100);
    expect(seeks()).toEqual(["seek 5", "seek 3"]);
    // Nothing waits this time, and it takes longer than a move is waited for.
    await wait(3500);
    say(theVideo(), "seeked");
    slideTo("1");
    await wait(200);
    expect(seeks()).toHaveLength(2);
    await wait(100);
    expect(seeks()).toEqual(["seek 5", "seek 3", "seek 1"]);
  });

  test("a slow move that is asked for again is still waited for, and the rest too", async () => {
    await playAndLook(12_000);
    press("Pause");
    await wait(100);
    player.move = "never ends";
    slideTo("5");
    await wait(1000);
    slideTo("5");
    await wait(2500);
    // It is on its way there for longer than a move is waited for.
    expect(seeks()).toEqual(["seek 5"]);
    slideTo("3");
    say(theVideo(), "seeked");
    await wait(200);
    expect(seeks()).toEqual(["seek 5"]);
    await wait(100);
    expect(seeks()).toEqual(["seek 5", "seek 3"]);
  });

  test.each([50, 100, 200])(
    "a press %i ms after a move ended waits a moment, and only the last one goes",
    async (ms) => {
      await playAndLook(12_000);
      slideTo("9");
      await wait(ms);
      expect(theVideo().seeking).toBe(false);
      slideTo("7");
      slideTo("5");
      expect(time()).toHaveTextContent("0:05 of 0:20");
      await wait(200 - ms);
      expect(seeks()).toEqual(["seek 9"]);
      await wait(100);
      expect(seeks()).toEqual(["seek 9", "seek 5"]);
    },
  );

  test("the left arrow held down counts no more than what played", async () => {
    await playAndLook(6000);
    player.tooSoonMs = 80;
    for (let i = 0; i < 240; i++) {
      key("ArrowLeft", { repeat: true });
      await wait(50);
    }
    expect(line()).toHaveAttribute("aria-valuetext", "Watched 0:06 of 0:20");
    slideTo("99");
    await wait(2000);
    expect(Number(slider().max)).toBeLessThan(8);
    await wait(3000);
    expect(Number(slider().max)).toBeLessThan(11);
    expect(kept()).toBeLessThan(11_000);
    expect(count("load")).toBe(0);
  });

  test.each([15, 19.9])(
    "a jump to %f right after a move ended goes back at once, and counts nothing",
    async (to) => {
      await playAndLook(6000);
      player.tooSoonMs = 80;
      key("ArrowLeft");
      await wait(50);
      act(() => {
        theVideo().currentTime = to;
      });
      const watched = () => line().getAttribute("aria-valuetext");
      const all = [
        "seek 0",
        `seek ${to}`,
        expect.stringMatching(/^seek 5\.[34]/),
      ];
      await wait(50);
      expect(seeks()).toEqual(all);
      expect(watched()).toBe("Watched 0:06 of 0:20");
      await wait(550);
      expect(note()).toHaveTextContent(YET);
      expect(seeks()).toEqual(all);
      expect(atMs()).toBeLessThan(6000);
      expect(watched()).toBe("Watched 0:06 of 0:20");
      expect(kept()).toBeLessThanOrEqual(6000);
      expect(note()).not.toHaveTextContent("Done.");
    },
  );

  test.each([
    ["says nothing", 600],
    ["never ends", 3300],
  ] as const)("a move that %s doesn't stop the next one", async (move, ms) => {
    await playAndLook(12_000);
    press("Pause");
    await wait(100);
    player.log = [];
    player.move = move;
    slideTo("5");
    slideTo("3");
    expect(seeks()).toEqual(["seek 5"]);
    player.move = "ends";
    await wait(ms);
    expect(seeks()).toEqual(["seek 5", "seek 3"]);
    slideTo("4");
    await wait(ms);
    expect(seeks()).toEqual(["seek 5", "seek 3", "seek 4"]);
    expect(count("load")).toBe(0);
  });

  test("it never goes closer to the furthest point than the rules allow", async () => {
    server.taskOf(FIRST).furthestMs = 5000.6;
    await openPage();
    await wait(300);
    player.log = [];
    key("ArrowLeft");
    await wait(300);
    key("ArrowRight");
    await wait(300);
    expect(seeks()).toEqual(["seek 0", "seek 4.75"]);
  });

  test("Right from further back that asks for more goes as far as it can, with the note", async () => {
    await playAndLook(12_000);
    key("ArrowLeft");
    await wait(1000);
    player.log = [];
    key("ArrowRight");
    expect(note()).toHaveTextContent(YET);
    await wait(100);
    expect(seeks()).toEqual([expect.stringMatching(/^seek 11\.[67]/)]);
  });

  test("the slider pulled past its end says why not, also when the video has got there since", async () => {
    await playAndLook(12_000);
    const box = vi.spyOn(slider(), "getBoundingClientRect");
    box.mockReturnValue(new DOMRect(0, 0, 100, 20));
    fireEvent.pointerDown(slider(), { clientX: 100 });
    fireEvent.pointerMove(slider(), { clientX: 106 });
    box.mockReturnValue(new DOMRect(0, 0, 120, 20));
    fireEvent.pointerUp(slider(), { clientX: 106 });
    fireEvent.change(slider());
    expect(note()).toHaveTextContent(YET);
    expect(seeks()).toEqual([]);
  });

  test("Right shows the note only once the server has answered", async () => {
    server.reached = false;
    await openPage();
    key("ArrowRight");
    expect(note()).toBeEmptyDOMElement();
    const task = server.taskOf(FIRST);
    server.reached = true;
    for (const [open, says] of [
      [false, "This task no longer has to be done."],
      [true, ""],
    ] as const) {
      task.open = open;
      server.changed();
      expect(note().textContent).toBe(says);
    }
    key("ArrowRight");
    expect(note()).toHaveTextContent(YET);
  });

  const failNow = () => {
    filmOf(theVideo()).error = {};
    fireEvent(theVideo(), new Event("error"));
  };
  const failToLoad = () => {
    player.reachable = false;
    act(() => theVideo().load());
  };
  test.each([
    ["didn't load", failToLoad],
    ["stopped with an error", failNow],
  ])("Back leaves the place as it is when the video %s", async (_, fail) => {
    await playAndLook(12_000);
    fail();
    await wait(300);
    // The browser can have a part of the file from before.
    filmOf(theVideo()).ready = 1;
    player.log = [];
    const place = time()?.textContent;
    press("Back 10 seconds");
    key("ArrowLeft");
    await wait(300);
    expect(seeks()).toEqual([]);
    expect(time()).toHaveTextContent(place ?? "");
  });

  test.each([
    ["at its end", "99", 0, 3000],
    ["just past the dot's place there", "11", 110, 0],
  ])("the slider let go %s says why not", async (_, value, clientX, ms) => {
    await playAndLook(12_000);
    // The line begins at 8, so that point is at 108.
    vi.spyOn(slider(), "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 116, 44),
    );
    vi.spyOn(
      slider().parentElement as HTMLElement,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(8, 0, 184, 44));
    fireEvent.input(slider(), { target: { value } });
    await wait(ms);
    fireEvent.pointerUp(slider(), { clientX });
    fireEvent.change(slider());
    expect(note()).toHaveTextContent(YET);
    await wait(300);
    expect(seeks()).toEqual([]);
  });

  const finger = (at: object) => ({ pointerType: "touch", ...at });
  test("nothing moves while a finger scrolls the page from the slider", async () => {
    await playAndLook(12_000);
    press("Pause");
    await wait(300);
    const place = slider().value;
    fireEvent.pointerDown(slider(), finger({ clientX: 50, clientY: 50 }));
    fireEvent.input(slider(), { target: { value: "3" } });
    fireEvent.pointerMove(slider(), finger({ clientX: 52, clientY: 60 }));
    expect(slider()).toHaveValue(place);
    expect(time()).toHaveTextContent("0:12 of 0:20");
    fireEvent.pointerCancel(slider());
    await wait(300);
    expect(slider()).toHaveValue(place);
    expect(seeks()).toEqual([]);
  });

  test("the dot follows a finger that goes sideways, and a tap goes there too", async () => {
    await playAndLook(12_000);
    fireEvent.pointerDown(slider(), finger({ clientX: 50, clientY: 50 }));
    fireEvent.input(slider(), { target: { value: "6" } });
    fireEvent.pointerMove(slider(), finger({ clientX: 56, clientY: 52 }));
    expect(slider()).toHaveValue("6");
    fireEvent.input(slider(), { target: { value: "4" } });
    expect(time()).toHaveTextContent("0:04 of 0:20");
    fireEvent.pointerUp(slider(), finger({ clientX: 0 }));
    fireEvent.change(slider());
    expect(seeks()).toEqual(["seek 4"]);
    await wait(300);
    fireEvent.pointerDown(slider(), finger({ clientX: 50, clientY: 50 }));
    fireEvent.input(slider(), { target: { value: "3" } });
    fireEvent.pointerUp(slider(), finger({ clientX: 0 }));
    // Some browsers say this too.
    fireEvent.change(slider());
    await wait(300);
    expect(seeks()).toEqual(["seek 4", "seek 3"]);
  });

  test("a tap goes there also when the browser says nothing after it", async () => {
    await playAndLook(12_000);
    vi.spyOn(slider(), "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 116, 44),
    );
    const at = finger({ clientX: 30, clientY: 20 });
    fireEvent.pointerDown(slider(), at);
    fireEvent.input(slider(), { target: { value: "3" } });
    fireEvent.pointerUp(slider(), at);
    await wait(300);
    expect(seeks()).toEqual(["seek 3"]);
    expect(note()).toBeEmptyDOMElement();
  });

  test("it says nothing about jumping ahead while there is no video", async () => {
    await playAndLook(12_000);
    const all = () => {
      fireEvent.click(line());
      key("ArrowRight");
      fireEvent.keyDown(slider(), { key: "End" });
      letGoPastTheEnd();
    };
    failNow();
    all();
    await wait(100);
    all();
    expect(note()).toBeEmptyDOMElement();
    let answered = () => {};
    renew.mockImplementationOnce(
      () =>
        new Promise((done) => {
          answered = () => done(true);
        }),
    );
    press("Try again");
    await wait(100);
    all();
    // The file can be there before the answer.
    act(() => loadFile(theVideo()));
    await wait(200);
    all();
    expect(note().textContent).toBe("Trying again…");
    answered();
    await wait(500);
    all();
    expect(note()).toHaveTextContent(YET);
  });

  test("it says nothing about jumping ahead before the file is there", async () => {
    server.taskOf(FIRST).furthestMs = 12_000;
    player.loadMs = 1000;
    await openPage();
    key("ArrowRight");
    fireEvent.click(line());
    await wait(100);
    expect(note()).toBeEmptyDOMElement();
    await wait(1000);
    key("ArrowRight");
    expect(note()).toHaveTextContent(YET);
  });

  test("right after a move to the watched point, the right arrow says why not", async () => {
    await playAndLook(12_000);
    key("ArrowLeft");
    slideTo("99");
    expect(note()).toBeEmptyDOMElement();
    key("ArrowRight");
    expect(note()).toHaveTextContent(YET);
    await wait(300);
    expect(seeks()).toEqual([
      "seek 2",
      expect.stringMatching(/^seek 11\.[67]/),
    ]);
  });

  test("a move right after the video was brought back waits for that", async () => {
    await playAndLook(12_000);
    act(() => {
      theVideo().currentTime = 15;
    });
    act(() => {
      for (let i = 0; i < 40 && seeks().length < 2; i++)
        vi.advanceTimersToNextTimer();
    });
    key("ArrowLeft");
    expect(seeks()).toHaveLength(2);
    await wait(200);
    expect(seeks()).toHaveLength(2);
    await wait(100);
    expect(seeks()).toEqual([
      "seek 15",
      expect.stringMatching(/^seek 11\./),
      expect.stringMatching(/^seek 1\./),
    ]);
    await wait(1000);
    expect(seeks()).toHaveLength(3);
    expect(count("load")).toBe(0);
  });

  test("the line still moves the video when it was sent on before the file was there", async () => {
    player.loadMs = 1000;
    await openPage();
    server.taskOf(FIRST).furthestMs = 12_000;
    server.changed();
    expect(seeks()).toHaveLength(1);
    await wait(1000);
    slideTo("5");
    await wait(50);
    expect(seeks().at(-1)).toBe("seek 5");
    expect(atMs()).toBe(5000);
  });

  test("a move that still waits is dropped when the file loads again", async () => {
    await playAndLook(12_000);
    slideTo("5");
    slideTo("3");
    fireEvent(theVideo(), new Event("emptied"));
    expect(seeks()).toEqual(["seek 5"]);
    slideTo("4");
    expect(seeks()).toEqual(["seek 5", "seek 4"]);
    await wait(100);
    expect(seeks()).toHaveLength(2);
    await wait(500);
    expect(seeks()).toHaveLength(2);
  });

  test("after the file loads again the video rests from its next move on", async () => {
    await playAndLook(12_000);
    slideTo("5");
    await wait(200);
    fireEvent(theVideo(), new Event("emptied"));
    slideTo("4");
    slideTo("3");
    await wait(200);
    expect(seeks()).toEqual(["seek 5", "seek 4"]);
    await wait(100);
    expect(seeks()).toEqual(["seek 5", "seek 4", "seek 3"]);
  });

  test("a move that still waits is dropped when the player closes", async () => {
    await playAndLook(12_000);
    slideTo("5");
    slideTo("3");
    await wait(100);
    cleanup();
    await wait(1000);
    expect(seeks()).toEqual(["seek 5"]);
  });

  test("a jump some other way goes back, and says why", async () => {
    await playAndLook(6000);
    act(() => {
      theVideo().currentTime = 15;
    });
    await wait(500);
    expect(note()).toHaveTextContent(YET);
    expect(line()).toHaveAttribute("aria-valuetext", "Watched 0:06 of 0:20");
    expect(kept()).toBeLessThan(7000);
    await wait(500);
    // Also a jump to the very end, and the video plays on. The second one comes
    // right after a move, so going back waits a moment.
    player.soundMs = 30_000;
    for (const before of [500, 50]) {
      await wait(before);
      act(() => {
        theVideo().currentTime = 20;
      });
      await wait(1000);
      expect(atMs()).toBeLessThan(9000);
      expect(theVideo().paused).toBe(false);
      key("ArrowLeft");
    }
  });

  test("the slider takes the arrow keys as the player does, and other keys as they are", async () => {
    await playAndLook(12_000);
    expect(fireEvent.keyDown(slider(), { key: "ArrowLeft" })).toBe(false);
    await wait(50);
    expect(seeks()).toEqual(["seek 2"]);
    for (const name of ["Home", "ArrowUp", "Tab", " "]) {
      expect(fireEvent.keyDown(slider(), { key: name }), name).toBe(true);
    }
    for (const held of ["altKey", "ctrlKey", "metaKey"]) {
      expect(key("ArrowLeft", { [held]: true }), held).toBe(true);
    }
    expect(seeks()).toHaveLength(1);
  });

  test.each(["End", "ArrowUp", "PageUp"])(
    "%s on the slider at the watched point says why not, and further back the browser moves it",
    async (name) => {
      await playAndLook(12_000);
      const place = atMs();
      expect(fireEvent.keyDown(slider(), { key: name })).toBe(false);
      expect(note()).toHaveTextContent(YET);
      await wait(1000);
      expect(seeks()).toEqual([]);
      expect(atMs()).toBe(place + 1000);
      expect(key(name), "not on the slider").toBe(true);
      await wait(5000);
      slideTo("16");
      await wait(100);
      expect(fireEvent.keyDown(slider(), { key: name })).toBe(true);
      expect(note()).toBeEmptyDOMElement();
    },
  );

  test("half a second before the watched point is still at it", async () => {
    await playAndLook(13_000);
    press("Pause");
    await wait(100);
    for (const [place, prevented] of [
      ["12.45", false],
      ["12.55", true],
    ] as const) {
      slideTo(place);
      await wait(100);
      const went = fireEvent.keyDown(slider(), { key: "End" });
      expect(!went, place).toBe(prevented);
    }
  });

  test("a press on the slider says nothing", async () => {
    await playAndLook(6000);
    fireEvent.click(slider());
    expect(note()).toBeEmptyDOMElement();
  });

  test("the slider goes there once when the finger is up before it says so", async () => {
    await playAndLook(12_000);
    fireEvent.input(slider(), { target: { value: "4" } });
    fireEvent.pointerUp(slider());
    fireEvent.change(slider());
    await wait(1000);
    expect(seeks()).toEqual(["seek 4"]);
    expect(atMs()).toBe(5000);
  });

  test("the slider pulled past the watched point says why not, and the video plays on", async () => {
    await playAndLook(12_000);
    // In here everything is at 0, so 1 is past its right side.
    fireEvent.input(slider(), { target: { value: "12" } });
    await wait(1250);
    expect(note()).toBeEmptyDOMElement();
    fireEvent.pointerUp(slider(), { clientX: 1 });
    fireEvent.change(slider());
    expect(note()).toHaveTextContent(YET);
    await wait(1000);
    expect(seeks()).toEqual([]);
    expect(time()).toHaveTextContent("0:14 of 0:20");
    // The next one counts again.
    slideTo("3");
    await wait(300);
    expect(seeks()).toEqual(["seek 3"]);
    // From further back it goes as far as somebody can.
    fireEvent.input(slider(), { target: { value: "99" } });
    fireEvent.pointerUp(slider(), { clientX: 1 });
    fireEvent.change(slider());
    await wait(100);
    expect(seeks()).toHaveLength(2);
    expect(time()).toHaveTextContent("0:14 of 0:20");
    expect(note()).toHaveTextContent(YET);
  });

  test("a finger that scrolls the page from the slider moves nothing", async () => {
    await playAndLook(12_000);
    fireEvent.input(slider(), { target: { value: "2" } });
    fireEvent.pointerCancel(slider());
    // The browser says this only when the finger is up.
    await wait(400);
    fireEvent.change(slider());
    await wait(1000);
    expect(seeks()).toEqual([]);
    expect(note()).toBeEmptyDOMElement();
    expect(time()).toHaveTextContent("0:13 of 0:20");
  });

  test("another sign-in lets go of the slider", async () => {
    const { rerender } = await openPage();
    press("Start video");
    await wait(6250);
    fireEvent.input(slider(), { target: { value: "2" } });
    expect(time()).toHaveTextContent("0:02 of 0:20");
    // Until the answer nothing was watched, so the slider goes.
    server.reached = false;
    rerender(one(FIRST, "t2"));
    expect(screen.queryByRole("slider")).toBeNull();
    server.reached = true;
    server.changed();
    await wait(300);
    expect(time()).toHaveTextContent("0:06 of 0:20");
  });

  test("Enter held down on a button presses it once", async () => {
    await startAndPlay(1000);
    const down = (more = {}) =>
      fireEvent.keyDown(button("Pause"), { key: "Enter", ...more });
    expect(down()).toBe(true);
    expect(down({ repeat: true })).toBe(false);
    expect(key("Tab", { repeat: true })).toBe(true);
  });

  test("it promises no end for a video without a length, or for a task that was closed", async () => {
    const END = "It marks itself done at the end.";
    await startAndPlay(6000);
    expect(document.body).toHaveTextContent(END);
    server.taskOf(FIRST).open = false;
    server.changed();
    await wait(100);
    expect(document.body).not.toHaveTextContent(END);
    expect(document.body).not.toHaveTextContent("sec left");
    cleanup();
    server.taskOf(FIRST).open = true;
    Object.assign(server, { lengthMs: null });
    await startAndPlay(1000);
    expect(document.body).not.toHaveTextContent(END);
  });

  test("a press inside the player leaves the arrow keys working", async () => {
    await startAndPlay(1000);
    // Safari focuses no button on a press, but what is around it.
    const box = screen.getByRole("group");
    box.focus();
    expect(box).toHaveFocus();
    expect(box).toHaveAttribute("tabindex", "-1");
  });

  test("nothing moves before the server answered, or without a file", async () => {
    server.reached = false;
    await openPage();
    const box = screen.getByRole("group");
    const all = () => {
      fireEvent.click(screen.getByRole("button", { name: "Back 10 seconds" }));
      fireEvent.keyDown(box, { key: "ArrowLeft" });
    };
    player.log = [];
    all();
    server.reached = true;
    player.reachable = false;
    act(() => loadFile(theVideo()));
    all();
    server.changed();
    await wait(300);
    all();
    expect(seeks()).toEqual([]);
    expect(screen.queryByRole("slider")).toBeNull();
  });

  test("a kept place shows before it starts, and somebody can go back from it", async () => {
    server.taskOf(FIRST).furthestMs = 8000;
    await openPage();
    expect(line()).toHaveAttribute("aria-valuetext", "Watched 0:08 of 0:20");
    expect(line()).toHaveAttribute("aria-valuenow", "8");
    expect(line()).toHaveAttribute("aria-valuemax", "20");
    slideTo("3");
    await wait(300);
    expect(atMs()).toBe(3000);
    expect(theVideo().paused).toBe(true);
  });

  test("a finished one can be moved around freely, and reports nothing", async () => {
    await startAndPlay(LENGTH_MS + 100);
    const reports = server.reports().length;
    expect(document.body).not.toHaveTextContent("It marks itself done");
    slideTo("4");
    await wait(300);
    expect(atMs()).toBe(4000);
    fireEvent.keyDown(slider(), { key: "ArrowRight" });
    await wait(100);
    expect(atMs()).toBe(14_000);
    expect(time()).toHaveTextContent("0:14 of 0:20");
    expect(note()).toHaveTextContent("Done.");
    key("ArrowRight");
    await wait(100);
    key("ArrowRight");
    expect(time()).toHaveTextContent("0:20 of 0:20");
    expect(note()).not.toHaveTextContent("jump ahead");
    expect(server.reports()).toHaveLength(reports);
  });

  test("one that was finished before can be moved around freely too", async () => {
    server.taskOf(FIRST).open = false;
    await openPage();
    slideTo("15");
    await wait(300);
    expect(atMs()).toBe(15_000);
    expect(slider().max).toBe("20");
  });

  test("one that was closed halfway says how much was watched, not all of it", async () => {
    await startAndPlay(6000);
    const shows = () => [
      line().getAttribute("aria-valuetext"),
      line().getAttribute("aria-valuenow"),
      line().querySelector("span")?.style.width,
    ];
    const before = shows();
    expect(before.slice(0, 2)).toEqual(["Watched 0:06 of 0:20", "6"]);
    server.taskOf(FIRST).open = false;
    server.changed();
    await wait(100);
    expect(shows()).toEqual(before);
    expect(note()).toHaveTextContent(/^This task no longer has to be done\.$/);
    // Nothing counts any more, so somebody can move around.
    slideTo("15");
    await wait(100);
    expect(atMs()).toBe(15_000);
    expect(slider().max).toBe("20");
    expect(slider().style.width).toContain("100%");
    expect(shows()).toEqual(before);
  });

  test("one that was closed before says nothing about how much was watched", async () => {
    server.taskOf(FIRST).open = false;
    await openPage();
    expect(line()).not.toHaveAttribute("aria-valuetext");
    expect(line()).not.toHaveAttribute("aria-valuenow");
    expect(line().querySelector("span")).toHaveStyle({ width: "0%" });
  });

  test("a length between two seconds ends at the same second it names", async () => {
    server.lengthMs = 20_600;
    player.endMs = 20_600;
    await startAndPlay(20_700);
    expect(line()).toHaveAttribute("aria-valuetext", "Watched 0:21 of 0:21");
    expect(time()).toHaveTextContent("0:21 of 0:21");
  });

  test("Play under the video starts nothing before the server answered, without an address, or while it waits for a new one", async () => {
    server.reached = false;
    const { rerender } = await openPage();
    press("Play");
    server.reached = true;
    server.changed();
    const files = { video: undefined };
    rerender(cloneElement(one(), { files }));
    press("Play");
    rerender(one());
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(300);
    renew.mockImplementationOnce(() => new Promise(() => {}));
    press("Try again");
    filmOf(theVideo()).error = null;
    press("Play");
    await wait(100);
    expect(count("play")).toBe(0);
  });

  test.each([
    [57_000, 20_000, "Watched 0:20 of 0:57", "37 sec left"],
    [97_000, 20_000, "Watched 0:20 of 1:37", "1 min 17 sec left"],
    [80_000, 20_000, "Watched 0:20 of 1:20", "1 min 0 sec left"],
    [840_000, 605_000, "Watched 10:05 of 14:00", "3 min 55 sec left"],
  ])(
    "of %i ms with %i watched it says how much is left",
    async (lengthMs, furthestMs, watched, left) => {
      Object.assign(server, { lengthMs });
      player.endMs = lengthMs;
      server.taskOf(FIRST).furthestMs = furthestMs;
      await openPage();
      press("Start video");
      await wait(100);
      expect(line()).toHaveAttribute("aria-valuetext", watched);
      expect(screen.getByText(left)).toBeVisible();
      expect(
        screen.getByText("It marks itself done at the end."),
      ).toBeVisible();
    },
  );

  test.each([
    ["at once", 0],
    ["a little later", 1000],
  ])(
    "leaving %s after going back keeps the furthest point, and sends it first",
    async (_, later) => {
      await startAndPlay(6000);
      server.answers = false;
      await wait(6000);
      press("Back 10 seconds");
      await wait(later);
      act(() => void window.dispatchEvent(new Event("pagehide")));
      expect(kept()).toBe(12_000 - LOOK_MS);
      // The earlier ones arrive after it.
      act(() => server.held.forEach((arrive) => void arrive()));
      expect(kept()).toBe(12_000 - LOOK_MS);
      server.answers = true;
      cleanup();
      await openPage();
      expect(atMs()).toBe(11_750 - LOOK_MS);
    },
  );
});

describe("following the place of the video", () => {
  const press10Back = () =>
    void fireEvent.keyDown(screen.getByRole("group"), { key: "ArrowLeft" });
  const moveTo = (seconds: number) =>
    act(() => {
      theVideo().currentTime = seconds;
    });
  const speed = (rate: number) =>
    act(() => {
      theVideo().playbackRate = rate;
      theVideo().dispatchEvent(new Event("ratechange"));
    });
  const film = (now: Partial<Film>) =>
    void Object.assign(filmOf(theVideo()), now);
  const leave = () =>
    act(() => void window.dispatchEvent(new Event("pagehide")));
  /** How far it counted, as the server hears it when the page is left. */
  const counted = () => {
    leave();
    return Math.max(...server.reports().map(({ args }) => args.positionMs));
  };

  test.each<[what: string, happens: () => void]>([
    [
      "the phone's own slider",
      () => {
        film({ at: 10_000, seeking: true });
        act(() => void theVideo().dispatchEvent(new Event("seeking")));
      },
    ],
    ["another setting", () => speed(1)],
    ["a move of the page", press10Back],
    ["a file that loads again", () => theVideo().load()],
    ["a record that begins again", () => film({ parts: [[0, 3190]] })],
    ["a file that is gone", () => film({ ready: 0 })],
    ["hiding the page", () => hidePage(true)],
    ["leaving the page", leave],
  ])(
    "%s: the report has the place of the look before it",
    async (_, happens) => {
      await startAndPlay(3000);
      playOn(200);
      theVideo().dispatchEvent(new Event("progress"));
      // It looks here, and tells the rules in the next one.
      act(() => void vi.advanceTimersToNextTimer());
      happens();
      act(() => void vi.advanceTimersToNextTimer());
      expect(counted()).toBe(3000 - LOOK_MS);
    },
  );

  test("while no file is loaded, the report has the last place", async () => {
    await startAndPlay(3000);
    film({ ready: 0, at: 3500, parts: [[0, 3500]] });
    await wait(500);
    expect(counted()).toBe(3000 - LOOK_MS);
  });

  test("a control that is held: it goes on normally after it, and finishes", async () => {
    await startAndPlay(3000);
    for (let i = 0; i < 10; i++) {
      // The control is held.
      speed(2);
      speed(1);
      await wait(200);
    }
    expect(counted()).toBe(3000 - LOOK_MS);
    hidePage(false);
    press("Play");
    await wait(LENGTH_MS - 3000 + 1000);
    expect(screen.getByRole("status")).toHaveTextContent("Done.");
  });

  test.each([0, 60, 120, 180, 240])(
    "a press %i ms after the phone's own slider waits until the video had a rest",
    async (ms) => {
      await startAndPlay(6000);
      player.tooSoonMs = 80;
      player.log = [];
      moveTo(15);
      await act(() => vi.advanceTimersByTimeAsync(ms));
      press10Back();
      await act(() => vi.advanceTimersByTimeAsync(245 - ms));
      const back = expect.stringMatching(/^seek 5\.3/);
      expect(seeks()).toEqual(["seek 15", back]);
      await wait(100);
      expect(seeks()).toEqual(["seek 15", back, "seek 0"]);
      // It was half a second before what it counted when the press came.
      expect(counted()).toBe(6000 - LOOK_MS - 500);
    },
  );

  test("the phone's own slider during a move of the page: it goes on normally after both", async () => {
    await startAndPlay(6000);
    player.log = [];
    press10Back();
    // Both at the same moment.
    film({ at: 15_000 });
    await wait(600);
    expect(seeks()).toEqual(["seek 0", expect.stringMatching(/^seek 5\.3/)]);
    expect(counted()).toBeLessThan(6000);
  });

  test.each([
    ["on its own", false],
    ["while a move of the page isn't there yet either", true],
  ])(
    "the phone's own slider to a part that never loads, %s: it goes back at once",
    async (_, moving) => {
      await startAndPlay(6000);
      Object.assign(player, { move: "never ends", log: [] });
      if (moving) press10Back();
      moveTo(15);
      player.move = "ends";
      await act(() => vi.advanceTimersByTimeAsync(5));
      expect(seeks().slice(moving ? 1 : 0)).toEqual([
        "seek 15",
        expect.stringMatching(/^seek 5\.3/),
      ]);
      await wait(LENGTH_MS - 5000);
      expect(screen.getByRole("status")).toHaveTextContent("Done.");
      expect(seeks()).toHaveLength(moving ? 3 : 2);
    },
  );

  describe("a busy page hears of its own step back late", () => {
    /** The step back begins, and the page is busy for 0.6 s. Meanwhile the video
     * plays on for this long. */
    const stepBackLate = async (onMs: number) => {
      await startAndPlay(6000);
      player.log = [];
      moveTo(15);
      player.move = "says nothing";
      await act(() => vi.advanceTimersByTimeAsync(5));
      expect(seeks()).toHaveLength(2);
      player.move = "ends";
      const now = performance.now.bind(performance);
      vi.spyOn(performance, "now").mockImplementation(() => now() + 600);
      playOn(onMs);
      hearSeeking();
    };
    const hearSeeking = () =>
      act(() => void theVideo().dispatchEvent(new Event("seeking")));

    test("it doesn't go back again, and finishes", async () => {
      await stepBackLate(600);
      await wait(1000);
      const once = ["seek 15", expect.stringMatching(/^seek 5\.3/)];
      expect(seeks()).toEqual(once);
      await wait(LENGTH_MS - 6000);
      expect(screen.getByRole("status")).toHaveTextContent("Done.");
      expect(seeks()).toEqual(once);
    });

    test("only once: the next move goes back at once", async () => {
      await stepBackLate(600);
      expect(seeks()).toHaveLength(2);
      hearSeeking();
      expect(seeks()).toHaveLength(3);
    });

    test("further than it can have played on, it goes back at once", async () => {
      await stepBackLate(900);
      expect(seeks()).toHaveLength(3);
    });
  });

  test.each([150, 240])(
    "moves of the page that land %i ms late still finish",
    async (lateMs) => {
      await startAndPlay(12_000);
      Object.assign(player, { lateMs, log: [] });
      press("Back 10 seconds");
      await wait(1000);
      fireEvent.keyDown(screen.getByRole("group"), { key: "ArrowRight" });
      // It doesn't play on before it got there.
      act(() => void vi.advanceTimersByTime(5));
      await wait(1000);
      expect(seeks()).toHaveLength(2);
      // With the phone's own slider, the step back lands late too.
      const place = atMs();
      moveTo(17);
      await wait(1000);
      expect(seeks()).toHaveLength(4);
      expect(Number(seeks()[3]?.slice(5)) * 1000).toBeLessThan(place - 499);
      await wait(10_000);
      expect(seeks()).toHaveLength(4);
      expect(screen.getByRole("status")).toHaveTextContent("Done.");
    },
  );

  test.each([
    ["the end", 20, false],
    ["the end, paused before", 20, true],
    ["just past the furthest point", 6.3, false],
    ["just before it", 5.7, false],
  ])(
    "the phone's own slider to %s: it goes on from just before the furthest point",
    async (_, to, paused) => {
      await startAndPlay(6000);
      if (paused) press("Pause");
      await wait(100);
      const furthestMs = atMs();
      player.log = [];
      moveTo(to);
      await wait(1000);
      const [, back] = seeks();
      expect(Number(back?.slice(5)) * 1000).toBeCloseTo(furthestMs - 500);
      expect(seeks()).toHaveLength(2);
      expect(theVideo().paused).toBe(paused);
      if (paused) press("Play");
      await wait(LENGTH_MS - 5000);
      expect(screen.getByRole("status")).toHaveTextContent("Done.");
    },
  );
});

describe("when saving stops", () => {
  const said = () => screen.getByRole("status");
  const lines = () => [
    said().querySelector("strong")?.textContent,
    ...Array.from(said().querySelectorAll("p"), (line) => line.textContent),
  ];
  const played = () =>
    player.log.filter((entry) => /^(load|start|lost|play|seek)/.test(entry));
  /** Somebody goes on in another tab. */
  const takeOver = () => {
    server.taskOf(FIRST).play += 1;
    server.changed();
  };
  let calls: ReturnType<typeof lose> | undefined;
  /** The report of a pause gets lost, and all after it. */
  const loseFromHere = () => {
    calls = lose();
    press("Pause");
  };
  afterEach(() => calls?.mockRestore());
  const watchTo = async (savedMs: number) => {
    server.taskOf(FIRST).furthestMs = savedMs;
    await startAndPlay(3000);
    expect(document.body).toHaveTextContent(LEFT);
  };

  test.each([
    [
      "another tab goes on",
      9000,
      takeOver,
      "Another video or window is playing.",
      "Only one required video counts at a time. Your place is kept.",
      "Watch it here",
    ],
    [
      "another tab goes on before anything is saved",
      0,
      takeOver,
      "Another video or window is playing.",
      "Only one required video counts at a time. Nothing is saved yet.",
      "Watch it here",
    ],
    [
      "a call gets lost",
      8900,
      loseFromHere,
      "We didn't get an answer.",
      "Your place is kept at 0:09. Check the connection, then try again.",
      "Try again",
    ],
    [
      "a call gets lost before anything is saved",
      0,
      loseFromHere,
      "We didn't get an answer.",
      "Nothing is saved yet. Check the connection, then try again.",
      "Try again",
    ],
  ])(
    "when %s it says so, waits, and one press goes on from the saved place",
    async (_, savedMs, stop, title, then, name) => {
      for (const goOn of [name, "Play"]) {
        await watchTo(savedMs);
        stop();
        await wait(300);
        const says = [title, "This video stopped saving your time.", then];
        expect(lines()).toEqual(says);
        player.log = [];
        // The calls would arrive again.
        calls?.mockRestore();
        await wait(10_000);
        expect(theVideo().paused).toBe(true);
        expect(lines()).toEqual(says);
        expect(document.body).not.toHaveTextContent(LEFT);
        expect(played()).toEqual([]);

        button(goOn).focus();
        press(goOn);
        await wait(1000);
        expect(button("Pause")).toHaveFocus();
        expect(played()).toEqual([
          "load",
          "start",
          "play",
          `seek ${Math.max(savedMs - 250, 0) / 1000}`,
        ]);
        expect(theVideo().paused).toBe(false);
        expect(atMs()).toBeGreaterThan(savedMs + 250);
        expect(atMs()).toBeLessThanOrEqual(savedMs + 1000);
        expect(said()).toBeEmptyDOMElement();
        expect(document.body).toHaveTextContent(LEFT);
        await wait(LENGTH_MS);
        expect(lines()[0]).toBe("Done. This one is finished.");
        cleanup();
        server = fakeServer();
      }
    },
  );

  test("the message stays while the calls still get lost, and until the server answers", async () => {
    await watchTo(9000);
    loseFromHere();
    await wait(300);
    const before = lines();
    for (const name of ["Try again", "Try again", "Play"]) {
      press(name);
      expect(lines()).toEqual(name === "Play" ? before : ["Trying again…"]);
      await wait(1000);
      expect(lines()).toEqual(before);
      expect(document.body).not.toHaveTextContent(LEFT);
      expect(theVideo().paused).toBe(true);
    }
    calls?.mockRestore();
    server.answers = false;
    press("Try again");
    await wait(1000);
    expect(lines()).toEqual(before);
    expect(document.body).not.toHaveTextContent(LEFT);
    await act(async () => server.held.splice(0).forEach((go) => void go()));
    expect(said()).toBeEmptyDOMElement();
    expect(document.body).toHaveTextContent(LEFT);
  });

  test("the reason comes into view each time it is new, and changes nothing else", async () => {
    await watchTo(9000);
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    loseFromHere();
    await wait(300);
    await wait(100);
    const box = () => said().firstElementChild;
    expect(lines()[0]).toBe("We didn't get an answer.");
    expect(scrolled.mock.contexts).toEqual([box()]);
    player.log = [];
    const at = document.activeElement;
    await wait(60_000);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(at);
    expect(played()).toEqual([]);
    expect(theVideo().paused).toBe(true);
    press("Try again");
    await wait(1000);
    await wait(100);
    expect(lines()[0]).toBe("We didn't get an answer.");
    expect(scrolled).toHaveBeenCalledTimes(2);
    expect(scrolled.mock.contexts.at(-1)).toBe(box());
    scrolled.mockRestore();
  });

  test("so does the one about the file, and Play gets the focus once it goes", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    // The buttons are off the screen once the reason is on it.
    const placed = vi
      .spyOn(HTMLButtonElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, -100, 100, 50));
    await startAndPlay(3000);
    button("Pause").focus();
    press("Pause");
    await wait(200);
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
    await wait(100);
    const box = screen.getByRole("alert").parentElement;
    expect(box).toHaveTextContent("This video didn't load.");
    expect(scrolled.mock.contexts).toEqual([box]);
    expect(box).toHaveFocus();
    player.log = [];
    await wait(60_000);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(played()).toEqual([]);
    player.reachable = true;
    act(() => loadFile(theVideo()));
    await wait(200);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Play")).toHaveFocus();
    expect(played()).not.toContain("play");
    placed.mockRestore();
    scrolled.mockRestore();
  });

  test("the reason takes the focus from Play, which Start gave it, when it scrolls it away", async () => {
    let top = 10;
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {
      top = -100;
    });
    vi.spyOn(
      HTMLButtonElement.prototype,
      "getBoundingClientRect",
    ).mockImplementation(() => new DOMRect(0, top, 100, 50));
    await startAndPlay(3000);
    expect(button("Pause")).toHaveFocus();
    await breakFile();
    await wait(100);
    expect(top).toBe(-100);
    expect(screen.getByRole("alert").parentElement).toHaveFocus();
  });

  test("a link above the player that it scrolls away has the focus again once the file is there", async () => {
    let top = 10;
    const scroll = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {
        top = -100;
      });
    vi.spyOn(
      HTMLAnchorElement.prototype,
      "getBoundingClientRect",
    ).mockImplementation(() => new DOMRect(0, top, 100, 50));
    await openPage(
      <>
        <a href="#list">Your required tasks</a>
        {one()}
      </>,
    );
    const link = screen.getByRole("link");
    link.focus();
    await breakFile();
    await wait(100);
    expect(screen.getByRole("alert").parentElement).toHaveFocus();
    const message = screen.getByRole("alert").parentElement as HTMLElement;
    // To its own button and back, and to another window and back, when the
    // browser names nothing it came from.
    button("Try again").focus();
    message.focus();
    fireEvent.focus(message);
    const messages: number[] = [];
    scroll.mockImplementation(function (this: Element) {
      if (this === link)
        messages.push(document.querySelectorAll('[role="alert"]').length);
    });
    player.reachable = true;
    act(() => loadFile(theVideo()));
    await wait(200);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(link).toHaveFocus();
    // The page scrolls to it, once the message is gone.
    expect(messages).toEqual([0]);
  });

  test("when what it took the focus from goes away with it, Play has the focus", async () => {
    let top = 10;
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {
      top = -100;
    });
    vi.spyOn(
      HTMLButtonElement.prototype,
      "getBoundingClientRect",
    ).mockImplementation(() => new DOMRect(0, top, 100, 50));
    await openPage();
    button("Start video").focus();
    await breakFile();
    await wait(100);
    expect(screen.getByRole("alert").parentElement).toHaveFocus();
    server.taskOf(FIRST).open = false;
    server.changed();
    await wait(200);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Play")).toHaveFocus();
  });

  test("it says offline only when the browser does", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await watchTo(9000);
    expect(said()).toBeEmptyDOMElement();
    loseFromHere();
    await wait(300);
    expect(lines()[0]).toBe("You're offline.");
    onLine.mockReturnValue(true);
    await wait(300);
    expect(lines()[0]).toBe("We didn't get an answer.");
    onLine.mockRestore();
  });

  test("the calls get lost at the very end: it says so, and goes on to Done", async () => {
    await startAndPlay(LENGTH_MS - 1500);
    const calls = lose();
    await wait(3000);
    expect(atMs()).toBe(LENGTH_MS);
    expect(lines()[0]).toBe("We didn't get an answer.");
    expect(document.body).not.toHaveTextContent(LEFT);
    calls.mockRestore();
    press("Play");
    await wait(LENGTH_MS + 1000);
    expect(lines()[0]).toBe("Done. This one is finished.");
  });

  test("a file that doesn't load comes first, then why saving stopped", async () => {
    await watchTo(9000);
    takeOver();
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(300);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This video didn't load.",
    );
    expect(said()).toBeEmptyDOMElement();
    expect(document.body).not.toHaveTextContent(LEFT);
    player.reachable = true;
    press("Try again");
    await wait(800);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(lines()[0]).toBe("Another video or window is playing.");
    press("Watch it here");
    await wait(1000);
    expect(button("Pause")).toBeVisible();
  });

  test("Try again that brings no file says that it didn't load", async () => {
    const { rerender } = await openPage();
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
    renew.mockImplementationOnce(async () => {
      rerender(cloneElement(one(), { files: {} }));
      return true;
    });
    press("Try again");
    await wait(800);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This video didn't load.",
    );
    player.reachable = true;
    renew.mockImplementationOnce(async () => {
      await new Promise((done) => setTimeout(done, 1000));
      rerender(one());
      return true;
    });
    press("Try again");
    await wait(500);
    expect(screen.queryByRole("alert")).toBeNull();
    await wait(1000);
    act(() => loadFile(theVideo()));
    await wait(200);
    expect(screen.queryByRole("alert")).toBeNull();
    press("Start video");
    await wait(1000);
    expect(button("Pause")).toBeVisible();
    rerender(cloneElement(one(), { files: {} }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("any other no shows the server's own words, not that it no longer has to be done", async () => {
    const refuse = (why: string) => {
      server.refusal = why;
      server.changed();
    };
    const says = (why: string) => [why, "This video isn't saving your time."];
    refuse("Not signed in.");
    await openPage();
    expect(lines()).toEqual(says("Not signed in."));
    cleanup();
    refuse("");
    await watchTo(9000);
    refuse("This account has no role yet.");
    await wait(300);
    expect(lines()).toEqual(says("This account has no role yet."));
    expect(document.body).not.toHaveTextContent(LEFT);
    expect(theVideo().paused).toBe(true);
    refuse("");
    server.taskOf(FIRST).open = false;
    server.changed();
    expect(lines()).toEqual(["This task no longer has to be done."]);
  });

  test("one that is finished in another tab is Done once the page knows it", async () => {
    const { rerender } = await openPage();
    press("Start video");
    await wait(3000);
    server.taskOf(FIRST).open = false;
    server.changed();
    await wait(100);
    expect(lines()).toEqual(["This task no longer has to be done."]);
    rerender(cloneElement(one(), { finishedSeconds: LENGTH_MS / 1000 }));
    expect(lines()).toEqual([
      "Done. This one is finished.",
      "You can watch it again any time.",
    ]);
  });

  test("a file that ends well before the measured length says so, and Play begins again", async () => {
    player.endMs = LENGTH_MS - 5000;
    await startAndPlay(LENGTH_MS - 4000);
    expect(lines()).toEqual([
      "This video ends too early.",
      "It can't be marked done yet. Need help? Ask the office.",
    ]);
    expect(document.body).not.toHaveTextContent(LEFT);
    press("Play");
    await wait(1000);
    expect(theVideo().paused).toBe(false);
    expect(atMs()).toBeGreaterThan(500);
    expect(atMs()).toBeLessThanOrEqual(1000);
    expect(said()).toBeEmptyDOMElement();
    expect(server.taskOf(FIRST).open).toBe(true);
    cleanup();
    // Watched to the end before it was measured, and the file isn't here yet.
    server.taskOf(FIRST).furthestMs = LENGTH_MS;
    render(one());
    await wait(100);
    expect(said()).toBeEmptyDOMElement();
  });

  test("a file that is too short to finish says so, and one the server can finish doesn't", async () => {
    // The server takes 4.5 s as the end of the first, and 11 s of the last.
    for (const [lengthMs, endMs, title] of [
      [5000, 4600, "Almost there."],
      [5000, 4100, "This video ends too early."],
      [12_000, 10_900, "This video ends too early."],
    ] as const) {
      cleanup();
      server = fakeServer();
      Object.assign(server, { lengthMs, finishes: false });
      player.endMs = endMs;
      await startAndPlay(lengthMs + 3000);
      expect(lines()[0]).toBe(title);
      const waits = endMs === 4600;
      expect(button("Play").ariaDisabled).toBe(String(waits));
      press("Play");
      await wait(1000);
      expect(theVideo().paused).toBe(waits);
    }
  });

  const breakFile = async () => {
    player.reachable = false;
    act(() => loadFile(theVideo()));
    await wait(200);
  };
  test("a file that fails is the only message, at the end and after a jump too", async () => {
    const failsAfter = async (says: string) => {
      expect(lines()[0]).toBe(says);
      await breakFile();
      expect(said()).toBeEmptyDOMElement();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "This video didn't load.",
      );
      cleanup();
      server = fakeServer();
      player.reachable = true;
    };
    await startAndPlay(3000);
    fireEvent.keyDown(theVideo(), { key: "ArrowRight" });
    await failsAfter("You can't jump ahead the first time.");
    server.finishes = false;
    await startAndPlay(LENGTH_MS + 3000);
    await failsAfter("Almost there.");
    player.endMs = 15_000;
    await startAndPlay(16_000);
    await failsAfter("This video ends too early.");
  });

  test("each Try again shows that it tries, also when it fails at once", async () => {
    await watchTo(9000);
    await breakFile();
    for (const _ of [1, 2]) {
      press("Try again");
      await wait(400);
      expect(theVideo().error).not.toBeNull();
      expect(said().textContent).toBe("Trying again…");
      expect(screen.queryByRole("alert")).toBeNull();
      await wait(400);
      expect(screen.getByRole("alert")).toHaveTextContent(
        "This video didn't load.",
      );
      expect(said()).toBeEmptyDOMElement();
    }
  });

  test("the focus on Try again goes to the player when another tab finishes it", async () => {
    await watchTo(9000);
    await breakFile();
    button("Try again").focus();
    server.taskOf(FIRST).open = false;
    server.changed();
    await wait(100);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Play")).toHaveFocus();
  });

  test("a slow file: it says that it tries until the file fails", async () => {
    await watchTo(9000);
    await breakFile();
    player.loadMs = 3000;
    press("Try again");
    await wait(2500);
    expect(said().textContent).toBe("Trying again…");
    expect(screen.queryByRole("alert")).toBeNull();
    await wait(1000);
    expect(said()).toBeEmptyDOMElement();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This video didn't load.",
    );
  });

  test("the message about the file stays where it is when the server answers", async () => {
    await watchTo(9000);
    expect(document.body).toHaveTextContent(LEFT);
    await breakFile();
    expect(document.body).not.toHaveTextContent(LEFT);
    Object.assign(player, { reachable: true, loadMs: 1000 });
    renew.mockImplementationOnce(
      () => new Promise((done) => setTimeout(done, 2000)),
    );
    press("Try again");
    await wait(1500);
    expect(said().textContent).toBe("Trying again…");
    expect(document.body).not.toHaveTextContent(LEFT);
    // The file loads now, and may still fail.
    await wait(1000);
    expect(said().textContent).toBe("Trying again…");
    expect(document.body).not.toHaveTextContent(LEFT);
    await wait(1000);
    expect(document.body).toHaveTextContent(LEFT);
  });

  test("a file that fails says nothing in a task that is closed or refused, and offers Try again in a finished one", async () => {
    const { rerender } = await openPage();
    server.taskOf(FIRST).open = false;
    server.changed();
    await breakFile();
    expect(lines()).toEqual(["This task no longer has to be done."]);
    expect(screen.queryByRole("alert")).toBeNull();
    server.refusal = "Not signed in.";
    server.changed();
    await wait(100);
    expect(lines()[0]).toBe("Not signed in.");
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(cloneElement(one(), { finishedSeconds: LENGTH_MS / 1000 }));
    expect(lines()[0]).toBe("Done. This one is finished.");
    expect(button("Try again")).toBeVisible();
  });

  test("offline comes before another tab, and nothing is sent until it is back", async () => {
    await watchTo(9000);
    takeOver();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await wait(300);
    expect(lines()).toEqual([
      "You're offline.",
      "This video stopped saving your time.",
      "Your place is kept at 0:09. Check the connection, then try again.",
    ]);
    player.log = [];
    for (const name of ["Try again", "Play"]) {
      press(name);
      await wait(1000);
      expect(lines()[0]).toBe("You're offline.");
    }
    expect(played()).toEqual([]);
    online.mockReturnValue(true);
    await wait(300);
    expect(lines()[0]).toBe("Another video or window is playing.");
    expect(played()).toEqual([]);
    press("Watch it here");
    await wait(1000);
    expect(said()).toBeEmptyDOMElement();
    expect(button("Pause")).toBeVisible();
  });

  test("no Try again that does nothing while the end is being confirmed", async () => {
    server.taskOf(FIRST).furthestMs = LENGTH_MS - 2000;
    await openPage();
    press("Start video");
    await wait(500);
    loseFromHere();
    await wait(300);
    calls?.mockRestore();
    server.answers = false;
    press("Try again");
    await wait(1000);
    expect(lines()[0]).toBe("We didn't get an answer.");
    await wait(4000);
    expect(lines()[0]).toBe("Almost there.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("without an address it still says why it stopped, and its button waits", async () => {
    const { rerender } = await openPage();
    press("Start video");
    await wait(3000);
    takeOver();
    await wait(300);
    rerender(cloneElement(one(), { files: {} }));
    expect(lines()[0]).toBe("Another video or window is playing.");
    expect(button("Watch it here").ariaDisabled).toBe("true");
    player.log = [];
    press("Watch it here");
    await wait(300);
    expect(played()).toEqual([]);
  });

  test("the focus goes to Play when its message goes", async () => {
    await watchTo(9000);
    loseFromHere();
    await wait(300);
    calls?.mockRestore();
    server.held.length = 0;
    server.answers = false;
    press("Try again");
    await wait(1000);
    button("Try again").focus();
    server.answers = true;
    await act(async () => server.held.forEach((arrive) => void arrive()));
    await wait(300);
    expect(said()).toBeEmptyDOMElement();
    expect(button("Pause")).toHaveFocus();
  });
});

describe("around it", () => {
  test("it starts once under React's double mount, and leaves nothing behind", async () => {
    const { unmount } = await openPage(<StrictMode>{one()}</StrictMode>);
    expect(server.watchers.size).toBe(1);
    press("Start video");
    await wait(3000);
    expect(server.starts()).toHaveLength(1);
    const video = theVideo();
    video.dispatchEvent(new Event("progress"));
    // Its answer comes too late.
    unmount();
    player.log = [];
    expect(filmOf(video).paused).toBe(true);
    expect(server.reports()).toHaveLength(1);
    expect(server.reports()[0]?.args.positionMs).toBe(3000 - LOOK_MS);
    expect(server.watchers.size).toBe(0);
    await wait(100);
    expect(vi.getTimerCount()).toBe(0);
    hidePage(true);
    act(() => void window.dispatchEvent(new Event("pagehide")));
    video.dispatchEvent(new Event("timeupdate"));
    await wait(1000);
    expect(player.log).toEqual([]);
  });

  test("a start that is answered too late starts nothing", async () => {
    const { unmount } = await openPage();
    server.answers = false;
    press("Start video");
    await wait(1000);
    unmount();
    server.held.forEach((arrive) => void arrive());
    await wait(100);
    expect(server.starts()).toHaveLength(1);
    expect(server.reports()).toEqual([]);
  });

  test("a fault of the server isn't a no: it can start once there is an answer", async () => {
    server.faulty = true;
    await openPage();
    expect(button("Start video")).toHaveAttribute("aria-disabled", "true");
    server.faulty = false;
    server.changed();
    press("Start video");
    await wait(500);
    expect(server.starts()).toHaveLength(1);
  });

  test("a fault of the server at first says so, and Try again asks it anew", async () => {
    server.faulty = true;
    const { rerender } = await openPage();
    const alert = () => screen.queryByRole("alert");
    expect(alert()).toHaveTextContent("This video didn't load.");
    press("Try again");
    await wait(800);
    expect(server.asked).toBe(2);
    expect(server.watchers.size).toBe(1);
    server.changed();
    expect(alert()).toHaveTextContent("This video didn't load.");
    press("Try again");
    await wait(100);
    expect(server.asked).toBe(3);
    server.faulty = false;
    server.changed();
    expect(alert()).toBeNull();
    press("Start video");
    await wait(1000);
    // While it plays the calls tell.
    server.faulty = true;
    server.changed();
    expect(alert()).toBeNull();
    expect(button("Pause")).toBeVisible();
    // The file loaded long ago, so a missing address says nothing of it.
    rerender(cloneElement(one(), { files: {} }));
    expect(alert()).toBeNull();
  });

  test("coming back goes on from the place the server has", async () => {
    await startAndPlay(6000);
    cleanup();
    await openPage();
    expect(atMs()).toBe(5750 - LOOK_MS);
    press("Start video");
    await wait(1000);
    expect(server.starts().map(({ args }) => args.assignmentId)).toEqual([
      FIRST,
      FIRST,
    ]);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  test("another sign-in begins again with its own, and nothing is Done before the server answered", async () => {
    const { rerender } = await openPage();
    press("Start video");
    await wait(LENGTH_MS + 100);
    expect(screen.getByRole("status")).toHaveTextContent("Done.");
    server.taskOf(FIRST).open = true;
    server.taskOf(FIRST).furthestMs = 0;
    server.reached = false;
    rerender(one(FIRST, "t2"));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    server.reached = true;
    server.changed();
    await wait(300);
    press("Start video");
    await wait(1000);
    expect(server.starts().at(-1)?.args).toMatchObject({ token: "t2" });
  });

  test("another video begins by itself, with nothing of the one before", async () => {
    const second = "task2" as Id<"onboardingAssignments">;
    const { rerender } = await openPage();
    press("Start video");
    await wait(LENGTH_MS + 100);
    expect(screen.getByRole("status")).toHaveTextContent("Done.");
    const old = theVideo();
    rerender(one(second));
    act(() => loadFile(theVideo()));
    await wait(200);
    expect(theVideo()).not.toBe(old);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(atMs()).toBe(0);
    press("Start video");
    await wait(1000);
    expect(server.starts().at(-1)?.args.assignmentId).toBe(second);
  });

  test("a punch that isn't sent yet still asks before the tab closes, also while the player reports", async () => {
    await startAndPlay(1000);
    let sent = () => {};
    const punch = trackPunch(
      () =>
        new Promise<void>((done) => {
          sent = done;
        }),
    );
    server.answers = false;
    press("Pause");
    await wait(100);
    expect(server.reports()).toHaveLength(1);
    const asks = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(asks()).toBe(true);
    sent();
    await act(() => punch);
    // The player holds nothing itself.
    expect(asks()).toBe(false);
  });

  test("a call that fails stops the video, and the page goes on", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await openPage();
    vi.spyOn(
      h.client as { mutation: () => Promise<unknown> },
      "mutation",
    ).mockRejectedValue(new Error("Server Error"));
    press("Start video");
    await wait(500);
    expect(theVideo().paused).toBe(true);
    expect(button("Play")).toBeEnabled();
    expect(said).not.toHaveBeenCalled();
  });

  test("a call the server refuses closes it, and one that got lost doesn't", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [error, starts] of [
      [new ConvexError(NOT_OPEN), 1],
      // Play asks once more.
      [new Error("Server Error"), 2],
    ] as const) {
      await openPage();
      const call = vi
        .spyOn(h.client as { mutation: () => Promise<unknown> }, "mutation")
        .mockRejectedValue(error);
      press("Start video");
      await wait(500);
      press("Play");
      await wait(500);
      expect(call).toHaveBeenCalledTimes(starts);
      expect(theVideo().paused).toBe(!(error instanceof ConvexError));
      call.mockRestore();
      cleanup();
    }
  });

  test("a double click starts it, and doesn't pause it again", async () => {
    await openPage(<Guarded />);
    const at = { detail: 1, clientX: 40, clientY: 40 };
    fireEvent.click(button("Start video"), at);
    await wait(100);
    fireEvent.click(button("Pause"), { ...at, detail: 2 });
    await wait(100);
    expect(button("Pause")).toBeVisible();
    expect(theVideo().paused).toBe(false);
  });

  test("has a name, and none of the browser's own controls", async () => {
    await openPage();
    const box = screen.getByRole("group", { name: "Ladder safety, video" });
    expect(within(box).getAllByRole("button")).toHaveLength(4);
    const video = theVideo(box);
    expect(video).not.toHaveAttribute("controls");
    for (const name of [
      "playsinline",
      "disablepictureinpicture",
      "disableremoteplayback",
    ]) {
      expect(video).toHaveAttribute(name);
    }
    expect(video).toHaveAttribute("preload", "metadata");
    expect(box).not.toHaveTextContent(/t1|task1|made-up/);
  });
});

describe("why a file didn't load", () => {
  /** What `AbortSignal.timeout` does, on the clock of the test. */
  const byTheClock = () =>
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const late = new AbortController();
      setTimeout(() => late.abort(), ms);
      return late.signal;
    });
  const failWith = async (status: number | null) => {
    server.fileStatus = status;
    player.reachable = false;
    await openPage();
  };
  /** It breaks off after it had loaded. */
  const failFile = async (status: number) => {
    server.fileStatus = status;
    player.reachable = false;
    player.log = [];
    act(() => loadFile(theVideo()));
    await wait(200);
  };
  const LOAD = "This video didn't load.Check the connection, then try again.";
  const FILE = "This video can't be played.Need help? Ask the office.";

  test.each([
    ["not found", 404, FILE],
    ["the whole file", 200, FILE],
    ["a good answer", 206, FILE],
    ["a fault of the server", 500, LOAD],
    ["a server that is too busy", 503, LOAD],
    ["no answer", null, LOAD],
  ])(
    "%s: looks why only after Try again got new access",
    async (_, status, says) => {
      await failWith(status);
      expect(count("ask")).toBe(0);
      expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
      expect(button("Try again")).toBeVisible();
      expect(startButtons().below).toHaveAttribute("aria-disabled", "true");
      renew.mockImplementationOnce(async () => false);
      press("Try again");
      await wait(1000);
      expect(count("ask")).toBe(0);
      expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
      press("Try again");
      await wait(1000);
      // One byte is enough.
      expect(player.log.filter((entry) => entry.startsWith("ask"))).toEqual([
        'ask http://localhost:3000/made-up.mp4 {"Range":"bytes=0-0"}',
      ]);
      expect(screen.getByRole("alert")).toHaveTextContent(says);
    },
  );

  test.each(["file", "server"])(
    "Try again for the %s: a file that has loaded since counts as new",
    async (what) => {
      if (what === "server") {
        server.faulty = true;
        await openPage();
        server.faulty = false;
      } else {
        await failWith(500);
        player.reachable = true;
      }
      player.log = [];
      press("Try again");
      await wait(1000);
      // Only what failed is loaded again.
      expect(count("load")).toBe(what === "file" ? 1 : 0);
      expect(screen.queryByRole("alert")).toBeNull();
      await failFile(404);
      expect(count("ask")).toBe(0);
      expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
      press("Try again");
      await wait(1000);
      expect(screen.getByRole("alert")).toHaveTextContent(FILE);
    },
  );

  test("after a short fault of the server Try again is there, and the video plays", async () => {
    await failWith(500);
    press("Try again");
    await wait(1000);
    expect(count("ask")).toBe(1);
    player.reachable = true;
    press("Try again");
    await wait(1000);
    expect(screen.queryByRole("alert")).toBeNull();
    press("Start video");
    await wait(1000);
    expect(theVideo().paused).toBe(false);
  });

  test("a file that never comes: says so after 10 seconds, and Try again asks for it anew", async () => {
    Object.assign(player, { loadMs: 1e9, putsOff: true });
    await openPage();
    await wait(15_000);
    // The browser waits for the press.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(startButtons().below).not.toHaveAttribute("aria-disabled", "true");
    player.putsOff = false;
    await wait(500);
    await wait(9000);
    expect(screen.queryByRole("alert")).toBeNull();
    await wait(1500);
    expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
    player.log = [];
    press("Try again");
    await wait(100);
    await wait(9000);
    expect(screen.getByRole("status")).toHaveTextContent("Trying again…");
    expect(count("load")).toBe(1);
    await wait(2000);
    expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
    player.loadMs = 100;
    press("Try again");
    await wait(1000);
    expect(screen.queryByRole("alert")).toBeNull();
    press("Start video");
    await wait(1000);
    expect(button("Pause")).toBeVisible();
  });

  test("says nothing until it knows, and no longer than 5 seconds", async () => {
    byTheClock();
    vi.mocked(fetch).mockImplementation(
      (_, init) =>
        new Promise((_done, fail) => {
          init?.signal?.addEventListener("abort", () =>
            fail(new Error("late")),
          );
        }),
    );
    await failWith(null);
    press("Try again");
    await wait(5000);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Trying again…");
    expect(startButtons().below).toHaveAttribute("aria-disabled", "true");
    await wait(1100);
    expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
  });

  test("it still says that it tries when loading stops just before the error", async () => {
    let arrive = (_: Response) => {};
    vi.mocked(fetch).mockImplementation(
      () =>
        new Promise((done) => {
          arrive = done;
        }),
    );
    await failWith(null);
    const said = screen.getByRole("status");
    player.loadMs = 4000;
    press("Try again");
    await wait(3900);
    // Chromium does both, a few milliseconds before the error.
    player.putsOff = true;
    fireEvent(theVideo(), new Event("suspend"));
    await wait(3000);
    expect(theVideo().error).not.toBeNull();
    expect(said.textContent).toBe("Trying again…");
    expect(screen.queryByRole("alert")).toBeNull();
    arrive(new Response(null, { status: 206 }));
    await wait(100);
    expect(said).toBeEmptyDOMElement();
    expect(screen.getByRole("alert")).toHaveTextContent(FILE);
  });

  test("an answer that comes after the file has loaded says nothing", async () => {
    let arrive = (_: Response) => {};
    vi.mocked(fetch).mockImplementation(
      () =>
        new Promise((done) => {
          arrive = done;
        }),
    );
    await failWith(null);
    press("Try again");
    await wait(1000);
    player.reachable = true;
    act(() => loadFile(theVideo()));
    await wait(200);
    arrive(new Response(null, { status: 500 }));
    await wait(200);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(startButtons().below).not.toHaveAttribute("aria-disabled", "true");
  });

  test("a `renew` that throws at once doesn't leave it waiting", async () => {
    await failWith(null);
    renew.mockImplementationOnce(() => {
      throw new Error("offline");
    });
    press("Try again");
    await wait(1000);
    expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
    player.reachable = true;
    press("Try again");
    await wait(1000);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(startButtons().below).not.toHaveAttribute("aria-disabled", "true");
  });

  test("the focus on Try again goes to the player when the message goes", async () => {
    await failWith(null);
    button("Try again").focus();
    player.reachable = true;
    act(() => loadFile(theVideo()));
    await wait(200);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Play")).toHaveFocus();
  });

  test("after a fault of the server it says that it tries until the answer comes, for 10 seconds", async () => {
    server.faulty = true;
    await openPage();
    await wait(15_000);
    expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
    server.faulty = false;
    server.reached = false;
    press("Try again");
    const tries = async () => {
      // React draws only at the end of a wait, and the 10 seconds begin then.
      await wait(100);
      await wait(9000);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("Trying again…");
      await wait(1100);
      expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
    };
    await tries();
    press("Try again");
    await tries();
    server.reached = true;
    server.changed();
    await wait(100);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(startButtons().below).not.toHaveAttribute("aria-disabled", "true");
  });

  test.each([
    ["address", () => cloneElement(one(), { files: {} }), true],
    ["answer of the server", () => one(), false],
  ])(
    "no %s in 10 seconds says so, until it comes",
    async (_, page, reached) => {
      server.reached = reached;
      const { rerender } = await openPage(page());
      await wait(9000);
      expect(screen.queryByRole("alert")).toBeNull();
      await wait(1000);
      expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
      server.reached = true;
      server.changed();
      rerender(one());
      act(() => loadFile(theVideo()));
      await wait(200);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(startButtons().below).not.toHaveAttribute("aria-disabled", "true");
    },
  );

  test("no access to the files at first says so at once", async () => {
    await openPage(cloneElement(one(), { files: {}, failed: true }));
    expect(screen.getByRole("alert")).toHaveTextContent(LOAD);
  });
});

describe("a good answer after a no", () => {
  const goOn = () => {
    server.refusal = "";
    server.changed();
  };

  test("it stops, and Play counts from the saved place", async () => {
    await startAndPlay(3000);
    server.refusal = "This account is on hold.";
    server.changed();
    expect(document.body).toHaveTextContent("This account is on hold.");
    press("Play");
    await wait(4000);
    const { furthestMs } = server.taskOf(FIRST);
    expect(atMs()).toBeGreaterThan(furthestMs + 3000);
    goOn();
    await wait(300);
    expect(document.body).not.toHaveTextContent("This account is on hold.");
    expect(theVideo().paused).toBe(true);
    expect(atMs()).toBeLessThanOrEqual(furthestMs);
    expect(server.starts()).toHaveLength(1);
    press("Start video");
    await wait(LENGTH_MS + 1000);
    expect(server.starts()).toHaveLength(2);
    expect(document.body).toHaveTextContent("Done. This one is finished.");

    // When the first answer was the no, it can start after all.
    cleanup();
    server = fakeServer();
    server.refusal = "This account is on hold.";
    await openPage();
    expect(document.body).toHaveTextContent("This account is on hold.");
    goOn();
    await wait(200);
    expect(document.body).not.toHaveTextContent("This account is on hold.");
    expect(server.starts()).toEqual([]);
    press("Start video");
    await wait(1000);
    expect(server.starts()).toHaveLength(1);
    expect(document.body).toHaveTextContent(LEFT);
  });

  test("a look from just before it doesn't start the video", async () => {
    // Nothing moves the video while its file is on the way.
    player.loadMs = 5000;
    server.refusal = "This account is on hold.";
    await openPage();
    await wait(500);
    act(() => void theVideo().play());
    await wait(500);
    expect(theVideo().paused).toBe(false);
    theVideo().dispatchEvent(new Event("progress"));
    // It looks here, and tells the rules in the next one.
    act(() => void vi.advanceTimersToNextTimer());
    goOn();
    await wait(6000);
    expect(theVideo().paused).toBe(true);
    expect(server.starts()).toEqual([]);
  });
});

describe("the tab closes after the player is gone", () => {
  const leave = () => window.dispatchEvent(new Event("pagehide"));

  test("a last report without an answer is sent once more, and only once", async () => {
    await startAndPlay(3000);
    server.answers = false;
    playOn(200);
    const place = 3000 - LOOK_MS;
    cleanup();
    expect(server.reports().at(-1)?.args.positionMs).toBe(place);
    leave();
    leave();
    expect(server.copies).toHaveLength(1);
    expect(server.taskOf(FIRST).furthestMs).toBe(place);
  });

  test("once it is answered nothing is sent, and nothing is left behind", async () => {
    const added = vi.spyOn(window, "addEventListener");
    await startAndPlay(3000);
    const [, , options] = added.mock.calls.find(([on]) => on === "pagehide")!;
    server.answers = false;
    playOn(200);
    cleanup();
    const { signal } = options as { signal: AbortSignal };
    expect(signal.aborted).toBe(false);
    await act(async () => server.held.forEach((arrive) => void arrive()));
    expect(signal.aborted).toBe(true);
    leave();
    expect(server.copies).toEqual([]);
  });
});
