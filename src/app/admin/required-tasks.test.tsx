import { act, cleanup, render, screen, within } from "@testing-library/react";
import type { FunctionReference, FunctionReturnType } from "convex/server";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import type { Role } from "../../../convex/lib/permissions";
import AdminConsole from "./admin-console";
import { startSession } from "./unsaved-changes";

type Own = FunctionReturnType<typeof api.onboarding.mine>["tasks"][number];
type Task = { [Field in keyof Own]: Own[Field] };

const server = vi.hoisted(() => ({
  me: {} as unknown,
  /** Undefined while loading. */
  tasks: undefined as unknown[] | undefined,
  failure: null as Error | null,
  asked: [] as unknown[],
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">, args: unknown) => {
    const name = getFunctionName(fn);
    if (name === "people:me") return server.me;
    if (name !== "onboarding:mine") return undefined;
    server.asked.push(args);
    if (server.failure) throw server.failure;
    return server.tasks && { clockedIn: false, tasks: server.tasks };
  },
  useAction: () => async () => null,
  useMutation: () => async () => null,
  useConvexConnectionState: () => ({ inflightMutations: 0 }),
}));

/** Noon in the shop on Dec 1, 2026, and some days after it. */
const day = (n: number) => Date.UTC(2026, 11, n, 18);

let made = 0;
const task = (fields: Partial<Task> = {}): Task => ({
  assignmentId: `task-${++made}` as Task["assignmentId"],
  kind: "video",
  title: `Task ${made}`,
  state: "open",
  givenAt: day(1),
  closedAt: null,
  closedBy: null,
  misfit: null,
  seconds: null,
  secondsLeft: null,
  askedAgain: null,
  ...fields,
});
const closed = (fields: Partial<Task> = {}) =>
  task({
    state: "waived",
    closedAt: day(3),
    closedBy: "Hana Example",
    ...fields,
  });

const as = (role: Role, permissions: string[] = []) => {
  server.me = { id: "me", name: "Pat Example", role, permissions };
};
const show = (tasks: Task[] | undefined, search = "?screen=tasks") => {
  server.tasks = tasks;
  window.history.replaceState(null, "", `/admin${search}`);
  return render(<AdminConsole />);
};
const list = () => screen.getByRole("list", { name: "Required tasks" });
const rows = () =>
  within(list())
    .getAllByRole("listitem")
    .map((row) => row.textContent?.replace(/\s+/g, " "));
const title = () => screen.getByRole("heading", { level: 1 });

beforeEach(() => {
  as("employee");
  server.failure = null;
  server.asked = [];
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
});

