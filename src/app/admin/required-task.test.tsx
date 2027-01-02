import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import AdminConsole from "./admin-console";
import { TASK_PAGES, type TaskPageProps } from "./required-task";
import type { Task } from "./required-tasks";
import { startSession } from "./unsaved-changes";

const server = vi.hoisted(() => ({
  /** Undefined while loading. */
  tasks: undefined as unknown[] | undefined,
  failure: null as Error | null,
  me: {} as unknown,
  start: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) => {
    const name = getFunctionName(fn);
    if (name === "people:me") return server.me;
    if (name !== "onboarding:mine") return undefined;
    if (server.failure) throw server.failure;
    return server.tasks && { clockedIn: false, tasks: server.tasks };
  },
  useAction: () => async () => null,
  useMutation: (fn: FunctionReference<"mutation">) =>
    getFunctionName(fn) === "onboarding:start"
      ? server.start
      : async () => null,
  useConvexConnectionState: () => ({ inflightMutations: 0 }),
}));

const task = (id: string, fields: Partial<Task> = {}): Task => ({
  assignmentId: id as Task["assignmentId"],
  kind: "video",
  title: `Task ${id}`,
  required: true,
  state: "open",
  givenAt: Date.UTC(2026, 11, 1, 18),
  closedAt: null,
  closedBy: null,
  misfit: null,
  act: null,
  seconds: 97,
  secondsLeft: null,
  askedAgain: null,
  sent: [],
  ...fields,
});

const show = (id: string, ...tasks: Task[]) => {
  server.tasks = tasks;
  window.history.replaceState(null, "", `/admin?screen=task&id=${id}`);
  return render(<AdminConsole />);
};
/** The real ones, which are taken away before each test. */
const REAL_PAGES = { ...TASK_PAGES };
const title = () => screen.getByRole("heading", { level: 1 });
const NO_PAGE =
  "This task can't be opened here yet. Need help? Ask the office.";

/** Stands in for the page of a kind. It counts what is done on it. */
function FakePage({ back, next, onOpen, ...props }: TaskPageProps) {
  const [presses, setPresses] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setPresses(presses + 1)}>
        {JSON.stringify(props)} pressed {presses}
      </button>
      <button type="button" onClick={back.onOpen}>
        To {back.label}
      </button>
      {next && (
        <button type="button" onClick={() => onOpen(next)}>
          Next
        </button>
      )}
    </>
  );
}
const page = () => screen.queryByRole("button", { name: /pressed/ });

beforeEach(() => {
  // Real pages too: a test brings its own.
  for (const kind of ["video", "sign", "acknowledge", "taxform"] as const) {
    delete TASK_PAGES[kind];
  }
  server.me = { id: "me", name: "Pat", role: "employee", permissions: [] };
  server.failure = null;
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
});

