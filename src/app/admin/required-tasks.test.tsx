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
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import { ROLE_PERMISSIONS, type Role } from "../../../convex/lib/permissions";
import AdminConsole from "./admin-console";
import { SECTION_OF } from "./links";
import { startSession } from "./unsaved-changes";

type Own = FunctionReturnType<typeof api.onboarding.mine>["tasks"][number];
type Task = { [Field in keyof Own]: Own[Field] };

const server = vi.hoisted(() => ({
  me: {} as unknown,
  /** Undefined while loading. */
  tasks: undefined as unknown[] | undefined,
  failure: null as Error | null,
  /** Whose hours Time lists. */
  team: [] as unknown[],
  asked: [] as unknown[],
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">, args: unknown) => {
    const name = getFunctionName(fn);
    if (name === "people:me") return server.me;
    if (name === "timeClock:team") return server.team;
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
  required: true,
  state: "open",
  givenAt: day(1),
  closedAt: null,
  closedBy: null,
  misfit: null,
  act: null,
  seconds: null,
  secondsLeft: null,
  askedAgain: null,
  sent: [],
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
/** What each row says, without the words on the red button. */
const rows = () =>
  within(list())
    .getAllByRole("listitem")
    .map((row) =>
      [...row.querySelectorAll(".admin-row__main")]
        .map((part) => part.textContent)
        .join(" ")
        .replace(/\s+/g, " "),
    );
const buttons = () => document.querySelectorAll("main .tsws-btn--primary");
const title = () => screen.getByRole("heading", { level: 1 });
/** Stops the clock at a time in the shop, which is six hours behind UTC in
 * winter. Minutes pass with `vi.advanceTimersByTime`. */
const shopTime = (time: string) => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(`${time}-06:00`));
};

beforeEach(() => {
  as("employee");
  server.failure = null;
  server.asked = [];
  server.team = [];
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
});

afterEach(() => {
  cleanup();
  startSession();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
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
    [
      "Fill in and sign. About 10 minutes, in one go To do",
      { kind: "taxform" },
    ],
    ["Read and sign To do", { kind: "sign", act: "agreed" }],
    ["Open it, then sign that you received it To do", { kind: "acknowledge" }],
    [
      "Open it, then sign that you received it To do",
      { kind: "sign", act: "received" },
    ],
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
    [
      "Read and sign Agreed and signed",
      { state: "done", kind: "sign", act: "agreed" },
    ],
    [
      "Open it, then sign that you received it Received",
      { state: "done", kind: "sign", act: "received" },
    ],
    [
      "Fill in and sign. About 10 minutes, in one go Signed",
      { state: "done", kind: "taxform" },
    ],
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

  const OWNER_CAN = " The owner can close this task.";
  test.each<[NonNullable<Task["misfit"]>, string, string, string]>([
    [
      "wrongWorkType",
      "This document isn't meant for your work type.",
      OWNER_CAN,
      "Not meant for your work type",
    ],
    [
      "workTypeNotSet",
      "Your work type isn't set yet. A developer can set it.",
      "",
      "Your work type isn't set yet",
    ],
    ["notMarked", "This document can't be opened yet.", OWNER_CAN, "To do"],
  ])("%s says why, and who can help", (misfit, why, ask, state) => {
    for (const role of ["employee", "hr", "owner", "developer"] as const) {
      as(role);
      show([task({ title: "It", kind: "sign", misfit })]);
      const help = role === "employee" || role === "hr" ? ask : "";
      expect(rows(), role).toEqual([`It ${why}${help} ${state}`]);
      cleanup();
    }
  });

  test("a paper to sign names only the owner, the others name HR too", () => {
    const misfit = "wrongWorkType";
    for (const kind of ["sign", "acknowledge", "video", "taxform"] as const) {
      show([task({ title: "It", kind, misfit })]);
      const who = kind === "sign" ? "The owner" : "HR or the owner";
      expect(rows(), kind).toEqual([
        `It This document isn't meant for your work type. ${who} can close this task. Not meant for your work type`,
      ]);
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
    const forEverybody = Object.entries(SECTION_OF)
      .filter(([, section]) => section === null)
      .map(([name]) => name);
    expect(forEverybody).toEqual(["tasks", "task"]);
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
    cleanup();

    // One is open all along, and another one ended before the new one came.
    show([
      task({ title: "Open" }),
      task({ title: "Ended", state: "done", closedAt: day(2) }),
      task({ title: "New", givenAt: day(3) }),
    ]);
    expect(rows()).toEqual([
      "Open Video To do",
      "Ended Video Done",
      "New Video To do",
    ]);
  });

  describe("an optional video that became required, above older tasks", () => {
    const video = () => task({ title: "Video", givenAt: day(6) });
    const done = (given: number, end: number) =>
      task({
        title: `Done ${end}`,
        ...{ state: "done", givenAt: day(given), closedAt: day(end) },
      });

    test("leaves out one that was finished before", () => {
      show([video(), done(1, 2)]);
      expect(rows()).toEqual(["Video Video To do"]);
      expect(screen.getByText("0 of 1 done")).toBeVisible();
    });

    test("counts one that was still open, and keeps its place above it", () => {
      show([video(), done(1, 2), task({ title: "Old", givenAt: day(3) })]);
      expect(rows()).toEqual(["Video Video To do", "Old Video To do"]);
      expect(screen.getByText("0 of 2 done")).toBeVisible();
    });

    test("leaves out every round before it, and counts what came after", () => {
      const before = [video(), done(1, 2), done(3, 4), done(3, 5)];
      show(before);
      expect(screen.getByText("0 of 1 done")).toBeVisible();
      cleanup();
      show([...before, done(7, 8), task({ title: "New", givenAt: day(9) })]);
      expect(rows()).toEqual([
        "Video Video To do",
        "Done 8 Video Done",
        "New Video To do",
      ]);
      expect(screen.getByText("1 of 3 done")).toBeVisible();
    });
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
    expect(within(list()).getAllByRole("link")).toHaveLength(3);
    expect(screen.getByText("Need help? Ask the office.")).toBeVisible();
  });

  test.each<[string, Partial<Task>]>([
    ["Start video", { seconds: 97 }],
    ["Carry on", { seconds: 97, secondsLeft: 60 }],
    ["Read and sign", { kind: "sign" }],
    ["Read and sign", { kind: "sign", act: "agreed" }],
    ["Open and sign", { kind: "acknowledge" }],
    ["Open and sign", { kind: "sign", act: "received" }],
    ["Start", { kind: "taxform" }],
  ])("the next one has the only red button: %s", (words, fields) => {
    const misfit = task({ title: "Misfit", kind: "sign", misfit: "notMarked" });
    const done = task({ title: "Done", state: "done", closedAt: day(2) });
    const next = task({ title: "How do I clock in?", ...fields });
    const later = task({ title: "Later", ...fields });
    show([done, misfit, next, later]);

    const links = within(list()).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(
      [done, misfit, next, later].map(
        ({ assignmentId }) => `/admin?screen=task&id=${assignmentId}`,
      ),
    );
    expect(links[0]).toHaveAccessibleName("Done Video Done");
    expect(links[1]).toHaveAccessibleName(/^Misfit This document can't be/);
    expect(links[2]).toHaveAccessibleName(`${words}: How do I clock in?`);
    expect(links[2]).toHaveTextContent(words);
    expect(links[3]).toHaveAccessibleName(/^Later .* (To do|Started)$/);
    expect([...buttons()]).toEqual([links[2]]);
  });

  test("each open one says until when, the soonest first", () => {
    shopTime("2026-12-31T12:00");
    show([
      task({ title: "No date" }),
      task({ title: "Later", dueOn: "2027-01-08" }),
      task({ title: "Now", dueOn: "2026-12-31" }),
      task({
        title: "Ended",
        state: "done",
        closedAt: day(3),
        dueOn: "2026-12-30",
      }),
      task({
        title: "Misfit",
        misfit: "workTypeNotSet",
        dueOn: "2026-12-29",
      }),
    ]);
    expect(rows()).toEqual([
      "Misfit Your work type isn't set yet. A developer can set it. Was due Dec 29, 2026 Your work type isn't set yet",
      "Ended Video Done",
      "Now Video Today To do",
      "Later Video Until Jan 8, 2027 To do",
      "No date Video To do",
    ]);
    expect([...buttons()]).toEqual([
      screen.getByRole("link", { name: "Start video: Now" }),
    ]);
  });

  test("an open optional video has a list of its own, and nothing counts it", () => {
    const optional = task({ title: "Extra", required: false, secondsLeft: 60 });
    const seen = task({ required: false, state: "done", closedAt: day(2) });
    const extras = () =>
      within(
        screen.getByRole("list", { name: "Optional videos" }),
      ).getAllByRole("link");
    show([
      optional,
      seen,
      task({ title: "Done", state: "done", closedAt: day(2) }),
      // Its round starts here: an optional one that is open doesn't hold the
      // old round together.
      task({ title: "New", givenAt: day(5) }),
    ]);
    expect(rows()).toEqual(["New Video To do"]);
    expect(screen.getByText("0 of 1 done")).toBeVisible();
    expect(extras()).toHaveLength(1);
    expect(extras()[0]).toHaveAccessibleName(
      "Extra Video. 1 minute left Started",
    );
    expect(extras()[0]).toHaveAttribute(
      "href",
      `/admin?screen=task&id=${optional.assignmentId}`,
    );
    expect([...buttons()]).toEqual([
      screen.getByRole("link", { name: "Start video: New" }),
    ]);
    cleanup();

    show([optional, seen]);
    expect(
      screen.getByText("You have no required tasks right now."),
    ).toBeVisible();
    expect(screen.queryByText(/finish these soon|done$/)).toBeNull();
    expect(extras()).toHaveLength(1);
    expect(buttons()).toHaveLength(0);
    cleanup();

    show([task(), seen]);
    expect(screen.queryByText("Optional videos")).toBeNull();
  });

  test("no red button when none of the open ones fits", () => {
    show([
      task({ kind: "sign", misfit: "wrongWorkType" }),
      task({ kind: "sign", misfit: "workTypeNotSet" }),
      closed(),
    ]);
    expect(within(list()).getAllByRole("link")).toHaveLength(3);
    expect(buttons()).toHaveLength(0);
  });

  test("one closed while it is open changes in place and is said once, the last one too", () => {
    const [a, b] = [task({ title: "A" }), task({ title: "B" })];
    const c = task({ title: "C" });
    const { rerender } = show([a, b, c]);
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

    // Finished by the person, on another screen.
    const finished = { ...c, state: "done", closedAt: day(2) } as const;
    now([a, b, finished]);
    expect(rows()).toEqual(["A Video To do", "B Video To do", "C Video Done"]);
    expect(said()).toEqual([]);
    now([{ ...a, ...end }, b, finished]);
    expect(rows()).toEqual([
      "A Video Closed by Hana, Dec 3, 2026",
      "B Video To do",
      "C Video Done",
    ]);
    expect(said()).toEqual(["A is closed: Closed by Hana, Dec 3, 2026."]);
    now([{ ...a, ...end }, { ...b, ...end }, finished]);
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

describe("the card on the first screen", () => {
  const card = () => screen.queryByRole("link", { name: /^You have/ });

  test.each([
    [1, "You have 1 required task"],
    [3, "You have 3 required tasks"],
  ])("with %i open it counts them and opens the list", async (n, name) => {
    show([closed(), ...Array.from({ length: n }, () => task())], "");
    // No section is open to them, and that is still said.
    expect(screen.getByText(/^No sections are open/)).toBeVisible();
    expect(card()).toHaveAccessibleName(name);
    expect(card()).toHaveAttribute("href", "/admin?screen=tasks");
    await userEvent.click(card() as HTMLElement);
    expect(title()).toHaveTextContent("Your required tasks");
    expect(title()).toHaveFocus();
    expect(window.location.search).toBe("?screen=tasks");
    expect(card()).toBeNull();
  });

  test.each<[Role, string, string[], string]>([
    // Settings isn't open to them, so their first screen shows instead.
    ["employee", "Time", ["?screen=settings"], "?screen=profile"],
    ["manager", "Jobs", ["?screen=jobs"], "?screen=customers"],
    ["hr", "Time", ["?screen=time"], "?screen=customers"],
    ["owner", "Overview", ["?screen=overview"], "?screen=settings"],
    ["developer", "Jobs", ["?screen=jobs"], "?screen=people"],
  ])(
    "is over the first screen of %s, and no other",
    (role, first, ways, other) => {
      as(role, [...ROLE_PERMISSIONS[role]]);
      for (const search of ["", ...ways]) {
        show([task()], search);
        expect(title()).toHaveTextContent(first);
        expect(card()).toBeVisible();
        cleanup();
      }
      show([task()], other);
      expect(title()).toBeVisible();
      expect(card()).toBeNull();
      cleanup();

      // With only People open to them, that is the first screen, and a person
      // there gets a page of their own.
      as(role, ["users.read"]);
      show([task()], "?screen=people");
      expect(card()).toBeVisible();
      cleanup();
      show([task()], "?screen=people&id=somebody");
      expect(window.location.search).toBe("?screen=people&id=somebody");
      expect(card()).toBeNull();
    },
  );

  test("stays while hr opens and closes a person in Time", async () => {
    as("hr", [...ROLE_PERMISSIONS.hr]);
    server.team = [
      {
        userId: "eli",
        name: "Eli Example",
        now: "out",
        longOpenShift: false,
        approval: null,
        days: [],
        totals: { workedMinutes: 0, breakMinutes: 0, overtimeMinutes: 0 },
      },
    ];
    const eli = () => screen.getByRole("button", { name: /Eli Example/ });
    show([task()], "");
    const before = card();
    expect(before).toBeVisible();
    for (const open of ["true", "false"]) {
      await userEvent.click(eli());
      expect(eli()).toHaveAttribute("aria-expanded", open);
      expect(card()).toBe(before);
    }
    cleanup();

    show([task()], "?screen=time&id=eli");
    expect(eli()).toHaveAttribute("aria-expanded", "true");
    expect(card()).toBeVisible();
  });

  /** What the card lists under its title. */
  const named = () =>
    [...document.querySelectorAll(".ob-card li")].map((it) =>
      it.textContent?.trim(),
    );

  test("names three, the late ones first, and counts the rest", () => {
    shopTime("2026-12-31T12:00");
    const tasks = [
      task({ title: "No date" }),
      task({ title: "Later", dueOn: "2027-01-09" }),
      task({ title: "Soon", dueOn: "2027-01-08" }),
      task({ title: "Now", dueOn: "2026-12-31" }),
      task({ title: "Missed", dueOn: "2026-12-30" }),
    ];
    show(tasks, "");
    expect(named()).toEqual([
      "Missed Was due Dec 30, 2026",
      "Now Today",
      "Soon Until Jan 8, 2027",
      "and 2 more",
    ]);
    expect(screen.getByText("Late")).toBeVisible();
    cleanup();

    show(tasks.slice(0, 3), "");
    expect(named()).toEqual([
      "Soon Until Jan 8, 2027",
      "Later Until Jan 9, 2027",
      "No date",
    ]);
    expect(screen.queryByText("Late")).toBeNull();
  });

  test("one due today is late from midnight in the shop", () => {
    shopTime("2026-12-30T23:59:30");
    show([task({ title: "It", dueOn: "2026-12-30" })], "");
    expect(named()).toEqual(["It Today"]);
    expect(screen.queryByText("Late")).toBeNull();
    expect(screen.getByText("Today")).toHaveClass("ob-due--today");
    act(() => void vi.advanceTimersByTime(60_000));
    expect(named()).toEqual(["It Was due Dec 30, 2026"]);
    expect(screen.getByText(/^Was due/)).toHaveClass("ob-due--late");
    expect(screen.getByText("Late")).toBeVisible();
    cleanup();

    shopTime("2026-12-30T23:59:30");
    show([task({ title: "It", dueOn: "2026-12-30" })]);
    expect(rows()).toEqual(["It Video Today To do"]);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(rows()).toEqual(["It Video Was due Dec 30, 2026 To do"]);
  });

  test("is late for one that can't be done now too", () => {
    shopTime("2026-12-31T12:00");
    show([task({ misfit: "workTypeNotSet", dueOn: "2026-12-30" })], "");
    expect(screen.getByText("Late")).toBeVisible();
  });

  const finished = () => screen.queryByText(/^You finished/);

  test("says they finished until the end of that day, and isn't a link", () => {
    shopTime("2026-12-30T23:59:30");
    const end = Date.now() - 60_000;
    const before = task({ state: "done", givenAt: 1, closedAt: 2 });
    const waived = closed({ closedAt: day(3) });
    const last = task({ state: "done", closedAt: end });
    show([before, last, waived], "");
    expect(finished()).toHaveTextContent("You finished your required tasks");
    // One of the two was closed for them.
    expect(screen.getByText("Nothing is left to do.")).toBeVisible();
    expect(finished()?.closest("a")).toBeNull();
    act(() => void vi.advanceTimersByTime(60_000));
    expect(finished()).toBeNull();
    cleanup();

    shopTime("2026-12-30T12:00");
    show([task({ state: "done", closedAt: day(30) })], "");
    expect(finished()).toHaveTextContent(/^You finished your required task$/);
    expect(screen.getByText("It's done.")).toBeVisible();
  });

  test("says all are done only when they did every one themselves", () => {
    shopTime("2026-12-30T12:00");
    const last = task({ state: "done", closedAt: day(30) });
    show([task({ state: "done", closedAt: day(29) }), last], "");
    expect(screen.getByText("All 2 are done.")).toBeVisible();
    cleanup();
    for (const state of ["waived", "paper", "declined"] as const) {
      show([closed({ state, closedAt: day(29) }), last], "");
      expect(finished()).toHaveTextContent("You finished your required tasks");
      expect(screen.getByText("Nothing is left to do.")).toBeVisible();
      expect(screen.queryByText(/are done/)).toBeNull();
      cleanup();
    }
  });

  test("leaves optional videos out, open and finished", () => {
    shopTime("2026-12-30T13:00");
    const open = task({ title: "Extra", required: false });
    const seen = task({ required: false, state: "done", closedAt: day(30) });
    show([open, task({ title: "Must" }), seen], "");
    expect(card()).toHaveAccessibleName("You have 1 required task");
    expect(screen.getByText("Must")).toBeVisible();
    expect(screen.queryByText("Extra")).toBeNull();
    cleanup();

    // The last required one was done today, with an optional one still open.
    show([open, seen, task({ state: "done", closedAt: day(30) })], "");
    expect(finished()).toHaveTextContent(/^You finished your required task$/);
    expect(screen.getByText("It's done.")).toBeVisible();
    cleanup();

    // HR closed the only required one, and they watched an optional one today.
    for (const tasks of [[closed({ closedAt: day(29) }), seen], [open]]) {
      show(tasks, "");
      expect(card()).toBeNull();
      expect(finished()).toBeNull();
      cleanup();
    }
  });

  test("says they finished only when they did the last one themselves", () => {
    shopTime("2026-12-30T13:00");
    const done = task({ state: "done", closedAt: day(30) - 1 });
    show([done, closed()], "");
    expect(finished()).toBeVisible();
    cleanup();
    for (const state of ["waived", "paper", "declined"] as const) {
      show([done, closed({ state, closedAt: day(30) })], "");
      expect(screen.getByText(/^No sections are open/)).toBeVisible();
      expect(finished()).toBeNull();
      cleanup();
    }
  });

  test("is gone with none open, while loading and when it fails", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [tasks, failure] of [
      [[closed()], null],
      [undefined, null],
      [[task()], new Error("no connection")],
    ] as const) {
      server.failure = null;
      show([task()], "");
      expect(card()).toBeVisible();
      cleanup();
      server.failure = failure;
      show(tasks && [...tasks], "");
      expect(card()).toBeNull();
      expect(screen.getByText(/^No sections are open/)).toBeVisible();
      expect(screen.queryByText(/didn't load/)).toBeNull();
      cleanup();
    }
  });
});

describe("the way to the optional videos", () => {
  const extra = (fields: Partial<Task> = {}) =>
    task({ required: false, ...fields });
  const way = () => screen.queryByRole("link", { name: "Optional videos" });
  const heading = () =>
    screen.getByRole("heading", { name: "Optional videos" });
  const again = (page: ReturnType<typeof show>, tasks: Task[]) => {
    server.tasks = tasks;
    server.me = { ...(server.me as object) };
    page.rerender(<AdminConsole />);
  };
  const scrolled = vi.fn();
  beforeEach(() => {
    scrolled.mockClear();
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(scrolled);
  });

  test("is on Profile with an optional one open, whatever else there is", () => {
    for (const [tasks, words] of [
      [[extra()], "1 video. You don't have to watch it."],
      [[task(), extra()], "1 video. You don't have to watch it."],
      [
        [extra({ secondsLeft: 60 }), extra(), extra({ state: "done" })],
        "2 videos. You don't have to watch them.",
      ],
    ] as const) {
      show([...tasks], "?screen=profile");
      expect(title()).toHaveTextContent("Profile");
      expect(way()).toHaveAttribute(
        "href",
        "/admin?screen=tasks&id=optional-videos",
      );
      expect(screen.getByText(words)).toBeVisible();
      cleanup();
    }
    expect(server.asked).toContainEqual({ token: "the-token" });
  });

  test("is gone once none is open, and when it fails the page stays", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = show([extra()], "?screen=profile");
    expect(way()).toBeVisible();
    for (const tasks of [
      [],
      [task()],
      [extra({ state: "done", closedAt: day(2) }), closed({ required: false })],
    ]) {
      again(page, tasks);
      expect(way()).toBeNull();
    }
    again(page, [extra()]);
    expect(way()).toBeVisible();
    server.failure = new Error("no connection");
    again(page, [extra()]);
    expect(way()).toBeNull();
    expect(screen.queryByText(/didn't load/)).toBeNull();
    expect(title()).toHaveTextContent("Profile");
  });

  test("by keyboard leads to their heading, and Tab to the first one", async () => {
    show(
      [task({ title: "Must" }), extra({ title: "Extra" })],
      "?screen=profile",
    );
    act(() => way()?.focus());
    await userEvent.keyboard("{Enter}");
    expect(title()).toHaveTextContent("Your required tasks");
    expect(heading()).toHaveFocus();
    expect(scrolled.mock.contexts).toEqual([heading()]);
    await userEvent.tab();
    expect(screen.getByRole("link", { name: /^Extra/ })).toHaveFocus();
  });

  test("waits for the list, and moves nobody after that", async () => {
    const at = "?screen=tasks&id=optional-videos";
    const page = show(undefined, at);
    again(page, [task(), extra()]);
    expect(heading()).toHaveFocus();
    // The list goes away with its last one.
    again(page, [task()]);
    await waitFor(() => expect(title()).toHaveFocus());
    cleanup();

    // The only one ended meanwhile, and a new one is given while they look.
    const other = show([task()], at);
    expect(document.body).toHaveFocus();
    again(other, [task(), extra()]);
    expect(heading()).not.toHaveFocus();
    cleanup();

    // The plain address starts at the required ones.
    show([task(), extra()], "?screen=tasks");
    expect(heading()).not.toHaveFocus();
    cleanup();

    // They went on to the menu while it loaded.
    const slow = show(undefined, at);
    await userEvent.tab();
    const on = document.activeElement;
    expect(on).not.toBe(document.body);
    again(slow, [extra()]);
    expect(on).toHaveFocus();
  });
});
