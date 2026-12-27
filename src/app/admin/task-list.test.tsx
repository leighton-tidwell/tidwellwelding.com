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
import { requireTitle } from "../../../convex/lib/onboardingCatalog";
import AdminConsole from "./admin-console";
import { MAX_TITLE } from "./task-list";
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
    ]);
    expect(groups()).toEqual([
      ["Videos", "C Video, 2 minutes"],
      ["Documents", "B Read and sign · Both", "E Read and sign · Both"],
      ["No longer in use", "A Read and sign · Both", "D Video, 2 minutes"],
    ]);
    expect(document.querySelector(".ob-unused")).not.toHaveAttribute("open");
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
  ])("a row reads: %s", (line, it) => {
    show([{ ...it, title: "It" }]);
    expect(groups()[0]?.[1]).toBe(`It ${line}`);
  });

  test("only a video without a length says it can't be finished", () => {
    show([task({ seconds: null }), task(), paper()]);
    expect(screen.getAllByText(/could not read how long/)).toHaveLength(1);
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
    screen.getByText("Videos show here once someone is given one.");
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
    ["a video", task({ active: false }), "from their page."],
    [
      "a document",
      paper({ active: false }),
      "from their page. Its last edition can be given to people again from now on.",
    ],
    [
      "a document with a known edition",
      paper({ active: false, edition: "1.0" }),
      "from their page. Its last edition, 1.0, can be given to people again from now on.",
    ],
  ])("bring back asks first and sends it: %s", async (_, it, end) => {
    moves(it);
    show([it]);
    await open("No longer in use");
    await press("Bring it back");
    expect(words(question())).toContain(`Use "${it.title}" again?`);
    expect(more()).toBe(
      `Usual lists may still hold it. New invites on them give it again. People who are here or already invited get nothing by this. Give it to them ${end}`,
    );
    await answer("Bring it back");
    expect(server.sent).toEqual([
      ["onboarding:unretireTask", { token: "the-token", taskId: it.taskId }],
    ]);
    expect(document.activeElement?.tagName).toBe("SUMMARY");
    expect(words(document.activeElement)).toContain(it.title);
    expect(words(document.activeElement)).toContain("It is in use again.");
  });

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

