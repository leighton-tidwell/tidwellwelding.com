import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import AdminConsole from "./admin-console";
import { ask, dropQuestions } from "./ask";
import { NO_DRAFT } from "./reason-form";
import { TASK_PAGES } from "./required-task";
import type { Task } from "./required-tasks";
import { startSession, useUnsavedChanges } from "./unsaved-changes";

type Sent = {
  name: string;
  args: object;
  done: (value?: unknown) => void;
  refuse: (err: Error) => void;
};

const server = vi.hoisted(() => ({
  me: {} as Record<string, unknown>,
  tasks: undefined as unknown[] | undefined,
  /** Undefined while the clock still loads. */
  open: null as object | null | undefined,
  clockedIn: false,
  /** What archiving a job takes along: nothing. */
  preview: {
    label: "TSWS-J-010127",
    archived: false,
    plan: {
      records: [],
      blockers: [],
      clockedIn: [],
      unpaidCents: 0,
      seen: "1",
    },
  },
  /** Queries that throw. */
  broken: new Set<string>(),
  /** Calls on their way, as Convex counts them. */
  inflight: 0,
  asked: new Set<string>(),
  sent: [] as unknown[],
}));
const sent = () => server.sent as Sent[];

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) => {
    const name = getFunctionName(fn);
    server.asked.add(name);
    if (server.broken.has(name)) throw new Error("no connection");
    if (name === "people:me") return server.me;
    if (name === "onboarding:mine") {
      return (
        server.tasks && { clockedIn: server.clockedIn, tasks: server.tasks }
      );
    }
    if (name === "timeClock:myDay") {
      return server.open === undefined ? undefined : { open: server.open };
    }
    if (name === "people:myProfile") {
      return { name: "Pat", phone: null, email: "pat@example.test" };
    }
    if (name === "archive:preview") return server.preview;
    return undefined;
  },
  useAction: () => async () => null,
  useMutation: (fn: FunctionReference<"mutation">) => (args: object) =>
    new Promise((done, refuse) => {
      server.sent.push({ name: getFunctionName(fn), args, done, refuse });
    }),
  useConvexConnectionState: () => ({
    inflightMutations: server.inflight,
  }),
}));

const task = (id: string, fields: Partial<Task> = {}): Task => ({
  assignmentId: id as Task["assignmentId"],
  kind: "video",
  title: `Task ${id}`,
  state: "open",
  givenAt: Date.UTC(2026, 11, 1, 18),
  closedAt: null,
  closedBy: null,
  misfit: null,
  seconds: 97,
  secondsLeft: null,
  askedAgain: null,
  ...fields,
});

/** A task page with something to type in. */
function FakePage() {
  const [text, setText] = useState("");
  const { markEdited } = useUnsavedChanges();
  return (
    <input
      aria-label="Answer"
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        markEdited();
      }}
    />
  );
}

const TITLE = "Finish these to start";
const open = (search = "") => {
  window.history.replaceState(null, "", `/admin${search}`);
  return render(<AdminConsole />);
};
const change = (
  { rerender }: ReturnType<typeof render>,
  me: Record<string, unknown> = {},
) => {
  server.me = { ...server.me, ...me };
  rerender(<AdminConsole />);
};
const button = (name: string) => screen.getByRole("button", { name });
const noButton = (name: string) =>
  expect(screen.queryByRole("button", { name })).toBeNull();
const title = () => screen.getByRole("heading", { level: 1 });
const frame = () =>
  screen.queryByRole("navigation", { name: "While you finish your tasks" });
const clock = () => screen.queryByRole("region", { name: "Your clock" });
const since = Date.UTC(2026, 11, 2, 14);
const on = (kind: "shop" | "job" | "break") => ({
  kind,
  job: null,
  since,
  shiftStartedAt: since,
});

let wide = false;
beforeEach(() => {
  delete TASK_PAGES.video;
  wide = false;
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: wide }),
  );
  server.me = {
    id: "me",
    name: "Pat",
    role: "manager",
    permissions: ["time.own", "jobs.read.all", "businesses.read"],
    locked: true,
  };
  server.tasks = [task("a"), task("b")];
  server.open = null;
  server.clockedIn = false;
  server.broken.clear();
  server.inflight = 0;
  server.asked.clear();
  server.sent = [];
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
});

