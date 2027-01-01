import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { RequiredVideoTask } from "./required-video-task";

const h = vi.hoisted(() => ({ client: {} as unknown }));
vi.mock("convex/react", async (actual) => ({
  ...(await actual<typeof import("convex/react")>()),
  useConvex: () => h.client,
}));

type Task = ComponentProps<typeof RequiredVideoTask>["task"];
const TASK = {
  assignmentId: "task1" as Id<"onboardingAssignments">,
  kind: "video",
  title: "Ladder safety",
  required: true,
  state: "open",
  givenAt: 1,
  closedAt: null,
  closedBy: null,
  misfit: null,
  seconds: 20,
  secondsLeft: 20,
  askedAgain: null,
  sent: [],
} satisfies Task;
const DONE = {
  ...TASK,
  state: "done",
  closedAt: 2,
  secondsLeft: 0,
} satisfies Task;
const FILES = "/admin/resources/task/task1";
const DIDNT_START =
  "The video didn't start. Check the connection, then try again.";

/** What happened, in order. */
let log: string[];
/** Whether the browser still counts the press. */
let isActive: boolean;
/** How far the server says they got. */
let furthestMs: number;
/** Whether the player's own query still has an answer. Null: none yet. */
let isOpen: boolean | null;
let tellPlayer = () => {};
const start = vi.fn<ComponentProps<typeof RequiredVideoTask>["start"]>();

const page = (task: Task = TASK) => (
  <RequiredVideoTask token="t1" task={task} start={start} />
);
const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const theVideo = () => document.querySelector("video");
const startButton = () =>
  screen
    .getAllByRole("button", { name: "Start video" })
    .find((button) => button.textContent) as HTMLElement;
const pressStart = async () => {
  fireEvent.click(startButton());
  await wait();
};
/** The browser has read the file. */
const load = async () => {
  await wait();
  const video = theVideo() as HTMLVideoElement;
  Object.defineProperty(video, "readyState", { value: 4 });
  Object.defineProperty(video, "duration", { value: 20 });
  fireEvent(video, new Event("loadedmetadata"));
  await wait(100);
};
/** With what the console shows above it. */
const inConsole = (task: Task) => (
  <div className="adm">
    <a href="#tasks">Your required tasks</a>
    <h1 className="admin-title" tabIndex={-1}>
      {task.title}
    </h1>
    {page(task)}
  </div>
);
const open = async (task: Task = TASK) => {
  const shown = render(page(task));
  await wait();
  return shown;
};

beforeEach(() => {
  vi.useFakeTimers();
  log = [];
  isActive = true;
  furthestMs = 0;
  isOpen = true;
  start.mockReset().mockImplementation(async (args) => {
    log.push(`onboarding.start ${JSON.stringify(args)}`);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ tab: "tab1" })),
  );
  vi.stubGlobal(
    "navigator",
    Object.create(navigator, {
      userActivation: { get: () => ({ isActive }) },
      onLine: { value: true },
    }),
  );
  const media = HTMLMediaElement.prototype;
  vi.spyOn(media, "load").mockImplementation(() => {});
  vi.spyOn(media, "pause").mockImplementation(() => {});
  vi.spyOn(media, "play").mockImplementation(async function (
    this: HTMLMediaElement,
  ) {
    log.push("play");
    Object.defineProperty(this, "paused", { value: false });
    this.dispatchEvent(new Event("play"));
  });
  h.client = {
    url: "https://made-up.test",
    watchQuery: () => {
      log.push(`player, video ${theVideo()?.getAttribute("src")}`);
      return {
        onUpdate: (tell: () => void) => {
          tellPlayer = tell;
          return () => {};
        },
        localQueryResult: () => {
          if (isOpen === null) return undefined;
          if (isOpen) return { play: 0, furthestMs, lengthMs: 20_000 };
          throw new ConvexError("That task is not open for you.");
        },
      };
    },
    mutation: async (fn: FunctionReference<"mutation">) => {
      log.push(getFunctionName(fn));
      return { play: 1, furthestMs, lengthMs: 20_000 };
    },
  };
});

afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("starting", () => {
  test("opening the page starts nothing, and asks for no file", async () => {
    await open();
    await wait(60_000);
    expect(startButton()).toBeVisible();
    expect(screen.getByText("You can't jump ahead the first time."));
    expect(theVideo()).toBeNull();
    expect(log).toEqual([]);
  });

  test("the task is started first, then the player comes and plays in the same press", async () => {
    let answer = () => {};
    start.mockImplementation((args) => {
      log.push(`onboarding.start ${JSON.stringify(args)}`);
      return new Promise<void>((done) => {
        answer = done;
      });
    });
    await open();
    await pressStart();
    fireEvent.click(startButton());
    await wait(5000);
    expect(theVideo()).toBeNull();
    for (const button of screen.getAllByRole("button", { name: "Start video" }))
      expect(button).toHaveAttribute(
        button.textContent ? "aria-busy" : "aria-disabled",
        "true",
      );
    const first = 'onboarding.start {"token":"t1","assignmentId":"task1"}';
    expect(log).toEqual([first]);
    answer();
    await load();
    expect(log).toEqual([
      first,
      `player, video ${FILES}/file?tab=tab1`,
      "play",
      "onboardingVideos:start",
    ]);
    expect(theVideo()).toHaveAttribute("poster", `${FILES}/cover?tab=tab1`);
    expect(screen.getByRole("button", { name: "Pause" })).toHaveFocus();
    expect(document.body).not.toHaveTextContent("Done.");
  });

  test("when the browser no longer counts the press, they press once more", async () => {
    await open();
    fireEvent.click(startButton());
    isActive = false;
    await load();
    expect(log).not.toContain("play");
    expect(log).not.toContain("onboardingVideos:start");
    isActive = true;
    await pressStart();
    expect(log).toContain("play");
    expect(start).toHaveBeenCalledTimes(1);
  });

  test("the round button on the picture does the same", async () => {
    await open();
    fireEvent.click(screen.getAllByRole("button")[0] as HTMLElement);
    await load();
    expect(log).toContain("play");
  });

  test("opened again, it carries on the same way", async () => {
    furthestMs = 9000;
    await open();
    expect(theVideo()).toBeNull();
    await pressStart();
    await load();
    expect(start).toHaveBeenCalledTimes(1);
    expect(log).toContain("play");
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuetext",
      "Watched 0:09 of 0:20",
    );
  });
});

describe("when it can't start", () => {
  test.each([
    "This video was just updated. Try again in a minute.",
    "This video can't be started yet. Tell HR.",
    "That task is not open for you.",
    "Not signed in.",
    "This account has no role yet, so it has no admin access. Ask the owner to assign one.",
  ])("%s", async (refusal) => {
    start.mockRejectedValueOnce(new ConvexError(refusal));
    await open();
    await pressStart();
    expect(screen.getByRole("alert")).toHaveTextContent(refusal);
    await wait(1000);
    expect(theVideo()).toBeNull();
    expect(log).toEqual([]);
    await pressStart();
    expect(screen.queryByRole("alert")).toBeNull();
    await load();
    expect(log).toContain("play");
  });

  test("a lost connection is no refusal: it says so, and they can press again", async () => {
    start.mockRejectedValueOnce(new Error("Connection lost"));
    await open();
    await pressStart();
    expect(screen.getByRole("alert")).toHaveTextContent(DIDNT_START);
    await pressStart();
    await load();
    expect(log).toContain("play");
  });

  test("no answer in 10 seconds says so too, and a late one starts nothing", async () => {
    let answer = () => {};
    start.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          answer = done;
        }),
    );
    await open();
    await pressStart();
    await wait(9900);
    expect(screen.queryByRole("alert")).toBeNull();
    await wait(200);
    expect(screen.getByRole("alert")).toHaveTextContent(DIDNT_START);
    answer();
    await wait(1000);
    expect(theVideo()).toBeNull();
    await pressStart();
    await load();
    expect(log).toContain("play");
  });

  test.each([
    ["the button on the picture", "a refusal", 0],
    ["the button on the picture", "no answer", 10_000],
    ["the lower button", "a refusal", 0],
    ["the lower button", "no answer", 10_000],
  ])("%s, then %s: the reason comes into view", async (which, why, afterMs) => {
    start.mockImplementationOnce(() =>
      why === "no answer"
        ? new Promise(() => {})
        : Promise.reject(new ConvexError("Not yet.")),
    );
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    // The buttons are off the screen once the reason is on it.
    vi.spyOn(
      HTMLButtonElement.prototype,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, -100, 100, 50));
    await open();
    const [onPicture, lower] = screen.getAllByRole("button", {
      name: "Start video",
    });
    const pressed = which === "the lower button" ? lower : onPicture;
    pressed?.focus();
    fireEvent.click(pressed as HTMLElement);
    await wait(afterMs);
    await wait(100);
    const reason = screen.getByRole("alert");
    expect(scrolled.mock.contexts).toEqual([reason.parentElement]);
    expect(reason.parentElement).toHaveFocus();
    // Once: it doesn't pull them back later.
    pressed?.focus();
    await wait(60_000);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(pressed).toHaveFocus();
    expect(theVideo()).toBeNull();
    expect(log).toEqual([]);
  });

  test("a late reason leaves the focus where the person went meanwhile", async () => {
    start.mockImplementationOnce(() => new Promise(() => {}));
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    vi.spyOn(
      HTMLButtonElement.prototype,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, -100, 100, 50));
    await open();
    const [onPicture] = screen.getAllByRole("button", { name: "Start video" });
    onPicture?.focus();
    fireEvent.click(onPicture as HTMLElement);
    startButton().focus();
    await wait(10_000);
    await wait(100);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(startButton()).toHaveFocus();
  });

  test("a late reason takes the focus of a link that it scrolls off the screen", async () => {
    start.mockImplementation(() => new Promise(() => {}));
    let top = 10;
    let toTop = -10;
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {
      top = toTop;
    });
    vi.spyOn(
      HTMLAnchorElement.prototype,
      "getBoundingClientRect",
    ).mockImplementation(() => new DOMRect(0, top, 100, 50));
    render(inConsole(TASK));
    const link = screen.getByRole("link", { name: "Your required tasks" });
    const failWhileOnLink = async () => {
      await pressStart();
      link.focus();
      await wait(10_000);
      await wait(100);
      expect(top).toBe(toTop);
      return screen.getByRole("alert").parentElement;
    };
    await failWhileOnLink();
    // Most of it still shows.
    expect(link).toHaveFocus();
    [top, toTop] = [10, -100];
    expect(await failWhileOnLink()).toHaveFocus();
  });

  test("no access to the files says that the video didn't load", async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    await pressStart();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This video didn't load.",
    );
    expect(theVideo()).not.toHaveAttribute("src");
    vi.mocked(fetch).mockResolvedValue(Response.json({ tab: "tab2" }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await wait();
    expect(theVideo()).toHaveAttribute("src", `${FILES}/file?tab=tab2`);
  });
});