describe("rename", () => {
  const box = () => screen.getByRole<HTMLInputElement>("textbox");
  const retype = async (title: string) => {
    await userEvent.clear(box());
    await userEvent.type(box(), title);
  };

  test("only a video in use can be renamed", async () => {
    show([task({ active: false }), paper(), paper({ kind: "acknowledge" })]);
    expect(screen.queryByText("Rename")).toBeNull();
    cleanup();
    show([task({ title: "Ladders" })]);
    await open("Ladders");
    await press("Rename");
    expect(box()).toHaveFocus();
    expect(box()).toHaveValue("Ladders");
    screen.getByLabelText(/^Title/);
  });

  test("it sends what was typed, then closes with the new title", async () => {
    const it = task({ title: "Ladders" });
    server.answer = async () => {
      server.tasks = [{ ...it, title: "Ladder safety" }];
    };
    const page = show([it]);
    await open("Ladders");
    await press("Rename");
    await retype("Ladder safety");
    await press("Save");
    await act(async () => page.rerender(<AdminConsole />));
    expect(server.sent).toEqual([
      [
        "onboarding:renameTask",
        { token: "the-token", taskId: it.taskId, title: "Ladder safety" },
      ],
    ]);
    expect(groups()).toEqual([["Videos", "Ladder safety Video, 2 minutes"]]);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Rename" })).toHaveFocus();
  });

  test("a refusal shows the server's words and keeps what was typed", async () => {
    server.answer = async () => {
      throw new ConvexError("Enter a title.");
    };
    show([task({ title: "Ladders" })]);
    await open("Ladders");
    await press("Rename");
    await retype("???");
    await press("Save");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter a title.",
    );
    expect(box()).toHaveValue("???");
    expect(box()).toHaveFocus();
    expect(box()).toHaveAccessibleDescription("Enter a title.");
    expect(groups()).toEqual([["Videos", "Ladders Video, 2 minutes"]]);
  });

  test("Cancel sends nothing, and asks first once something was typed", async () => {
    show([task({ title: "Ladders" })]);
    await open("Ladders");
    await press("Rename");
    await press("Cancel");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Rename" })).toHaveFocus();
    await press("Rename");
    await retype("Other");
    await press("Cancel");
    question();
    expect(box()).toHaveValue("Other");
    expect(server.sent).toEqual([]);
  });

  test("while it saves, it can't be sent twice or cancelled", async () => {
    let finish = () => {};
    server.answer = () =>
      new Promise((done) => {
        finish = done;
      });
    show([task({ title: "Ladders" })]);
    await open("Ladders");
    await press("Rename");
    await retype("Other");
    await press("Save");
    await press("Saving…");
    await press("Cancel");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(box()).toHaveValue("Other");
    expect(server.sent).toHaveLength(1);
    await act(async () => finish());
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  });

  const held = () => {
    const save = { finish: () => {}, refuse: (_: Error) => {} };
    server.answer = () =>
      new Promise((done, fail) => {
        save.finish = done;
        save.refuse = fail;
      });
    return save;
  };

  test("what is typed while it saves stays, and it says so", async () => {
    const save = held();
    show([task({ title: "Ladders" })]);
    await open("Ladders");
    await press("Rename");
    await retype("Ladder safety");
    await userEvent.keyboard("{Enter}");
    await userEvent.type(box(), " 2026");
    await act(async () => save.finish());
    expect(server.sent).toHaveLength(1);
    expect(box()).toHaveValue("Ladder safety 2026");
    screen.getByText(/^Saved, but not what you typed after that/);
  });

  describe("while they type in another row", () => {
    const boxes = () => screen.getAllByRole<HTMLInputElement>("textbox");
    const renameIn = async ({ taskId, title }: Task) => {
      await open(title);
      const row = document.getElementById(taskId) as HTMLElement;
      await enter(within(row).getByRole("button", { name: "Rename" }));
    };
    const typeInBoth = async () => {
      const save = held();
      const [first, second] = [
        task({ title: "Ladders" }),
        task({ title: "Welding" }),
      ];
      show([first, second]);
      await renameIn(first);
      await retype("Ladder safety");
      await userEvent.keyboard("{Enter}");
      await renameIn(second);
      await userEvent.keyboard(" ba");
      return save;
    };

    test("a save leaves the focus there", async () => {
      const save = await typeInBoth();
      await act(async () => save.finish());
      await userEvent.keyboard("sics");
      expect(boxes().map(({ value }) => value)).toEqual(["Welding basics"]);
    });

    test("a refusal leaves the focus there", async () => {
      const save = await typeInBoth();
      await act(async () => save.refuse(new ConvexError("Enter a title.")));
      await userEvent.keyboard("sics");
      expect(boxes().map(({ value }) => value)).toEqual([
        "Ladder safety",
        "Welding basics",
      ]);
      screen.getByText("Enter a title.");
    });
  });

  test("Save with nothing typed doesn't undo somebody else's rename", async () => {
    const it = task({ title: "Ladders" });
    const page = show([it]);
    await open("Ladders");
    await press("Rename");
    server.tasks = [{ ...it, title: "Ladder safety" }];
    await act(async () => page.rerender(<AdminConsole />));
    expect(box()).toHaveValue("Ladder safety");
    await press("Save");
    expect(server.sent).toEqual([]);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Rename" })).toHaveFocus();
  });

  test("a space at the end is nothing to lose", async () => {
    show([task({ title: "Ladders" })]);
    await open("Ladders");
    await press("Rename");
    await userEvent.type(box(), " ");
    await press("Cancel");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("a refusal opens the row again if it was closed meanwhile", async () => {
    const save = held();
    show([task({ title: "Ladders" })]);
    await open("Ladders");
    await press("Rename");
    await retype("???");
    await userEvent.keyboard("{Enter}");
    await open("Ladders");
    expect(box()).not.toBeVisible();
    await act(async () => save.refuse(new ConvexError("Enter a title.")));
    expect(screen.getByText("Enter a title.")).toBeVisible();
    expect(box()).toHaveValue("???");
  });

  test("too long a title is said while they type, at the server's limit", async () => {
    const longest = "a".repeat(MAX_TITLE);
    expect(requireTitle(longest)).toBe(longest);
    expect(() => requireTitle(`${longest}a`)).toThrow(`${MAX_TITLE}`);

    show([task({ title: "Ladders" })]);
    await open("Ladders");
    await press("Rename");
    await userEvent.clear(box());
    await userEvent.paste(longest);
    expect(screen.queryByText(/too many/)).toBeNull();
    await userEvent.type(box(), "b");
    screen.getByText("1 character too many. The most is 120.");
    await userEvent.type(box(), "b");
    screen.getByText("2 characters too many. The most is 120.");
    expect(box()).toHaveValue(`${longest}bb`);
    expect(server.sent).toEqual([]);
  });
});
