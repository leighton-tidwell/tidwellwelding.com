import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference, FunctionReturnType } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import AdminConsole from "./admin-console";
import { startSession } from "./unsaved-changes";

type Task = FunctionReturnType<typeof api.onboarding.tasks>[number];
/** The server's own answer has no edition yet. */
type Fields = Partial<Omit<Task, "edition">> & { edition?: string };

const server = vi.hoisted(() => ({
  me: {} as unknown,
  /** Undefined while loading. */
  tasks: undefined as unknown[] | undefined,
  failure: null as Error | null,
  asked: [] as unknown[],
  sent: [] as unknown[],
  answer: async () => {},
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">, args: unknown) => {
    const name = getFunctionName(fn);
    if (name === "people:me") return server.me;
    if (name === "people:list") return [];
    if (name !== "onboarding:tasks") return undefined;
    server.asked.push(args);
    if (server.failure) throw server.failure;
    return server.tasks;
  },
  useAction: () => async () => null,
  useMutation: (fn: FunctionReference<"mutation">) => async (args: unknown) => {
    server.sent.push([getFunctionName(fn), args]);
    await server.answer();
    return null;
  },
  useConvexConnectionState: () => ({ inflightMutations: 0 }),
}));

let made = 0;
const task = (fields: Fields = {}): Task => ({
  taskId: `task-${++made}` as Task["taskId"],
  kind: "video",
  title: `Task ${made}`,
  active: true,
  audience: null,
  seconds: 97,
  edition: null,
  replacement: null,
  notice: null,
  ...(fields as Partial<Task>),
});
const paper = (fields: Fields = {}) =>
  task({ kind: "sign", seconds: null, audience: "both", ...fields });

const w9 = (fields: Fields = {}) =>
  paper({ kind: "taxform", title: "W-9", audience: "contractor", ...fields });

const as = (...permissions: string[]) => {
  server.me = { id: "me", name: "Pat Example", role: "admin", permissions };
};
const show = (tasks: Task[] | undefined, search = "?screen=task-list") => {
  server.tasks = tasks;
  window.history.replaceState(null, "", `/admin${search}`);
  return render(<AdminConsole />);
};
const words = (at: Element | null | undefined) =>
  at?.textContent?.replace(/\s+/g, " ").trim();
const heading = () => words(screen.getByRole("heading", { level: 1 }));
/** Each group's heading with the rows under it, closed ones too. */
const groups = () =>
  [...document.querySelectorAll(".ob-task-groups h2")].map((h2) => [
    words(h2),
    ...[
      ...(h2.closest("section, .ob-unused")?.querySelectorAll("li") ?? []),
    ].map((li) => words(li.querySelector(".admin-row__main"))),
  ]);
/** With the keyboard: clicks in jsdom all land on one spot, where the console
 * drops a quick second one. */