describe("when it is over", () => {
  const back = () =>
    screen.queryByRole("link", { name: "Back to your required tasks" });

  test("a finished one says so, and plays again without being started", async () => {
    isOpen = null;
    await open(DONE);
    expect(screen.queryByRole("button", { name: "Start video" })).toBeNull();
    isOpen = false;
    act(tellPlayer);
    expect(screen.getByText("Done. This one is finished.")).toBeVisible();
    expect(back()).toHaveAttribute("href", "/?screen=tasks");
    // The console opens the screen only when the page loads anew.
    expect(back()).toHaveAttribute("target", "_self");
    await load();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await wait(1000);
    expect(log.at(-1)).toBe("play");
    expect(log).not.toContain("onboardingVideos:start");
    expect(start).not.toHaveBeenCalled();
  });

  test("finished while it is open: the same player stays, and the way back comes", async () => {
    const { rerender } = await open();
    await pressStart();
    await load();
    expect(back()).toBeNull();
    const before = theVideo();
    isOpen = false;
    act(tellPlayer);
    rerender(page(DONE));
    await wait(1000);
    expect(theVideo()).toBe(before);
    expect(screen.getByText("Done. This one is finished.")).toBeVisible();
    expect(back()).toBeVisible();
  });

  test("opened again by the office while they watch it: a focus that was on the player goes to the title", async () => {
    const shown = render(inConsole(DONE));
    const openAgain = async (at: HTMLElement) => {
      at.focus();
      shown.rerender(inConsole(TASK));
      await wait();
      expect(theVideo()).toBeNull();
      expect(startButton()).toBeVisible();
    };
    await load();
    const link = screen.getByRole("link", { name: "Your required tasks" });
    await openAgain(link);
    expect(link).toHaveFocus();
    shown.rerender(inConsole(DONE));
    await load();
    await openAgain(screen.getByRole("button", { name: "Play" }));
    expect(screen.getByRole("heading")).toHaveFocus();
  });

  test.each(["waived", "paper", "declined"] as const)(
    "closed as %s: it no longer has to be done, and there is nothing to start",
    async (state) => {
      await open({ ...TASK, state });
      expect(screen.getByRole("status")).toHaveTextContent(
        "This task no longer has to be done.",
      );
      expect(screen.queryByRole("button")).toBeNull();
      expect(theVideo()).toBeNull();
      cleanup();
      // Closed while they watch it, the player says so, and not that it's done.
      const { rerender } = await open();
      await pressStart();
      await load();
      isOpen = false;
      act(tellPlayer);
      rerender(page({ ...TASK, state }));
      await wait(1000);
      expect(theVideo()).not.toBeNull();
      expect(document.body).toHaveTextContent(
        "This task no longer has to be done.",
      );
      expect(document.body).not.toHaveTextContent("Done.");
      expect(back()).toBeNull();
    },
  );
});

test("another task begins at its own start screen", async () => {
  const { rerender } = await open();
  await pressStart();
  await load();
  const assignmentId = "task2" as Id<"onboardingAssignments">;
  rerender(page({ ...TASK, assignmentId }));
  await wait();
  expect(theVideo()).toBeNull();
  expect(startButton()).toBeVisible();
});

test("neither screen keeps an empty column beside it", async () => {
  await open();
  const alone = () => document.querySelectorAll(".adm-split--alone").length;
  const split = () => document.querySelectorAll(".adm-split").length;
  expect([split(), alone()]).toEqual([1, 1]);
  await pressStart();
  expect(theVideo()).not.toBeNull();
  expect([split(), alone()]).toEqual([1, 1]);
});
