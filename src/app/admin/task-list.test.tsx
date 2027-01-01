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
import { TaskList } from "./task-list";
import { startSession } from "./unsaved-changes";

type Task = FunctionReturnType<typeof api.onboarding.tasks>[number];
/** The server's own answer has no edition yet. */
type Fields = Partial<Omit<Task, "edition">> & { edition?: string };
type List = FunctionReturnType<typeof api.onboarding.usualLists>[number];

const server = vi.hoisted(() => ({
  me: {} as unknown,
  /** Undefined while loading. */
  tasks: undefined as unknown[] | undefined,
  lists: [] as unknown[],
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
    if (name === "onboarding:usualLists") return server.lists;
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

type Video = NonNullable<Task["video"]>;
const video = (state: Video["state"], lengthMs: number | null = null) => ({
  ...{ state, lengthMs },
});
const list = (
  role: List["role"],
  workType: List["workType"],
  ...on: Task[]
) => ({ role, workType, entries: on.map(({ taskId }) => ({ taskId })) });
let made = 0;
const task = (fields: Fields = {}): Task => ({
  taskId: `task-${++made}` as Task["taskId"],
  kind: "video",
  title: `Task ${made}`,
  active: true,
  audience: null,
  seconds: 97,
  ...(fields.kind === undefined && { video: video("ready") }),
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
  const me = { id: "me", name: "Pat Example", role: "admin", permissions };
  server.me = { ...me, runsSigning: false };
};
const runSigning = () =>
  Object.assign(server.me as object, { runsSigning: true });
const show = (tasks: Task[] | undefined, search = "?screen=task-list") => {
  server.tasks = tasks;
  window.history.replaceState(null, "", `/admin${search}`);
  return render(<AdminConsole />);
};
/** The server sends another list. */
const redraw = async (page: ReturnType<typeof show>, ...tasks: Task[]) => {
  server.tasks = tasks;
  await act(async () => page.rerender(<AdminConsole />));
};
const words = (at: Element | null | undefined) =>
  at?.textContent?.replace(/\s+/g, " ").trim();
const heading = () => words(screen.getByRole("heading", { level: 1 }));
/** Each group's heading with the rows under it, closed ones too. */
const groups = () =>
  [...document.querySelectorAll(".ob-task-groups h2")].map((h2) => [
    words(h2),
    ...[
      ...(h2
        .closest("section, .ob-unused")
        ?.querySelectorAll(".ob-tasks > li") ?? []),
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
  as("onboarding.manage");
  server.lists = [list("hr", "employee")];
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
  test("Onboarding links to it, and it links back", async () => {
    show([task()], "?screen=onboarding");
    await enter(screen.getByRole("link", { name: "Videos 1 video" }));
    expect(heading()).toBe("Videos");
    expect(server.asked).toContainEqual({ token: "the-token" });
    const main = within(screen.getByRole("main"));
    await enter(main.getByRole("link", { name: "Onboarding" }));
    await waitFor(() => expect(heading()).toBe("Onboarding"));
  });

  test("only the permission opens it, and People has no link to it", () => {
    as("users.read", "onboarding.manage");
    show([task()], "?screen=people");
    expect(heading()).toBe("People");
    expect(screen.queryByText("Tasks and documents")).toBeNull();
    cleanup();
    show([task()]);
    expect(heading()).toBe("Videos");
    cleanup();
    server.asked = [];
    as("users.read");
    show([task()]);
    expect(heading()).toBe("People");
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
      w9(),
      task({ title: "F", video: video("checking") }),
    ]);
    expect(groups()).toEqual([
      ["Ready to give", "C Video, 2 minutes · On none of your lists"],
      [
        "Not ready yet",
        "F Video, 2 minutes · On none of your lists We are checking the file. This can take a few minutes, sometimes longer.",
      ],
      [
        "Documents",
        "B Read and sign · Both",
        "E Open it, then sign that you received it · Both",
        "W-9 Fill in and sign · Contractors only",
      ],
      ["No longer in use", "A Read and sign · Both", "D Video, 2 minutes"],
    ]);
    // Nobody can be given a video yet.
    expect(screen.queryByText(/Give it/)).toBeNull();
    const unused = document.querySelector(".ob-unused");
    expect(unused).not.toHaveAttribute("open");
    expect(words(unused?.querySelector("summary"))).toBe("No longer in use2");
  });

  test.each<[string, Task]>([
    ["Video · On none of your lists", task({ seconds: null })],
    [
      "Video, less than a minute · On none of your lists",
      task({ seconds: 59 }),
    ],
    ["Video, 1 minute · On none of your lists", task({ seconds: 60 })],
    [
      "Video, 3 minutes · On none of your lists",
      task({ seconds: 60, video: video("ready", 150_000) }),
    ],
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
    expect(groups().flat()).toContain(`It ${line}`);
  });

  test.each<[string, string, Task["video"]]>([
    [
      "its file is being read",
      "Video, 2 minutes · On none of your lists We are checking the file. This can take a few minutes, sometimes longer.",
      video("checking"),
    ],
    [
      "nobody has read its file",
      "Video, 2 minutes · On none of your lists The file hasn't been checked yet.",
      video("notChecked"),
    ],
    [
      "the server says nothing about its file",
      "Video, 2 minutes · On none of your lists The file hasn't been checked yet.",
      undefined,
    ],
    [
      "a file couldn't be read and it has no length yet",
      "Video · On none of your lists We can't use all of its files. Upload other ones in Resources.",
      video("failed"),
    ],
    [
      "a file couldn't be read and it has a length",
      "Video, 1 minute · On none of your lists We can't use all of its files. Upload other ones in Resources.",
      video("failed", 60_000),
    ],
  ])("a video isn't ready yet when %s", (_, line, files) => {
    show([task({ title: "It", video: files })]);
    expect(groups()[0]).toEqual(["Not ready yet", `It ${line}`]);
    expect(screen.queryByText("Ready to give")).toBeNull();
  });

  test("the W-9 is a plain row: nothing to press and nothing to open", () => {
    show([paper({ title: "Rules" }), w9()]);
    expect(groups()).toEqual([
      [
        "Documents",
        "Rules Read and sign · Both",
        "W-9 Fill in and sign · Contractors only",
      ],
    ]);
    const [rules, row] = document.querySelectorAll(".ob-tasks > li");
    const opens = "details, summary, button, a, [tabindex], .tsws-icon";
    expect(rules?.querySelector(opens)).not.toBeNull();
    expect(row?.querySelector(opens)).toBeNull();
    expect(words(row)).toBe("W-9 Fill in and sign · Contractors only");
  });

  test("the header says what the page lists", () => {
    show([task()]);
    screen.getByText("The videos in Resources that you can give to people.");
  });

  test("a video names the lists it is on, and each one opens", async () => {
    const it = task({ title: "Ladders" });
    server.lists = [
      list("hr", "employee", task(), it),
      list("manager", "employee"),
      list("hr", "contractor", it),
    ];
    show([it, task({ title: "Other" })]);
    expect(groups()[0]).toEqual([
      "Ready to give",
      "Ladders Video, 2 minutes · On 2 lists",
      "Other Video, 2 minutes · On none of your lists",
    ]);
    await open("Ladders");
    const on = screen.getByRole("list", { name: "On these lists" });
    expect(within(on).getAllByRole("link").map(words)).toEqual([
      "HR, on payroll",
      "HR, contractor",
    ]);
    await enter(within(on).getByRole("link", { name: "HR, contractor" }));
    expect(window.location.search).toBe(
      "?screen=onboarding-lists&id=hr.contractor",
    );
    expect(heading()).toBe("HR, contractor");
  });

  test("a video on no list says so, with the way to the lists", async () => {
    const it = task({ title: "Ladders" });
    show([it]);
    await open("Ladders");
    screen.getByText(/^It isn't on any of your default lists\./);
    await enter(screen.getByRole("link", { name: "Default lists" }));
    expect(heading()).toBe("Default lists");
  });

  test("who may see no list isn't told that a video is on none", () => {
    server.lists = [];
    show([task({ title: "Ladders" })]);
    expect(groups()[0]).toEqual(["Ready to give", "Ladders Video, 2 minutes"]);
    expect(screen.queryByText(/default list/)).toBeNull();
  });

  test.each([true, false])(
    "only a video in use says where its name and file change, as a link: %s",
    (seesResources) => {
      Object.assign(server.me as object, { seesResources });
      show([
        task({ title: "In use" }),
        paper(),
        paper({ kind: "acknowledge" }),
        task({ active: false }),
        paper({ active: false, replacement: paper() }),
      ]);
      const line = screen.getByText(/^Change its name or its file in/);
      expect(words(line)).toBe("Change its name or its file in Resources.");
      expect(line.closest("li")).toHaveTextContent("In use");
      expect(line.querySelector("a") !== null).toBe(seesResources);
    },
  );

  test("a video deleted in Resources says so, and can't come back", () => {
    as("onboarding.manage", "resources.manage");
    const gone = { ...video("ready"), deleted: true as const };
    show([task({ active: false, video: gone }), task({ active: false })]);
    screen.getByText(
      "It was deleted in Resources, so it can't be brought back.",
    );
    expect(screen.getAllByText("Bring it back")).toHaveLength(1);
  });

  test("a replaced document says by what, and can't come back", () => {
    const next = paper({ title: "New rules" });
    show([paper({ title: "Old rules", active: false, replacement: next })]);
    screen.getByText("Old rules was replaced by New rules.");
    expect(screen.queryByText("Bring it back")).toBeNull();
  });

  test("with no videos it says when there will be some", () => {
    show([paper({ title: "Rules" })]);
    screen.getByText("No videos yet");
    screen.getByText("A video shows here once it is saved in Resources.");
    expect(groups()).toEqual([["Documents", "Rules Read and sign · Both"]]);
  });

  test("while it loads it doesn't say there are none", () => {
    show(undefined);
    expect(heading()).toBe("Videos");
    expect(screen.queryByText("No videos yet")).toBeNull();
  });

  test("when it can't be read, it can be tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.failure = new Error("down");
    show([task({ title: "Ladders" })]);
    expect(heading()).toBe("Videos");
    screen.getByText("The videos didn't load");
    server.failure = null;
    await press("Try again");
    screen.getByText("Ladders");
  });
});

describe("stop and bring back", () => {
  beforeEach(() => as("onboarding.manage", "resources.manage"));

  /** The server's list changes before its answer comes, but not at once. */
  const moves = (it: Task) => {
    server.answer = async () => {
      await new Promise((done) => setTimeout(done));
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
    await waitFor(() =>
      expect(groups()).toEqual([
        ["Documents"],
        ["No longer in use", "Ladders Video, 2 minutes"],
      ]),
    );
    expect(words(document.activeElement)).toBe("No longer in use1");
    moves({ ...it, active: false });
    await open("No longer in use");
    await press("Bring it back");
    await answer("Bring it back");
    await screen.findByText("It is in use again.");
    expect(screen.getByText("Ladders").closest("details")).not.toHaveAttribute(
      "open",
    );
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
    runSigning();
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
    await screen.findByText("It is in use again.");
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
    await screen.findByText("It is in use again.");
    await redraw(page, it);
    expect(groups()).toEqual([
      ["Documents"],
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
    expect(groups()[0]).toEqual([
      "Ready to give",
      "Ladders Video, 2 minutes · On none of your lists",
    ]);
  });

  test("a question goes when its task does", async () => {
    const it = task({ title: "Ladders" });
    const page = show([it], "?screen=onboarding");
    await enter(screen.getByRole("link", { name: "Videos 1 video" }));
    await open("Ladders");
    await press("Stop using it");
    question();
    await act(async () => {
      window.history.back();
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(heading()).toBe("Onboarding");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await enter(screen.getByRole("link", { name: "Videos 1 video" }));
    await open("Ladders");
    await press("Stop using it");
    question();
    // Somebody else stopped it.
    await redraw(page, { ...it, active: false });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await press("Bring it back");
    question();
    await redraw(page);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("who can bring a document to sign back", () => {
  const ONLY =
    "Only an account that runs signing can bring this document back.";
  const stopped = () => [
    paper({ title: "Rules", active: false }),
    task({ title: "Ladders", active: false }),
    paper({ title: "Handbook", kind: "acknowledge", active: false }),
  ];
  /** The stopped tasks that have the button. */
  const withButton = () =>
    screen
      .queryAllByRole("button", { name: "Bring it back" })
      .map((one) =>
        words(one.closest("li")?.querySelector(".admin-row__title")),
      );

  test("HR is told who can, and who runs signing has the button", async () => {
    as("onboarding.manage", "resources.manage");
    const page = show(stopped());
    await open("No longer in use");
    expect(withButton()).toEqual(["Ladders", "Handbook"]);
    expect(screen.getByText(ONLY).closest("li")).toHaveTextContent("Rules");
    runSigning();
    await redraw(page, ...stopped());
    expect(withButton()).toEqual(["Rules", "Ladders", "Handbook"]);
    expect(screen.queryByText(ONLY)).toBeNull();
    // HR still stops one.
    as("onboarding.manage");
    await redraw(page, paper({ title: "Rules" }));
    await open("Rules");
    screen.getByRole("button", { name: "Stop using it" });
    expect(screen.queryByText(ONLY)).toBeNull();
  });

  test("until it is known, there is neither the button nor the words", async () => {
    server.me = undefined;
    server.tasks = stopped();
    const back = {
      label: "Onboarding",
      to: { name: "onboarding" } as const,
      onOpen: () => {},
    };
    render(
      <TaskList
        token="the-token"
        back={back}
        onOpen={() => {}}
        seesResources
      />,
    );
    await open("No longer in use");
    expect(withButton()).toEqual(["Handbook"]);
    expect(screen.queryByText(/^Only /)).toBeNull();
  });
});

test("who doesn't manage Resources is told who can bring a video back, and still stops one", async () => {
  const ONLY = "Only somebody who manages Resources can bring this video back.";
  const back = () => screen.queryByRole("button", { name: "Bring it back" });
  const stopped = task({ title: "Ladders", active: false });
  const page = show([stopped]);
  await open("No longer in use");
  expect(screen.getByText(ONLY).closest("li")).toHaveTextContent("Ladders");
  expect(back()).toBeNull();
  // An owner does it also without the permission.
  Object.assign(server.me as object, { role: "owner" });
  await redraw(page, { ...stopped });
  expect(back()).not.toBeNull();
  expect(screen.queryByText(ONLY)).toBeNull();

  as("onboarding.manage");
  const gone = { ...video("ready"), deleted: true as const };
  await redraw(
    page,
    { ...stopped, active: true },
    task({ active: false, video: gone }),
  );
  await open("Ladders");
  screen.getByRole("button", { name: "Stop using it" });
  screen.getByText("It was deleted in Resources, so it can't be brought back.");
  expect(screen.queryByText(ONLY)).toBeNull();
});

describe("a video gets ready while its row is open", () => {
  const reading = () => task({ title: "Ladders", video: video("checking") });
  const ready = (it: Task): Task => ({ ...it, video: video("ready", 97_000) });
  const row = () => screen.getByText("Ladders").closest("li") as HTMLElement;
  const line = () => row().querySelector("summary") as HTMLElement;
  const buttonOf = (at: HTMLElement) =>
    within(at).getByRole("button", { name: "Stop using it" });
  const stop = () => buttonOf(row());

  test.each([
    ["the row's line", line],
    ["its button", stop],
    ["a link", () => screen.getByRole("link", { name: "Default lists" })],
  ])("it stays open, with the focus on %s", async (_, control) => {
    const it = reading();
    const page = show([it]);
    await open("Ladders");
    act(() => control().focus());
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    await redraw(page, ready(it));
    expect(groups()[0]?.[0]).toBe("Ready to give");
    expect(row().querySelector("details")).toHaveAttribute("open");
    expect(document.activeElement).toBe(control());
    expect(scrolled.mock.contexts).toEqual([control()]);
  });

  test("the question stays, and a no gives the focus to its button", async () => {
    const it = reading();
    const page = show([it]);
    await open("Ladders");
    await press("Stop using it");
    await redraw(page, ready(it));
    expect(words(question())).toContain('Stop using "Ladders"?');
    await answer("Keep it");
    expect(row().querySelector("details")).toHaveAttribute("open");
    expect(document.activeElement).toBe(stop());
    expect(server.sent).toEqual([]);
  });

  test("it is still busy, and a refusal is still told", async () => {
    const it = reading();
    const other = task({ title: "Other" });
    const page = show([it, other]);
    let refuse = (_: Error) => {};
    server.answer = () =>
      new Promise((_, no) => {
        refuse = no;
      });
    await open("Ladders");
    await enter(stop());
    await answer("Stop using it");
    await redraw(page, ready(it), other);
    expect(stop()).toHaveAttribute("aria-busy", "true");
    const others = screen.getByText("Other").closest("li") as HTMLElement;
    expect(buttonOf(others)).toHaveAttribute("aria-disabled", "true");
    expect(buttonOf(others)).not.toHaveAttribute("aria-busy", "true");
    await enter(stop());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await act(async () => refuse(new ConvexError("That task doesn't exist.")));
    const told = screen.getByRole("alert");
    expect(told).toHaveTextContent("That task doesn't exist.");
    expect(row()).toContainElement(told);
    expect(document.activeElement).toBe(stop());
    expect(server.sent).toHaveLength(1);
    // Somebody else stops it and brings it back: the refusal is old news.
    await redraw(page, { ...ready(it), active: false }, other);
    await redraw(page, ready(it), other);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