const enter = async (at: HTMLElement) => {
  act(() => at.focus());
  await userEvent.keyboard("{Enter}");
};
const press = (name: string) => enter(screen.getByRole("button", { name }));
const open = (name: string | RegExp) => userEvent.click(screen.getByText(name));
const question = () => screen.getByRole("alertdialog");
const more = () => words(document.getElementById("adm-ask-more"));
const answer = async (name: string) => {
  await enter(within(question()).getByRole("button", { name }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
};

beforeEach(() => {
  as("users.read", "onboarding.manage");
  server.failure = null;
  server.asked = [];
  server.sent = [];
  server.answer = async () => {};
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
});

afterEach(() => {
  cleanup();
  startSession();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("who gets there", () => {
  test("People links to it, and it links back", async () => {
    show([], "?screen=people");
    await enter(screen.getByRole("link", { name: "Tasks and documents" }));
    expect(heading()).toBe("Tasks and documents");
    expect(server.asked).toContainEqual({ token: "the-token" });
    await enter(
      within(screen.getByRole("main")).getByRole("link", { name: "People" }),
    );
    await waitFor(() => expect(heading()).toBe("People"));
  });

  test("only the permission gives the link and the page", () => {
    show([task()], "?screen=people");
    expect(screen.getByText("Tasks and documents")).toBeTruthy();
    cleanup();
    show([task()]);
    expect(heading()).toBe("Tasks and documents");
    cleanup();
    server.asked = [];
    as("users.read");
    show([task()], "?screen=people");
    expect(heading()).toBe("People");
    expect(screen.queryByText("Tasks and documents")).toBeNull();
    cleanup();
    show([task()]);
    expect(screen.queryByText("Tasks and documents")).toBeNull();
    expect(server.asked).toEqual([]);
  });
});

describe("the list", () => {
  test("each task is in its group", () => {
    show([
      paper({ title: "A", active: false }),
      paper({ title: "B" }),
      task({ title: "C" }),
      task({ title: "D", active: false }),
      paper({ title: "E", kind: "acknowledge" }),
      w9({ active: false }),
    ]);
    expect(groups()).toEqual([
      ["Videos", "C Video, 2 minutes"],
      [
        "Documents",
        "B Read and sign · Both",
        "E Open it, then sign that you received it · Both",
      ],
      ["Not in use yet", "W-9 Fill in and sign · Contractors only"],
      ["No longer in use", "A Read and sign · Both", "D Video, 2 minutes"],
    ]);
    const unused = document.querySelector(".ob-unused");
    expect(unused).not.toHaveAttribute("open");
    expect(words(unused?.querySelector("summary"))).toBe("No longer in use2");
  });

  test.each<[string, Task]>([
    ["Video", task({ seconds: null })],
    ["Video, less than a minute", task({ seconds: 59 })],
    ["Video, 1 minute", task({ seconds: 60 })],
    ["Read and sign, edition 1.0 · Both", paper({ edition: "1.0" })],
    ["Read and sign · Employees only", paper({ audience: "employee" })],
    ["Read and sign · Contractors only", paper({ audience: "contractor" })],
    [
      "Read and sign · We can't tell who this is for.",
      paper({ audience: null }),
    ],
    [
      "Open it, then sign that you received it, edition 1.0 · Both",
      paper({ kind: "acknowledge", edition: "1.0" }),
    ],
    ["Fill in and sign · Contractors only", w9()],
  ])("a row reads: %s", (line, it) => {
    show([{ ...it, title: "It" }]);
    expect(groups()[0]?.[1]).toBe(`It ${line}`);
  });

  test("a W-9 in use can't be stopped, and says so", async () => {
    show([w9()]);
    expect(groups()).toEqual([
      ["Documents", "W-9 Fill in and sign · Contractors only"],
    ]);
    await open("W-9");
    expect(
      screen.getByText("The W-9 can't be taken out of use."),
    ).toBeVisible();
    expect(
      within(screen.getByRole("main")).queryByRole("button", { name: /using/ }),
    ).toBeNull();
  });

  test("only a video without a length says it can't be finished", () => {
    show([task({ seconds: null }), task(), paper()]);
    expect(screen.getAllByText(/could not read how long/)).toHaveLength(1);
  });

  test("the header says what the page lists", () => {
    show([task()]);
    screen.getByText("Every video and document for onboarding.");
  });

  test("only a video in use says where its name and files change", () => {
    show([
      task({ title: "In use" }),
      paper(),
      paper({ kind: "acknowledge" }),
      task({ active: false }),
      paper({ active: false, replacement: paper() }),
    ]);
    const line = screen.getByText("Change its name or its files in Resources.");
    expect(line.closest("li")).toHaveTextContent("In use");
    expect(line.querySelector("a")).toBeNull();
  });

  test("a replaced document says by what, and can't come back", () => {
    const next = paper({ title: "New rules" });
    show([paper({ title: "Old rules", active: false, replacement: next })]);
    screen.getByText("Old rules was replaced by New rules.");
    expect(screen.queryByText("Bring it back")).toBeNull();
  });

  test("with no tasks it says when there will be some", () => {
    show([]);
    screen.getByText("No tasks yet");
    screen.getByText(
      "Videos show here once they are saved in Resources. One that was already there shows after its next save.",
    );
  });

  test("while it loads it doesn't say there are none", () => {
    show(undefined);
    expect(heading()).toBe("Tasks and documents");
    expect(screen.queryByText("No tasks yet")).toBeNull();
  });

  test("when it can't be read, it can be tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.failure = new Error("down");
    show([task({ title: "Ladders" })]);
    server.failure = null;
    await press("Try again");
    screen.getByText("Ladders");
  });
});

describe("stop and bring back", () => {
  /** The server's list changes before its answer comes. */
  const moves = (it: Task) => {
    server.answer = async () => {
      server.tasks = [{ ...it, active: !it.active }];
    };
  };

  test("stop asks first, then sends it, and the focus follows", async () => {
    const it = task({ title: "Ladders" });
    moves(it);
    show([it]);
    await open("Ladders");
    await press("Stop using it");
    expect(words(question())).toContain('Stop using "Ladders"?');
    expect(more()).toBe(
      "It comes off nobody's list by itself. People who have it open keep it. It can't be given to anyone new.",
    );
    await answer("Keep it");
    expect(server.sent).toEqual([]);
    await press("Stop using it");
    await answer("Stop using it");
    expect(server.sent).toEqual([
      ["onboarding:retireTask", { token: "the-token", taskId: it.taskId }],
    ]);
    expect(groups()).toEqual([
      ["No longer in use", "Ladders Video, 2 minutes"],
    ]);
    expect(words(document.activeElement)).toBe("No longer in use1");
  });

  test.each<[string, Task, string]>([
    ["a video", task({ active: false }), ""],
    [
      "a document",
      paper({ active: false }),
      " Its last edition can be given to people again from now on.",
    ],
    [
      "a document with a known edition",
      paper({ active: false, edition: "1.0" }),
      " Its last edition, 1.0, can be given to people again from now on.",
    ],
  ])("bring back asks first and sends it: %s", async (_, it, end) => {
    moves(it);
    show([it]);
    await open("No longer in use");
    await press("Bring it back");
    expect(words(question())).toContain(`Use "${it.title}" again?`);
    expect(more()).toBe(`This gives it to nobody by itself.${end}`);
    await answer("Bring it back");
    expect(server.sent).toEqual([
      ["onboarding:unretireTask", { token: "the-token", taskId: it.taskId }],
    ]);
    expect(document.activeElement?.tagName).toBe("SUMMARY");
    expect(words(document.activeElement)).toContain(it.title);
    expect(words(document.activeElement)).toContain("It is in use again.");
  });

  test("starting a W-9 asks first, then sends it, and the focus follows", async () => {
    const it = w9({ active: false });
    moves(it);
    show([it]);
    expect(screen.queryByText("No longer in use")).toBeNull();
    await press("Start using it");
    expect(words(question())).toContain('Start using "W-9"?');
    expect(more()).toBe(
      "This gives it to nobody by itself. Once it is in use, it can't be taken out of use again.",
    );
    await answer("Not now");
    expect(server.sent).toEqual([]);
    await press("Start using it");
    await answer("Start using it");
    expect(server.sent).toEqual([
      ["onboarding:unretireTask", { token: "the-token", taskId: it.taskId }],
    ]);
    expect(groups()).toEqual([
      ["Documents", "W-9 Fill in and sign · Contractors only It is in use."],
    ]);
    expect(document.activeElement?.tagName).toBe("SUMMARY");
    expect(words(document.activeElement)).toContain("W-9");
  });

  test.each([
    [
      "the server's words",
      new ConvexError("W-9s can't be signed right now. Tell the owner."),
      "W-9s can't be signed right now. Tell the owner.",
    ],
    ["no answer", new Error("down"), "It is still not in use. Try again."],
  ])(
    "a W-9 that can't be started stays, and says why: %s",
    async (_, failure, why) => {
      server.answer = async () => {
        throw failure;
      };
      show([w9({ active: false })]);
      await press("Start using it");
      await answer("Start using it");
      expect(await screen.findByRole("alert")).toHaveTextContent(why);
      expect(groups()).toEqual([
        ["Not in use yet", "W-9 Fill in and sign · Contractors only"],
      ]);
      screen.getByRole("button", { name: "Start using it" });
    },
  );

  test("once someone else stops it, it isn't called in use again", async () => {
    const it = task({ title: "Ladders", active: false });
    moves(it);
    const page = show([it]);
    await open("No longer in use");
    await press("Bring it back");
    await answer("Bring it back");
    screen.getByText("It is in use again.");
    server.tasks = [it];
    await act(async () => page.rerender(<AdminConsole />));
    expect(groups()).toEqual([
      ["No longer in use", "Ladders Video, 2 minutes"],
    ]);
  });

  test("a refusal shows the server's words, and nothing moves", async () => {
    server.answer = async () => {
      throw new ConvexError("That task doesn't exist.");
    };
    show([task({ title: "Ladders" })]);
    await open("Ladders");
    await press("Stop using it");
    await answer("Stop using it");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That task doesn't exist.",
    );
    expect(groups()).toEqual([["Videos", "Ladders Video, 2 minutes"]]);
  });

  test("a question goes when its task does", async () => {
    const page = show([task({ title: "Ladders" })]);
    await open("Ladders");
    await press("Stop using it");
    question();
    server.tasks = [];
    await act(async () => page.rerender(<AdminConsole />));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