afterEach(() => {
  cleanup();
  startSession();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

test("the page of a kind gets its own task, and stays when that is done", async () => {
  TASK_PAGES.sign = FakePage;
  const mine = task("b", { kind: "sign" });
  const { rerender } = show("b", task("a", { kind: "sign" }), mine);
  expect(title()).toHaveTextContent("Task b");
  expect(page()).toHaveTextContent(
    `${JSON.stringify({ token: "the-token", task: mine })} pressed 0`,
  );
  expect(screen.queryByText("Read and sign")).toBeNull();
  await userEvent.click(page() as HTMLElement);

  const done = { ...mine, state: "done", closedAt: mine.givenAt } as const;
  server.tasks = [done];
  server.me = { ...(server.me as object) };
  rerender(<AdminConsole />);
  expect(page()).toHaveTextContent(
    `${JSON.stringify({ token: "the-token", task: done })} pressed 1`,
  );
  // By keyboard: a second click this soon on another button is dropped.
  screen.getByRole("button", { name: "To Your required tasks" }).focus();
  await userEvent.keyboard("{Enter}");
  expect(window.location.search).toBe("?screen=tasks");
});

test("a video opens its own page, where Start video starts that task", async () => {
  TASK_PAGES.video = REAL_PAGES.video;
  server.start.mockRejectedValueOnce(new Error("down"));
  show("b", task("a"), task("b"));
  expect(title()).toHaveTextContent("Task b");
  expect(server.start).not.toHaveBeenCalled();

  // On the picture, and under it.
  const [button] = screen.getAllByRole("button", { name: "Start video" });
  await userEvent.click(button as HTMLElement);
  expect(server.start).toHaveBeenCalledExactlyOnceWith({
    token: "the-token",
    assignmentId: "b",
  });
  expect(screen.getByText(/The video didn't start\./)).toBeVisible();
});

test("a kind without a page says so, open or ended", () => {
  TASK_PAGES.sign = FakePage;
  show("a", task("a"));
  expect(title()).toHaveTextContent("Task a");
  expect(screen.getByText("Video, 2 minutes")).toBeVisible();
  expect(screen.getByText("To do")).toBeVisible();
  expect(screen.getByText(NO_PAGE)).toBeVisible();
  expect(page()).toBeNull();
  cleanup();

  show("a", task("a", { state: "done", closedAt: Date.UTC(2026, 11, 2, 18) }));
  expect(screen.getByText("Done")).toBeVisible();
  expect(screen.getByText(NO_PAGE)).toBeVisible();
});

test("one that doesn't fit never opens its page", () => {
  TASK_PAGES.sign = FakePage;
  const misfit = task("a", { kind: "sign", misfit: "wrongWorkType" });
  show("a", misfit);
  expect(
    screen.getByText(
      /isn't meant for your work type. The owner can close this task\./,
    ),
  ).toBeVisible();
  expect(screen.getByText("Not meant for your work type")).toBeVisible();
  // Under the title, and once more as a button.
  expect(
    screen.getAllByRole("link", { name: "Your required tasks" }),
  ).toHaveLength(2);
  expect(page()).toBeNull();
  expect(screen.queryByText(NO_PAGE)).toBeNull();
  cleanup();

  // They can close it themselves.
  server.me = { ...(server.me as object), role: "owner" };
  show("a", misfit);
  expect(screen.queryByText(/The owner can/)).toBeNull();
});

const CLOSED = "You can't sign this here now.";

test("a paper that stops fitting while it is open says so, and opens fresh", async () => {
  TASK_PAGES.sign = FakePage;
  const mine = task("a", { kind: "sign" });
  const misfit = { ...mine, misfit: "wrongWorkType" } as const;
  const { rerender } = show("a", mine);
  const change = (now: Task) => {
    server.tasks = [now];
    server.me = { ...(server.me as object) };
    rerender(<AdminConsole />);
  };
  await userEvent.click(page() as HTMLElement);
  change(misfit);
  expect(document.activeElement).toHaveTextContent(
    `${CLOSED}You didn't sign it here, and nothing you filled in for signing was saved.`,
  );
  expect(
    screen.getByText(
      /isn't meant for your work type. The owner can close this task\./,
    ),
  ).toBeVisible();
  expect(page()).toBeNull();

  change(mine);
  expect(screen.queryByText(CLOSED)).toBeNull();
  expect(page()).toHaveTextContent("pressed 0");
  expect(title()).toHaveFocus();
  cleanup();

  // Not for one that nobody had open.
  show("a", misfit);
  expect(screen.queryByText(CLOSED)).toBeNull();
});

test("next is the first other open task that can be done here", async () => {
  TASK_PAGES.sign = FakePage;
  const sign = (id: string, fields?: Partial<Task>) =>
    task(id, { kind: "sign", ...fields });
  show(
    "b",
    task("a"),
    sign("misfit", { misfit: "wrongWorkType" }),
    sign("done", { state: "done", closedAt: Date.UTC(2026, 11, 2, 18) }),
    sign("b"),
    sign("c"),
  );
  await userEvent.click(page() as HTMLElement);
  screen.getByRole("button", { name: "Next" }).focus();
  await userEvent.keyboard("{Enter}");
  expect(window.location.search).toBe("?screen=task&id=c");
  expect(title()).toHaveTextContent("Task c");
  expect(title()).toHaveFocus();
  expect(page()).toHaveTextContent("pressed 0");
  cleanup();

  show("b", task("a"), sign("b"));
  expect(page()).toBeVisible();
  expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
});

test("next is the one that is due soonest", async () => {
  TASK_PAGES.sign = FakePage;
  const sign = (id: string, dueOn?: string) =>
    task(id, { kind: "sign", dueOn });
  show(
    "a",
    sign("a"),
    sign("b"),
    sign("c", "2027-01-09"),
    sign("d", "2027-01-08"),
  );
  await userEvent.click(page() as HTMLElement);
  screen.getByRole("button", { name: "Next" }).focus();
  await userEvent.keyboard("{Enter}");
  expect(window.location.search).toBe("?screen=task&id=d");
});

test("one that isn't on the list says so, and Back leads to the list", async () => {
  show("made-up", task("a"));
  expect(title()).toHaveTextContent("This task isn't on your list.");
  expect(screen.queryByText("Task a")).toBeNull();
  await userEvent.click(
    screen.getByRole("link", { name: "Your required tasks" }),
  );
  expect(title()).toHaveTextContent("Your required tasks");
  expect(window.location.search).toBe("?screen=tasks");

  screen.getByRole("link", { name: "Start video: Task a" }).focus();
  await userEvent.keyboard("{Enter}");
  expect(title()).toHaveTextContent("Task a");
  expect(title()).toHaveFocus();
  expect(window.location.search).toBe("?screen=task&id=a");
});

test("shows bars while loading, and the standard message when it fails", () => {
  show("a", task("a"));
  cleanup();
  server.tasks = undefined;
  render(<AdminConsole />);
  expect(screen.getByText("Loading…")).toBeInTheDocument();
  cleanup();

  vi.spyOn(console, "error").mockImplementation(() => {});
  server.failure = new Error("down");
  render(<AdminConsole />);
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});