afterEach(() => {
  // A notice stays until it is read, also for the next test.
  act(dropQuestions);
  while (screen.queryByRole("alertdialog")) fireEvent.click(button("OK"));
  cleanup();
  startSession();
  window.sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("which screens open", () => {
  test.each([
    "",
    "?screen=profile",
    "?screen=jobs",
    "?screen=job&id=j1",
    "?screen=time",
    "?screen=settings",
    "?screen=people",
    "?screen=resources",
    "?screen=made-up",
  ])("/admin%s shows the tasks and asks for nothing else", (search) => {
    open(search);
    expect(title()).toHaveTextContent(TITLE);
    expect(window.location.search).toBe("?screen=tasks");
    expect([...server.asked].sort()).toEqual([
      "onboarding:mine",
      "people:me",
      "timeClock:myDay",
    ]);
    expect(screen.queryByText(/can't open that page/)).toBeNull();
    expect(screen.queryByText(/^You have 2 required tasks/)).toBeNull();
  });

  test("a task opens at its own address", () => {
    open("?screen=task&id=a");
    expect(title()).toHaveTextContent("Task a");
    expect(window.location.search).toBe("?screen=task&id=a");
    expect(server.asked).toEqual(new Set(["people:me", "onboarding:mine"]));
    expect(frame()).not.toBeNull();
  });

  test.each(["owner", "developer"])(
    "the %s isn't held up by an answer that holds a manager",
    (role) => {
      const page = open("?screen=tasks");
      expect(frame()).not.toBeNull();
      change(page, { role });
      expect(title()).toHaveTextContent("Your required tasks");
      expect(frame()).toBeNull();
      expect(clock()).toBeNull();
      expect(button("Menu")).toBeInTheDocument();
    },
  );

  test("the address and the storage turn it neither off nor on", () => {
    window.sessionStorage.setItem("locked", "false");
    const page = open("?screen=jobs&locked=false");
    expect(title()).toHaveTextContent(TITLE);
    expect(server.asked.has("jobs:list")).toBe(false);
    page.unmount();

    server.me = { ...server.me, locked: false };
    server.asked.clear();
    window.sessionStorage.setItem("locked", "true");
    open("?screen=tasks&locked=true");
    expect(title()).toHaveTextContent("Your required tasks");
    expect(
      screen.getByText("The admin is open. Please finish these soon."),
    ).toBeVisible();
    expect(frame()).toBeNull();
    expect(server.asked.has("timeClock:myDay")).toBe(false);
  });
});

describe("the frame", () => {
  test("holds the way to the tasks and Sign out, and no menu", () => {
    open();
    const nav = frame() as HTMLElement;
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Required tasks"]);
    expect(links[0]).toHaveAttribute("aria-current", "page");
    const bar = screen.getByRole("banner");
    expect(within(bar).getAllByRole("button")).toEqual([button("Sign out")]);
    expect(within(bar).getAllByRole("link")).toHaveLength(2);
    expect(screen.queryByText("Pat")).toBeNull();
  });

  test("its first link skips to the title and keeps the address", () => {
    open();
    const skip = screen.getByRole("link", { name: "Skip to your tasks" });
    expect(screen.getAllByRole("link")[0]).toBe(skip);
    fireEvent.click(skip);
    expect(title()).toHaveFocus();
    expect(window.location.hash).toBe("");
  });

  test("its first link goes to the page while a task still loads", () => {
    server.tasks = undefined;
    open("?screen=task&id=a");
    const main = screen.getByRole("main");
    fireEvent.click(screen.getByRole("link", { name: "Skip to your tasks" }));
    expect(main).toHaveFocus();
    act(() => button("Sign out").focus());
    expect(main).not.toHaveAttribute("tabindex");
  });

  test("Sign out asks about what was typed, and so does the list", () => {
    TASK_PAGES.video = FakePage;
    open("?screen=task&id=a");
    fireEvent.change(screen.getByLabelText("Answer"), {
      target: { value: "half" },
    });
    for (const name of ["Required tasks", "Your required tasks"]) {
      fireEvent.click(screen.getByRole("link", { name }));
      fireEvent.click(button("Keep editing"));
      expect(screen.getByLabelText("Answer")).toHaveValue("half");
    }
    fireEvent.click(button("Sign out"));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    expect(screen.getByLabelText("Answer")).toHaveValue("half");
  });

  test("Sign out ends the session", async () => {
    open();
    fireEvent.click(button("Sign out"));
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
    expect(sent().map(({ name }) => name)).toEqual(["auth:logout"]);
  });

  test("a menu that was open doesn't keep the page out of reach", () => {
    server.me = { ...server.me, locked: false };
    const page = open("?screen=tasks");
    fireEvent.click(button("Menu"));
    expect(screen.getByRole("main", { hidden: true })).toHaveAttribute("inert");
    change(page, { locked: true });
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
  });

  test("an open task page stays as it is when the lock comes or goes", () => {
    TASK_PAGES.video = FakePage;
    const page = open("?screen=task&id=a");
    const answer = screen.getByLabelText("Answer");
    fireEvent.change(answer, { target: { value: "half" } });
    answer.focus();
    for (const locked of [false, true]) {
      change(page, { locked });
      expect(frame() !== null).toBe(locked);
      expect(screen.getByLabelText("Answer")).toBe(answer);
      expect(answer).toHaveValue("half");
      expect(answer).toHaveFocus();
    }
  });
});

describe("the list's words", () => {
  test("one task, several, and none loaded yet", () => {
    server.tasks = [task("a")];
    const page = open();
    expect(title()).toHaveTextContent("One task before the admin opens");
    expect(
      screen.getByText(
        "Finish your required tasks to open the rest of the admin.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/The admin is open/)).toBeNull();

    server.tasks = undefined;
    change(page);
    expect(title()).toHaveTextContent("Your required tasks");
    expect(screen.queryByText("Do them in any order.")).toBeNull();
  });

  test("a list that fails leaves the clock, the frame and Sign out", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.broken.add("onboarding:mine");
    server.open = on("shop");
    open();
    expect(screen.getByText("This screen didn't load")).toBeVisible();
    expect(button("Clock out")).toBeVisible();
    expect(frame()).not.toBeNull();
    expect(button("Sign out")).toBeVisible();
    fireEvent.click(screen.getByRole("link", { name: "Skip to your tasks" }));
    expect(button("Try again")).toHaveFocus();
  });
});

describe("the clock", () => {
  test.each([
    ["shop", "You're clocked in", ["Clock out"]],
    ["job", "You're clocked in on a job", ["Switch to shop time", "Clock out"]],
    ["break", "You're on a break", ["Clock out"]],
  ] as const)("on %s", (kind, line, buttons) => {
    server.open = on(kind);
    open();
    const card = within(clock() as HTMLElement);
    expect(card.getByText(line)).toBeVisible();
    expect(card.getAllByRole("button").map((b) => b.textContent)).toEqual(
      buttons,
    );
  });

  test("is only for somebody clocked in who has hours of their own", () => {
    server.open = on("shop");
    const page = open();
    expect(clock()).not.toBeNull();
    server.asked.clear();
    change(page, { permissions: [] });
    expect(clock()).toBeNull();
    expect(server.asked.has("timeClock:myDay")).toBe(false);
    page.unmount();

    server.me = { ...server.me, permissions: ["time.own"] };
    server.open = null;
    open();
    expect(clock()).toBeNull();
    expect(server.asked.has("timeClock:myDay")).toBe(true);
  });

  test("comes before the list on a phone and after it beside it", () => {
    server.open = on("shop");
    open();
    const listFirst = () =>
      Boolean(
        (clock() as HTMLElement).compareDocumentPosition(
          screen.getByRole("list", { name: "Required tasks" }),
        ) & Node.DOCUMENT_POSITION_PRECEDING,
      );
    expect(listFirst()).toBe(false);
    const card = clock();
    wide = true;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(listFirst()).toBe(true);
    expect(clock()).toBe(card);
  });

  test("a shift that ends elsewhere is read out", () => {
    server.open = on("shop");
    const page = open();
    server.open = null;
    change(page);
    const [line, spoken] = screen.getAllByText("You're clocked out.");
    expect(line).toBeVisible();
    expect(spoken?.closest("[aria-live]")).toBeInTheDocument();
  });

  test("two presses send one clock out, and the words get the focus", async () => {
    server.open = on("shop");
    const page = open();
    button("Clock out").focus();
    fireEvent.click(button("Clock out"));
    fireEvent.click(button("Clocking out…"));
    expect(button("Clocking out…")).toHaveFocus();
    expect(
      screen.getByText(
        "Your last change is still being saved. Try again after that.",
      ),
    ).toBeVisible();
    expect(sent()).toMatchObject([
      { name: "timeClock:clockOut", args: { token: "the-token" } },
    ]);

    server.open = null;
    change(page);
    await act(async () => sent()[0]?.done("shift-1"));
    // Its second copy, for a screen reader, is only for when this has no focus.
    expect(screen.getByText("You're clocked out.")).toHaveFocus();
    noButton("Clock out");
    noButton("Clock in");
    // Without a place to read in this browser, that is what is added.
    await waitFor(() =>
      expect(sent().map(({ name }) => name)).toEqual([
        "timeClock:clockOut",
        "timeClock:addPunchLocation",
      ]),
    );
  });

  test("a slow one says to keep the page open, and is not sent again", async () => {
    vi.useFakeTimers();
    server.open = on("shop");
    server.inflight = 1;
    open();
    fireEvent.click(button("Clock out"));
    const words = "Not saved yet. Keep this page open.";
    expect(screen.queryByText(words)).toBeNull();
    await act(async () => vi.advanceTimersByTime(2_000));
    // Once: the console's own notice leaves it to the clock.
    expect(screen.getByText(words)).toBeVisible();
    await act(async () => vi.advanceTimersByTime(600_000));
    expect(sent()).toHaveLength(1);
    await act(async () => sent()[0]?.done("shift-1"));
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(screen.getByText("Adding your location.")).toBeVisible();
  });

  test("a refusal says why, and it can be pressed again", async () => {
    server.open = on("job");
    open();
    fireEvent.click(button("Clock out"));
    await act(async () =>
      sent()[0]?.refuse(new ConvexError("Ask the office to fix your hours.")),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Not clocked out. Ask the office to fix your hours.",
    );
    expect(button("Clock out")).toHaveAttribute("aria-busy", "false");

    fireEvent.click(button("Switch to shop time"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Switching…")).toBeVisible();
    expect(sent()[1]).toMatchObject({
      name: "timeClock:switchTo",
      args: { token: "the-token", kind: "shop" },
    });
    await act(async () => sent()[1]?.refuse(new ConvexError("Not now.")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Not switched. Not now.",
    );
  });

  test("a clock that can't be read says so, and the tasks stay", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.broken.add("timeClock:myDay");
    server.open = on("shop");
    open();
    expect(
      screen.getByText("We can't see if you're clocked in."),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: /Task a/ })).toBeVisible();
    expect(button("Sign out")).toBeVisible();
    server.broken.clear();
    fireEvent.click(button("Try again"));
    expect(button("Clock out")).toBeVisible();
  });

  test("a slow one says so too when the clock can't be read", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.open = on("shop");
    const page = open();
    fireEvent.click(button("Clock out"));
    server.broken.add("timeClock:myDay");
    change(page);
    const words = "Not saved yet. Keep this page open.";
    expect(screen.queryByText(words)).toBeNull();
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(
      screen.getByText("We can't see if you're clocked in."),
    ).toBeVisible();
    expect(screen.getByText(words)).toBeVisible();
    await act(async () => sent()[0]?.done("shift-1"));
    expect(screen.queryByText(words)).toBeNull();
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(screen.getByText("Adding your location.")).toBeVisible();

    server.open = undefined;
    server.broken.clear();
    fireEvent.click(button("Try again"));
    expect(screen.queryByText("You're clocked out.")).toBeNull();
    server.open = null;
    change(page);
    expect(screen.getByText("You're clocked out.")).toBeVisible();
  });

  test("one still being saved when the list is left says so if it fails", async () => {
    server.open = on("shop");
    open();
    fireEvent.click(button("Clock out"));
    fireEvent.click(screen.getByRole("link", { name: /Task a/ }));
    await act(async () => sent()[0]?.refuse(new Error("no answer")));
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      /^Your time clock change was not saved\..* Open your required tasks/,
    );
  });
});

describe("when the last task ends", () => {
  const ended = (state: Task["state"], minute: number): Partial<Task> => ({
    state,
    closedAt: Date.UTC(2026, 11, 2, 15, minute),
  });
  const finish = (
    page: ReturnType<typeof render>,
    tasks = [task("a", ended("done", 1)), task("b", ended("done", 2))],
  ) => {
    server.tasks = tasks;
    change(page, { locked: false });
  };
  const DONE =
    "That was the last one. The rest of the admin is open to you now.";
  const CLOSED = "Your last task is closed. The rest of the admin is open.";

  test.each(["?screen=tasks", "?screen=task&id=b"])(
    "/admin%s becomes the finished page, with the title in focus",
    (search) => {
      const page = open(search);
      finish(page);
      expect(title()).toHaveTextContent("You're all set");
      expect(title()).toHaveFocus();
      expect(screen.getByText(DONE)).toBeVisible();
      expect(screen.getByText("All 2 done")).toBeVisible();
      expect(frame()).toBeNull();
      expect(button("Menu")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("link", { name: "Go to Time" }));
      expect(window.location.search).toMatch(/^\?screen=time/);
    },
  );

  test("it isn't shown again after a reload", () => {
    const page = open();
    finish(page);
    expect(title()).toHaveTextContent("You're all set");
    page.unmount();
    open("?screen=tasks");
    expect(title()).toHaveTextContent("Your required tasks");
    expect(screen.queryByText("You're all set")).toBeNull();
  });

  test("the last one was closed by somebody else", () => {
    const page = open();
    finish(page, [task("a", ended("waived", 5)), task("b", ended("done", 2))]);
    expect(screen.getByText(CLOSED)).toBeVisible();
    expect(screen.queryByText(/^All 2/)).toBeNull();
  });

  test("somebody clocked in is told so", () => {
    server.clockedIn = true;
    const page = open();
    finish(page);
    expect(screen.getByText(`${DONE} You're still clocked in.`)).toBeVisible();
    expect(sent()).toEqual([]);
  });

  test("a clock out refused after the opening names where to do it again", async () => {
    server.open = on("shop");
    const page = open();
    fireEvent.click(button("Clock out"));
    finish(page);
    await act(async () => sent()[0]?.refuse(new Error("no answer")));
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Open your required tasks or Time and try again.",
    );
  });

  test("without Time, the button goes to the admin", () => {
    server.me = { ...server.me, permissions: ["jobs.read.all"] };
    const page = open();
    finish(page);
    expect(screen.queryByRole("link", { name: "Go to Time" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Go to the admin" }));
    expect(window.location.search).toMatch(/^\?screen=/);
    expect(window.location.search).not.toBe("?screen=tasks");
  });

  test("with tasks still open the list stays, and takes the focus from the clock", () => {
    server.open = on("shop");
    const page = open();
    button("Clock out").focus();
    change(page, { locked: false });
    expect(title()).toHaveFocus();
    expect(title()).toHaveTextContent("Your required tasks");
    // They end later, when the console is long open.
    finish(page);
    expect(title()).toHaveTextContent("Your required tasks");
  });

  test("a new task on top of the finished page is told", () => {
    const page = open();
    finish(page);
    server.tasks = [task("c")];
    change(page, { locked: true });
    expect(title()).toHaveTextContent("One task before the admin opens");
    expect(title()).toHaveFocus();
    expect(screen.getByText(/^You have a new required task/)).not.toHaveClass(
      "admin-sr-only",
    );
  });

  test.each([
    ["done", "All tasks are done. The rest of the admin is open."],
    ["waived", CLOSED],
  ] as const)(
    "a task's own page stays, and it is said (%s)",
    (state, words) => {
      TASK_PAGES.video = FakePage;
      const page = open("?screen=task&id=b");
      const answer = screen.getByLabelText("Answer");
      fireEvent.change(answer, { target: { value: "half" } });
      answer.focus();
      const status = screen
        .getAllByRole("status")
        .find((one) => one.nextElementSibling === answer);
      expect(status).toBeEmptyDOMElement();
      finish(page, [task("a", ended("done", 1)), task("b", ended(state, 2))]);
      expect(status).toHaveTextContent(words);
      expect(screen.getByLabelText("Answer")).toBe(answer);
      expect(answer).toHaveValue("half");
      expect(answer).toHaveFocus();
    },
  );

  test("the focus moves to the title when it was in the frame", () => {
    TASK_PAGES.video = FakePage;
    const page = open("?screen=task&id=b");
    screen.getByRole("link", { name: "Required tasks" }).focus();
    finish(page);
    expect(title()).toHaveTextContent("Task b");
    expect(title()).toHaveFocus();
  });
});

describe("when a new task closes the console", () => {
  const NEW = "You have a new required task.";
  const AGAIN = "Finish it and the rest of the admin opens again.";
  beforeEach(() => {
    server.me = { ...server.me, locked: false };
  });

  test("another page gives way to the list, which says why", () => {
    const page = open("?screen=time");
    change(page, { locked: true });
    expect(title()).toHaveTextContent(TITLE);
    expect(title()).toHaveFocus();
    expect(screen.getByText(`${NEW} ${AGAIN}`)).toBeVisible();
    expect(screen.getByText(`${NEW} ${AGAIN}`)).not.toHaveClass(
      "admin-sr-only",
    );
    fireEvent.click(screen.getByRole("link", { name: /Task a/ }));
    expect(screen.queryByText(`${NEW} ${AGAIN}`)).toBeNull();
  });

  test("on the tasks it is only said to a screen reader", () => {
    const page = open("?screen=tasks");
    change(page, { locked: true });
    expect(screen.getByText(NEW)).toHaveClass("admin-sr-only");
  });

  test("a task page keeps what was typed, and nothing is called lost", () => {
    TASK_PAGES.video = FakePage;
    const page = open("?screen=task&id=a");
    fireEvent.change(screen.getByLabelText("Answer"), {
      target: { value: "half" },
    });
    change(page, { locked: true });
    expect(screen.getByLabelText("Answer")).toHaveValue("half");
    expect(screen.getByText(NEW)).toBeInTheDocument();
    expect(screen.queryByText(/What you were typing/)).toBeNull();
  });

  test.each([
    ["typing", " What you were typing was not saved."],
    ["being saved", ""],
  ])("a form that goes away while %s", (stage, lost) => {
    const page = open("?screen=profile");
    fireEvent.change(screen.getByLabelText(/Full name/), {
      target: { value: "Pat Doe" },
    });
    if (stage === "being saved") fireEvent.click(button("Save changes"));
    change(page, { locked: true });
    expect(title()).toHaveTextContent(TITLE);
    expect(screen.getByText(`${NEW} ${AGAIN}${lost}`)).toBeVisible();
  });

  test("tasks that had all ended before don't make it say they are done", () => {
    const page = open("?screen=time");
    server.tasks = [task("a", { state: "done", closedAt: 1 })];
    change(page, { locked: true });
    expect(screen.getByText(`${NEW} ${AGAIN}`)).toBeVisible();
    expect(screen.queryByText("You're all set")).toBeNull();
  });

  /** A question over a screen that asks why. */
  const askWhy = () =>
    ask({
      text: "Why?",
      yes: "Archive",
      no: "Cancel",
      why: {
        kind: "pick",
        noun: "quote",
        fallback: "Not archived.",
        draft: { current: NO_DRAFT },
        send: () => new Promise(() => {}),
      },
    });

  test.each([
    ["in a question", "given", " What you were typing was not saved."],
    ["in a question", "being saved", ""],
    ["on its own screen", "given", " What you were typing was not saved."],
    ["on its own screen", "being saved", ""],
  ])("a reason %s that is %s", async (where, stage, lost) => {
    server.me = {
      ...server.me,
      permissions: ["jobs.read.all", "jobs.write"],
    };
    const inQuestion = where === "in a question";
    const page = open(inQuestion ? "" : "?screen=archiveJob&id=j1");
    if (inQuestion) act(askWhy);
    fireEvent.change(screen.getByLabelText(/^Reason/), {
      target: { value: "duplicate" },
    });
    if (stage === "being saved") {
      await act(async () => fireEvent.click(button("Archive")));
    }
    change(page, { locked: true });
    expect(screen.getByText(`${NEW} ${AGAIN}${lost}`)).toBeInTheDocument();
  });
});
