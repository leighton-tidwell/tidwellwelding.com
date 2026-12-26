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
    { play: number; furthestMs: number; open: boolean }
  >();
  const taskOf = (id: string) => {
    const task = tasks.get(id) ?? { play: 0, furthestMs: 0, open: true };
    tasks.set(id, task);
    return task;
  };
  const server = {
    calls: [] as Call[],
    watchers,
    taskOf,
    /** Whether `get` has an answer. */
    reached: true,
    /** Whether calls are answered. */
    answers: true,
    /** Whether it takes the end as reached. */
    finishes: true,
    changed: () => act(() => [...watchers].forEach((tell) => void tell())),
    reports: () => server.calls.filter(({ name }) => name === "report"),
    starts: () => server.calls.filter(({ name }) => name === "start"),
  };
  const get = (id: string) => {
    if (!server.reached) return undefined;
    const { open, play, furthestMs } = taskOf(id);
    if (!open) throw new ConvexError("That task is not open.");
    return { play, furthestMs, lengthMs: LENGTH_MS };
  };
  const answer = ({ name, args }: Call) => {
    const task = taskOf(args.assignmentId);
    if (name === "start") {
      task.play += 1;
      return get(args.assignmentId);
    }
    task.furthestMs = Math.max(task.furthestMs, args.positionMs);
    const { furthestMs } = task;
    const finished = server.finishes && furthestMs >= LENGTH_MS - 1000;
    if (finished) task.open = false;
    return { state: "saved", finished, furthestMs, lengthMs: LENGTH_MS };
  };
  h.client = {
    watchQuery: (_: unknown, { assignmentId }: Args) => ({
      onUpdate: (tell: () => void) => {
        watchers.add(tell);
        return () => watchers.delete(tell);
      },
      localQueryResult: () => get(assignmentId),
    }),
    mutation: async (fn: FunctionReference<"mutation">, args: Args) => {
      const call = { name: getFunctionName(fn).split(":")[1] ?? "", args };
      server.calls.push(call);
      player.log.push(call.name);
      if (!server.answers) return new Promise(() => {});
      const result = answer(call);
      // The query tells first, as it does in the browser.
      for (const tell of watchers) tell();
      return result;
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
};
type Film = {
  at: number;
  paused: boolean;
  seeking: boolean;
  rate: number;
  ready: number;
  error: object | null;
  parts: [number, number][];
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
  };
  films.set(video, film);
  return film;
};
const say = (video: HTMLMediaElement, ...names: string[]) => {
  for (const name of names) {
    setTimeout(() => {
      if (name === "seeked") filmOf(video).seeking = false;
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
  });
  say(video, "emptied", "loadstart");
  setTimeout(() => {
    if (player.reachable) {
      filmOf(video).ready = 4;
      return say(video, "loadedmetadata", "loadeddata", "canplay");
    }
    filmOf(video).error = {};
    say(video, "error");
  }, 100);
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
  ended: on((film) => film.at >= LENGTH_MS),
  readyState: on((film) => film.ready),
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
      film.at = Math.min(Math.max(to * 1000, 0), LENGTH_MS);
      film.seeking = true;
      say(this, "seeking", "seeked", "timeupdate");
    },
  },
  play: {
    configurable: true,
    value: async function play(this: HTMLVideoElement) {
      player.log.push("play");
      filmOf(this).paused = false;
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
/** The videos play on, and the page hears nothing of it yet. */
function playOn(ms: number) {
  for (const video of player.playing) {
    const film = filmOf(video);
    if (film.paused || !film.ready) continue;
    const from = film.at;
    film.at = Math.min(from + ms * film.rate, LENGTH_MS);
    const part = film.parts.find(([a, b]) => a <= from && from <= b);
    if (part) part[1] = Math.max(part[1], film.at);
    else film.parts.push([from, film.at]);
    if (film.at < LENGTH_MS) continue;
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
  player.reachable = true;
  server = fakeServer();
});
afterEach(() => {
  cleanup();
  for (const [name, own] of before) {
    if (own) Object.defineProperty(HTMLMediaElement.prototype, name, own);
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const renew = vi.fn(async () => {});
const theVideo = (within = document.body) =>
  within.querySelector("video") as HTMLVideoElement;
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => fireEvent.click(button(name));
const atMs = () => filmOf(theVideo()).at;

const one = (id = FIRST, token = "t1") => (
  <RequiredVideo
    token={token}
    assignmentId={id}
    title="Ladder safety"
    files={{ video: "/made-up.mp4" }}
    renew={renew}
  />
);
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
    await wait(LENGTH_MS + 100);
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
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    const asked = server.reports().length;
    await wait(3000);
    expect(server.reports().length).toBeGreaterThanOrEqual(asked + 2);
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
    hidePage(true);
    expect(theVideo().paused).toBe(true);
  });

  test("can't start before it has the file's address", async () => {
    const page = one();
    const { rerender } = await openPage(cloneElement(page, { files: {} }));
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
    expect(button("Start video")).toBeDisabled();
    // The browser's own keys or a headset.
    void theVideo().play();
    await wait(100);
    expect(theVideo().paused).toBe(true);
    server.reached = true;
    server.taskOf(FIRST).furthestMs = 8000;
    server.changed();
    await wait(100);
    expect(button("Start video")).toBeEnabled();
    expect(atMs()).toBe(7750);
    expect(server.calls).toEqual([]);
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
    expect(player.log).toEqual(["read place", "read played"]);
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
      return count("read played");
    };
    expect(await looks()).toBe(8);
    // Nothing else tells here that the speed changed.
    hidePage(true);
    theVideo().playbackRate = 2;
    hidePage(false);
    expect(theVideo().playbackRate).toBe(1);
    theVideo().playbackRate = 2;
    act(() => void window.dispatchEvent(new Event("pageshow")));
    expect(theVideo().playbackRate).toBe(1);
  });

  test("4: sent past the furthest point, it goes back with one seek", async () => {
    await startAndPlay(3000);
    player.log = [];
    act(() => {
      theVideo().currentTime = 15;
    });
    await wait(100);
    expect(player.log.filter((entry) => entry.startsWith("seek"))).toEqual([
      "seek 15",
      expect.stringMatching(/^seek [23]\./),
    ]);
    expect(atMs()).toBeLessThan(3500);
  });

  test("5: hidden or left, it stops and reports where it really was", async () => {
    const leave = [
      () => hidePage(true),
      () => act(() => void window.dispatchEvent(new Event("pagehide"))),
    ];
    for (const [i, away] of leave.entries()) {
      server.calls = [];
      hidden = false;
      await startAndPlay(3000);
      // Since the last event.
      playOn(200);
      const place = atMs();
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
    await wait(50);
    expect(theVideo().paused).toBe(true);
    hidePage(false);
    await wait(1000);
    // Coming back plays nothing either.
    expect(theVideo().paused).toBe(true);
    expect(button("Play")).toBeEnabled();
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
    expect(server.reports()[0]?.args.positionMs).toBe(3000);
    expect(server.watchers.size).toBe(0);
    await wait(100);
    expect(vi.getTimerCount()).toBe(0);
    hidePage(true);
    act(() => void window.dispatchEvent(new Event("pagehide")));
    video.dispatchEvent(new Event("timeupdate"));
    await wait(1000);
    expect(player.log).toEqual([]);
  });

  test("coming back goes on from the place the server has", async () => {
    await startAndPlay(6000);
    cleanup();
    await openPage();
    expect(atMs()).toBe(5750);
    press("Start video");
    await wait(1000);
    expect(server.starts().map(({ args }) => args.assignmentId)).toEqual([
      FIRST,
      FIRST,
    ]);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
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
    expect(within(box).getAllByRole("button")).toHaveLength(1);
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