afterEach(() => {
  cleanup();
  startSession();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("the list", () => {
  test.each<[string, Partial<Task>]>([
    ["Video To do", {}],
    ["Video, less than a minute To do", { seconds: 59 }],
    ["Video, 1 minute To do", { seconds: 60 }],
    ["Video, 2 minutes To do", { seconds: 61 }],
    ["Video, 2 minutes To do", { seconds: 97 }],
    ["Video. Less than a minute left Started", { seconds: 97, secondsLeft: 0 }],
    ["Video. 1 minute left Started", { seconds: 97, secondsLeft: 60 }],
    ["Video. 2 minutes left Started", { seconds: 300, secondsLeft: 97 }],
    ["Read and sign To do", { kind: "sign" }],
    ["Open it, then sign that you received it To do", { kind: "acknowledge" }],
  ])("an open one reads: %s", (words, fields) => {
    show([task({ title: "It", ...fields })]);
    expect(rows()).toEqual([`It ${words}`]);
  });

  test.each<[string, Partial<Task>]>([
    ["Video, 2 minutes Done", { state: "done", seconds: 97 }],
    [
      "Open it, then sign that you received it Received",
      { state: "done", kind: "acknowledge" },
    ],
    ["Read and sign Agreed and signed", { state: "done", kind: "sign" }],
    ...(["waived", "paper", "declined"] as const).map(
      (state): [string, Partial<Task>] => [
        "Read and sign Closed by Hana Example, Dec 3, 2026",
        { state, kind: "sign", closedBy: "Hana Example" },
      ],
    ),
    [
      "Video Closed by someone who no longer has an account, Dec 3, 2026",
      { state: "waived" },
    ],
  ])("an ended one reads: %s", (words, fields) => {
    show([task({ title: "It", closedAt: day(3), ...fields }), task()]);
    expect(rows()[0]).toBe(`It ${words}`);
  });

  const HR_CAN = " HR or the owner can close this task.";
  test.each<[NonNullable<Task["misfit"]>, string, string, string]>([
    [
      "wrongWorkType",
      "This document isn't meant for your work type.",
      HR_CAN,
      "Not meant for your work type",
    ],
    [
      "workTypeNotSet",
      "Your work type isn't set yet. A developer can set it.",
      "",
      "Your work type isn't set yet",
    ],
    ["notMarked", "This document can't be opened yet.", HR_CAN, "To do"],
  ])("%s says why, and who can help", (misfit, why, ask, state) => {
    for (const role of ["employee", "owner", "developer"] as const) {
      as(role);
      show([task({ title: "It", kind: "sign", misfit })]);
      const help = role === "employee" ? ask : "";
      expect(rows(), role).toEqual([`It ${why}${help} ${state}`]);
      cleanup();
    }
  });

  test.each(["hr", "owner", "developer"] as const)(
    "%s reads the words for the person, whatever the address says",
    (role) => {
      as(role, ["onboarding.manage"]);
      for (const search of ["", "&viewer=hr"]) {
        show(
          [task({ state: "done", closedAt: day(2) }), task()],
          `?screen=tasks${search}`,
        );
        expect(within(list()).getByText("Done")).toBeVisible();
        expect(document.body).not.toHaveTextContent("watched here");
        cleanup();
      }
      expect(new Set(server.asked.map((args) => JSON.stringify(args)))).toEqual(
        new Set(['{"token":"the-token"}']),
      );
    },
  );

  test("opens for everybody signed in, with no menu row lit", () => {
    for (const permissions of [[], ["settings.shop", "jobs.read.all"]]) {
      as("employee", permissions);
      show([task({ title: "It" })]);
      expect(title()).toHaveTextContent("Your required tasks");
      expect(rows()).toEqual(["It Video To do"]);
      expect(document.querySelector("nav [aria-current]")).toBeNull();
      expect(screen.queryByText(/can't open|No sections are open/)).toBeNull();
      cleanup();
    }
  });

  test("the title takes the focus when the screen opens from another one", () => {
    as("employee", ["jobs.read.all"]);
    show([task()], "?screen=jobs");
    expect(title()).not.toHaveTextContent("Your required tasks");
    act(() => {
      window.history.pushState(null, "", "/admin?screen=tasks");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(title()).toHaveTextContent("Your required tasks");
    expect(title()).toHaveFocus();
  });

  test("only counts what was given since nothing was open", () => {
    const old = [
      task({ state: "done", closedAt: day(2) }),
      closed({ closedAt: day(4) }),
      task({ state: "done", closedAt: day(2) }),
    ];
    show([...old, task({ title: "New", givenAt: day(5) })]);
    expect(rows()).toEqual(["New Video To do"]);
    expect(screen.getByText("0 of 1 done")).toBeVisible();
    cleanup();

    // Given while one of the old ones was still open.
    show([...old, task({ givenAt: day(3) })]);
    expect(rows()).toHaveLength(4);
    expect(screen.getByText("1 left of 4")).toBeVisible();
  });

  test("shows the progress in words, and in blocks that aren't read out", () => {
    show([task(), task({ state: "done", closedAt: day(2) }), task()]);
    const words = screen.getByText("1 of 3 done");
    const blocks = words.nextElementSibling;
    expect(blocks).toHaveAttribute("aria-hidden", "true");
    expect(blocks?.children).toHaveLength(3);
    expect(blocks?.querySelectorAll(".ob-steps__done")).toHaveLength(1);
    expect(screen.getByText(/The admin is open/)).toHaveTextContent(
      "The admin is open. Please finish these soon.",
    );
    expect(within(list()).queryByRole("link")).toBeNull();
  });

  test("one closed while it is open changes in place and is said once, the last one too", () => {
    const [a, b] = [task({ title: "A" }), task({ title: "B" })];
    const { rerender } = show([a, b]);
    const now = (tasks: Task[]) => {
      server.tasks = tasks;
      server.me = { ...(server.me as object) };
      rerender(<AdminConsole />);
    };
    const said = () =>
      screen
        .getAllByRole("status")
        .map((it) => it.textContent?.replace(/\s+/g, " "))
        .filter((text) => text?.includes("is closed"));
    const end = {
      state: "waived",
      closedAt: day(3),
      closedBy: "Hana",
    } as const;

    now([{ ...a, ...end }, b]);
    expect(rows()).toEqual([
      "A Video Closed by Hana, Dec 3, 2026",
      "B Video To do",
    ]);
    expect(said()).toEqual(["A is closed: Closed by Hana, Dec 3, 2026."]);
    now([
      { ...a, ...end },
      { ...b, ...end },
    ]);
    expect(said()).toEqual(["B is closed: Closed by Hana, Dec 3, 2026."]);
    expect(
      screen.getByText("You have no required tasks right now."),
    ).toBeVisible();
    expect(screen.queryByText(/finish these soon|done$/)).toBeNull();
  });

  test("shows bars while loading, keeps the title and says when it is offline", () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    show(undefined);
    expect(title()).toHaveTextContent("Your required tasks");
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/\d/);
    expect(screen.queryByText("You're offline.")).toBeNull();
    onLine.mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("offline")));
    expect(screen.getByText("You're offline.")).toHaveRole("status");
  });

  test("shows the usual box when it fails, and keeps the menu", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.failure = new Error("no connection");
    show([]);
    expect(screen.getByText("This screen didn't load")).toBeVisible();
    expect(screen.getByRole("button", { name: /^Account/ })).toBeVisible();
  });
});
