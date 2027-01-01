import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import {
  alerts,
  as,
  box,
  button,
  enter,
  heading,
  link,
  main,
  nowIs,
  press,
  server,
  show,
  words,
} from "./paper-test-setup";

type List = FunctionReturnType<typeof api.onboarding.usualLists>[number];
type Task = FunctionReturnType<typeof api.onboarding.tasks>[number];

const task = (title: string, fields: Partial<Task> = {}) =>
  ({
    ...{ taskId: title, title, kind: "video", active: true, audience: null },
    ...{ seconds: 125, edition: null, replacement: null, notice: null },
    ...fields,
  }) as Task;
const PAY = task("Pay agreement", { kind: "sign", audience: "employee" });
const W9 = task("W-9", { kind: "taxform", audience: "contractor" });
const TASKS = [
  PAY,
  task("Welcome"),
  task("Shop tour"),
  task("Old tour", { active: false }),
  task("New tour"),
  W9,
];
const list = (
  role: List["role"],
  workType: List["workType"],
  ...titles: string[]
) =>
  ({
    ...{ role, workType },
    entries: titles.map((title) => TASKS.find((one) => one.title === title)),
  }) as List;
const LISTS = [
  list("hr", "employee", "Welcome", "Pay agreement", "Shop tour"),
  list("employee", "employee"),
  list("hr", "contractor", "Welcome"),
];

const wide = Object.assign(new EventTarget(), { matches: true });
const ALL = "?screen=onboarding-lists";
const tasks = () =>
  [...document.querySelectorAll("main ol > li .admin-row__title")].map(words);
const row = (title: string) =>
  screen.getByText(title, { selector: "ol .admin-row__title" }).closest("li");
const said = () => screen.getAllByRole("status").map(words).join("");
const sent = () => server.runs.map(([, args]) => args);
const change = (
  role: string,
  workType: string,
  were: string[],
  entries: string[],
) => ({
  ...{ role, workType, were },
  entries: entries.map((taskId) => ({ taskId })),
});
const choice = (name: RegExp) =>
  within(box()).getByRole<HTMLInputElement>("checkbox", { name });
const pick = (name: RegExp) =>
  userEvent.click(within(box()).getByRole("radio", { name }));

/** Saves for real: the page gets the new lists. */
const saves = (view: ReturnType<typeof show>) => {
  server.run = async () => {
    const { lists } = sent().at(-1) as {
      lists: ReturnType<typeof change>[];
    };
    const now = (server.reads["onboarding:usualLists"] as List[]).map((old) => {
      const mine = lists.find(
        ({ role, workType }) => role === old.role && workType === old.workType,
      );
      return mine
        ? list(
            old.role,
            old.workType,
            ...mine.entries.map(({ taskId }) => taskId),
          )
        : old;
    });
    nowIs(view, { "onboarding:usualLists": now });
    return null;
  };
};
const refuses = (data: string | Record<string, string>) => {
  server.run = async () => {
    throw new ConvexError(data);
  };
};

beforeEach(() => {
  wide.matches = true;
  vi.stubGlobal("matchMedia", () => wide);
  as("onboarding.manage", "users.read");
  server.reads["onboarding:usualLists"] = LISTS;
  server.reads["onboarding:tasks"] = TASKS;
  server.reads["paperState:list"] = [];
  return () => vi.unstubAllGlobals();
});

test("HR moves a task and saves the list", async () => {
  const view = show(ALL);
  saves(view);
  await press(/^Move Welcome down/);
  expect(tasks()).toEqual(["Pay agreement", "Welcome", "Shop tour"]);
  expect(await button(/^Move Welcome down/)).toHaveFocus();
  expect(said()).toBe("Welcome is now number 2 of 3.");
  await press(/^Save this list/);
  expect(sent()).toEqual([
    {
      token: "the-token",
      lists: [
        change(
          ...(["hr", "employee"] as const),
          ["Welcome", "Pay agreement", "Shop tour"],
          ["Pay agreement", "Welcome", "Shop tour"],
        ),
      ],
    },
  ]);
  expect(main()).toContain("Saved. Used from the next invite.");
  expect(tasks()).toEqual(["Pay agreement", "Welcome", "Shop tour"]);
  // Nothing is left to ask about.
  await enter(link("HR 1 task"));
  expect(tasks()).toEqual(["Welcome"]);
});

test("the first can't go up and the last can't go down", async () => {
  show(ALL);
  const up = await button(/^Move Welcome up/);
  expect(up).toHaveAttribute("aria-disabled", "true");
  expect(up).toHaveAccessibleDescription("Already first");
  expect(await button(/^Move Shop tour down/)).toHaveAccessibleDescription(
    "Already last",
  );
  await enter(up);
  expect(up).toHaveFocus();
  expect(tasks()).toEqual(["Welcome", "Pay agreement", "Shop tour"]);
});

test("HR takes the pay agreement off and undoes it, but can't add it", async () => {
  show(ALL);
  await press(/^Take Pay agreement off this list/);
  expect(tasks()).toEqual(["Welcome", "Shop tour"]);
  expect(main()).toContain("2 tasks, in this order");
  // The lists beside it show what is saved.
  expect(link("HR 3 tasks")).toBeTruthy();
  expect(row("Shop tour")).toHaveFocus();
  expect(main()).toContain(
    "Pay agreement is off. Save to keep it. Only the owner can put it back.",
  );
  await press(/^Undo/);
  expect(tasks()).toEqual(["Welcome", "Pay agreement", "Shop tour"]);
  expect(row("Pay agreement")).toHaveFocus();
  expect(main()).not.toContain("is off");

  await press(/^Add a task/);
  const radios = within(box()).getAllByRole<HTMLInputElement>("radio");
  expect(radios.map((at) => [words(at.closest("label")), at.disabled])).toEqual(
    [
      ["Welcome Video, 3 minutes", false],
      ["Shop tour Video, 3 minutes", false],
      ["New tour Video, 3 minutes", false],
      ["W-9 Fill in and sign", false],
      [
        "Pay agreement Only the owner can put this on a list, because people sign it.",
        true,
      ],
    ],
  );
});

test("Undo goes back one task at a time, also from an empty list", async () => {
  show(ALL);
  await press(/^Take Shop tour off/);
  expect(row("Pay agreement")).toHaveFocus();
  expect(main()).not.toContain("Only the owner");
  await press(/^Take Welcome off/);
  await press(/^Take Pay agreement off/);
  expect(main()).toContain("No tasks yet");
  // Not true before it is saved.
  expect(main()).not.toContain("start without tasks");
  expect(await button(/^Add a task/)).toHaveFocus();
  await press(/^Undo/);
  await press(/^Undo/);
  expect(tasks()).toEqual(["Welcome", "Pay agreement"]);
  expect(main()).toContain("Shop tour is off. Save to keep it.");
  await press(/^Save this list/);
  expect(sent()).toMatchObject([
    { lists: [{ entries: [{ taskId: "Welcome" }, { taskId: PAY.taskId }] }] },
  ]);
});

test("an empty list can be saved, and says what it is", async () => {
  const view = show(`${ALL}&id=hr.contractor`);
  saves(view);
  await press(/^Take Welcome off/);
  await press(/^Save this list/);
  expect(main()).toContain("Saved. This list is empty.");
  expect(main()).toContain("start without tasks");
});

test("somebody else's change comes up first, and theirs can be shown", async () => {
  const view = show(ALL);
  await press(/^Take Welcome off/);
  nowIs(view, {
    "onboarding:usualLists": [
      list("hr", "employee", "Shop tour", "Welcome"),
      ...LISTS.slice(1),
    ],
  });
  expect(tasks()).toEqual(["Pay agreement", "Shop tour"]);
  refuses(
    "Not saved. Someone else changed the list for HR, on payroll. Look at theirs before you save.",
  );
  await press(/^Save this list/);
  // What they began with, so that the server can tell.
  expect(sent()).toMatchObject([
    { lists: [{ were: ["Welcome", "Pay agreement", "Shop tour"] }] },
  ]);
  expect(alerts().join()).toContain(
    "Look at theirs before you save. Your unsaved changes to this list will be gone.",
  );
  expect(tasks()).toEqual(["Pay agreement", "Shop tour"]);
  await press(/^Show the latest/);
  expect(tasks()).toEqual(["Shop tour", "Welcome"]);
  expect(row("Shop tour")).toHaveFocus();
  expect(alerts()).toEqual([]);
});

test("a second change still sends what they began with", async () => {
  const view = show(ALL);
  await press(/^Take Welcome off/);
  nowIs(view, {
    "onboarding:usualLists": [
      list("hr", "employee", "Shop tour", "Welcome"),
      ...LISTS.slice(1),
    ],
  });
  await press(/^Move Shop tour up/);
  await press(/^Save this list/);
  expect(sent()).toMatchObject([
    { lists: [{ were: ["Welcome", "Pay agreement", "Shop tour"] }] },
  ]);
});

test("nothing changes while it is being saved, and leaving asks", async () => {
  show(ALL);
  let saved = () => {};
  server.run = () =>
    new Promise((resolve) => {
      saved = () => resolve(null);
    });
  await press(/^Take Welcome off/);
  await press(/^Save this list/);
  await press(/^Take Pay agreement off/);
  await press(/^Move Shop tour up/);
  await press(/^Undo/);
  expect(tasks()).toEqual(["Pay agreement", "Shop tour"]);
  await enter(link("HR 1 task"));
  expect(words(screen.getByRole("alertdialog"))).toContain(
    "Your changes are still being sent.",
  );
  await act(async () => saved());
});

test("a read that fails doesn't lose what isn't saved", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const view = show(ALL);
  await press(/^Take Welcome off/);
  nowIs(view, { "paperState:list": new Error("no answer") });
  expect(main()).toContain("This list didn't load");
  // It still asks.
  await enter(link("HR 1 task"));
  await press(/^Keep editing/);
  nowIs(view, { "paperState:list": [] });
  await press(/^Try again/);
  expect(tasks()).toEqual(["Pay agreement", "Shop tour"]);
  expect(await button(/^Undo/)).toBeTruthy();
});

test("leaving without saving drops the changes, also for the same list", async () => {
  show("?screen=onboarding");
  await enter(link(/^Default lists/));
  await enter(link("HR 3 tasks"));
  await press(/^Take Welcome off/);
  // The question keeps Back's own event from `goBack`.
  window.history.back();
  await press(/^Leave without saving/);
  await waitFor(() =>
    expect(tasks()).toEqual(["Welcome", "Pay agreement", "Shop tour"]),
  );
  expect(main()).not.toContain("is off");
});

test("moving back shows somebody else's order without a wrong number", async () => {
  const view = show(ALL);
  await press(/^Move Welcome down/);
  nowIs(view, {
    "onboarding:usualLists": [
      list("hr", "employee", "Shop tour", "Pay agreement", "Welcome"),
      ...LISTS.slice(1),
    ],
  });
  await press(/^Move Welcome up/);
  expect(tasks()).toEqual(["Shop tour", "Pay agreement", "Welcome"]);
  expect(said()).toBe("");
});

test("a refusal about one task leads to its row, and the list stays as it is", async () => {
  show(ALL);
  await press(/^Move Welcome down/);
  const message =
    "Not saved. Shop tour on the list for HR, on payroll is no longer in use. Take it off, then save.";
  refuses({ message, taskId: "Shop tour", role: "hr", workType: "employee" });
  await press(/^Save this list/);
  expect(alerts()).toEqual([message]);
  await waitFor(() => expect(row("Shop tour")).toHaveFocus());
  expect(document.querySelectorAll(".dl-row--wrong")).toHaveLength(1);
  expect(tasks()).toEqual(["Pay agreement", "Welcome", "Shop tour"]);
  await press(/^Take Shop tour off/);
  expect(alerts()).toEqual([]);
  expect(document.querySelectorAll(".dl-row--wrong")).toHaveLength(0);
});

test("asks before another list takes the place of unsaved changes", async () => {
  show(ALL);
  await press(/^Take Welcome off/);
  await enter(link("HR 1 task"));
  expect(words(screen.getByRole("alertdialog"))).toContain(
    "Your changes are not saved. Leave without saving them?",
  );
  await press(/^Keep editing/);
  expect(tasks()).toEqual(["Pay agreement", "Shop tour"]);
  await enter(link("HR 1 task"));
  await press(/^Leave without saving/);
  await waitFor(() => expect(tasks()).toEqual(["Welcome"]));
});

test("a screen that gets narrow keeps what isn't saved", async () => {
  show(ALL);
  await press(/^Take Welcome off/);
  wide.matches = false;
  act(() => void wide.dispatchEvent(new Event("change")));
  expect(heading()).toBe("HR, on payroll");
  expect(main()).toContain("2 tasks, in this order");
  expect(tasks()).toEqual(["Pay agreement", "Shop tour"]);
  expect(await button(/^Undo/)).toBeTruthy();
});

describe("adding a task", () => {
  test("doesn't hide somebody else's change", async () => {
    const view = show(ALL);
    saves(view);
    await press(/^Take Welcome off/);
    nowIs(view, {
      "onboarding:usualLists": [
        list("hr", "employee", "Welcome", "Pay agreement"),
        ...LISTS.slice(1),
      ],
    });
    await press(/^Add a task/);
    await pick(/^New tour/);
    await press(/^Add to 1 list/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await press(/^Save this list/);
    expect(sent().at(-1)).toMatchObject({
      lists: [{ were: ["Welcome", "Pay agreement", "Shop tour"] }],
    });
  });

  test("a screen that gets narrow keeps the sheet and the pick", async () => {
    show(ALL);
    await press(/^Add a task/);
    await pick(/^New tour/);
    wide.matches = false;
    act(() => void wide.dispatchEvent(new Event("change")));
    expect(heading()).toBe("HR, on payroll");
    expect(
      within(box()).getByRole("radio", { name: /^New tour/ }),
    ).toBeChecked();
  });

  test("saves the picked lists at once and keeps unsaved changes", async () => {
    const view = show(ALL);
    saves(view);
    await press(/^Take Welcome off/);
    await press(/^Add a task/);
    await pick(/^New tour/);
    expect(choice(/^HR, on payroll/)).toBeChecked();
    await userEvent.click(choice(/^HR, contractor/));
    await press(/^Add to 2 lists/);
    expect(sent()).toEqual([
      {
        token: "the-token",
        lists: [
          change(
            ...(["hr", "employee"] as const),
            ["Welcome", "Pay agreement", "Shop tour"],
            ["Welcome", "Pay agreement", "Shop tour", "New tour"],
          ),
          change(
            ...(["hr", "contractor"] as const),
            ["Welcome"],
            ["Welcome", "New tour"],
          ),
        ],
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(main()).toContain("Added to 2 lists.");
    expect(link("HR 4 tasks")).toBeTruthy();
    // Welcome is still off here, and that still isn't saved.
    expect(tasks()).toEqual(["Pay agreement", "Shop tour", "New tour"]);
    await press(/^Save this list/);
    expect(sent().at(-1)).toMatchObject({
      lists: [
        change(
          ...(["hr", "employee"] as const),
          ["Welcome", "Pay agreement", "Shop tour", "New tour"],
          ["Pay agreement", "Shop tour", "New tour"],
        ),
      ],
    });
  });

  test("the owner can pick any task, for the lists it fits", async () => {
    Object.assign(server.reads["people:me"] as object, { runsSigning: true });
    server.reads["onboarding:usualLists"] = [
      ...LISTS,
      list("owner", "employee"),
    ];
    show(ALL);
    await press(/^Take Welcome off/);
    await press(/^Add a task/);
    const reasons = () =>
      within(box())
        .getAllByRole<HTMLInputElement>("checkbox")
        .filter(({ disabled }) => disabled)
        .map((at) => words(at.closest("label")));
    await pick(/^Pay agreement Read and sign/);
    expect(reasons()).toEqual([
      "HR, on payroll Already on it",
      "HR, contractor For employees only",
      "Owner, on payroll Only videos on this list",
    ]);
    await pick(/^W-9/);
    expect(reasons()).toEqual([
      "HR, on payroll For contractors only",
      "Employee, on payroll For contractors only",
      "Owner, on payroll Only videos on this list",
    ]);
    await pick(/^Welcome/);
    expect(reasons()).toEqual([
      "HR, on payroll Taken off, but not saved yet",
      "HR, contractor Already on it",
    ]);
  });

  test("a list that gets free meanwhile isn't ticked by itself", async () => {
    const view = show(ALL);
    await press(/^Add a task/);
    await pick(/^Shop tour/);
    await userEvent.click(choice(/^HR, contractor/));
    nowIs(view, {
      "onboarding:usualLists": [
        list("hr", "employee", "Welcome", "Pay agreement"),
        ...LISTS.slice(1),
      ],
    });
    expect(choice(/^HR, on payroll/)).toBeEnabled();
    expect(choice(/^HR, on payroll/)).not.toBeChecked();
    await userEvent.click(choice(/^HR, on payroll/));
    expect(await button(/^Add to 2 lists/)).toBeTruthy();
  });

  test("a clash on another list leaves the unsaved changes alone", async () => {
    show(ALL);
    await press(/^Take Welcome off/);
    await press(/^Add a task/);
    await pick(/^New tour/);
    await userEvent.click(choice(/^HR, on payroll/));
    await userEvent.click(choice(/^HR, contractor/));
    let refuse = () => {};
    const clash =
      "Not saved. Someone else changed the list for HR, contractor. Look at theirs before you save.";
    server.run = () =>
      new Promise((_, reject) => {
        refuse = () => reject(new ConvexError(clash));
      });
    await press(/^Add to 1 list/);
    await press(/^Close$/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await button(/^Save this list/)).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await act(async () => refuse());
    expect(alerts()).toEqual([clash]);
    expect(
      screen.queryByRole("button", { name: "Show the latest" }),
    ).toBeNull();
    expect(tasks()).toEqual(["Pay agreement", "Shop tour"]);
  });

  test("waits with the tasks until it knows what was withdrawn", async () => {
    server.reads["paperState:list"] = undefined;
    const view = show(ALL);
    await press(/^Add a task/);
    expect(within(box()).queryAllByRole("radio")).toEqual([]);
    nowIs(view, { "paperState:list": [] });
    expect(within(box()).getAllByRole("radio")).toHaveLength(5);
  });

  test("a withdrawn document is marked on the list and isn't there to pick", async () => {
    server.reads["people:me"] = {
      ...(server.reads["people:me"] as object),
      runsSigning: true,
    };
    server.reads["paperState:list"] = [{ taskId: PAY.taskId, withdrawn: true }];
    show(ALL);
    expect(words(row("Pay agreement"))).toContain(
      "It was withdrawn. Take it off the default list.",
    );
    expect(words(row("Welcome"))).not.toContain("withdrawn");
    await press(/^Add a task/);
    expect(
      within(box())
        .getAllByRole("radio")
        .map((at) => words(at.closest("label"))),
    ).not.toContainEqual(expect.stringContaining("Pay agreement"));
    expect(within(box()).getByRole("radio", { name: /^W-9/ })).toBeVisible();
  });

  test("says what is missing, and why it wasn't added", async () => {
    show(ALL);
    await press(/^Add a task/);
    await press(/^Add to 1 list/);
    expect(alerts()).toEqual(["Pick a task."]);
    await pick(/^Shop tour/);
    expect(alerts()).toEqual(["Pick a list for it."]);
    expect(server.runs).toEqual([]);
    await userEvent.click(choice(/^HR, contractor/));
    const message =
      "Not saved. Shop tour on the list for HR, contractor is no longer in use.";
    refuses({ message, taskId: "Shop tour" });
    await press(/^Add to 1 list/);
    expect(within(box()).getByRole("alert")).toHaveTextContent(message);
    // The open list isn't what it is about.
    expect(document.querySelectorAll(".dl-row--wrong")).toHaveLength(0);
    await pick(/^New tour/);
    expect(alerts()).toEqual([]);
    await press(/^Add to 2 lists/);
    expect(alerts()).toEqual([message]);
    await press(/^Close$/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alerts()).toEqual([]);
  });

  test("has a box to find a task when there are many", async () => {
    server.reads["onboarding:tasks"] = Array.from({ length: 11 }, (_, i) =>
      task(`Tour ${i + 1}`),
    );
    show(ALL);
    await press(/^Add a task/);
    await userEvent.type(within(box()).getByLabelText("Find a task"), "11");
    expect(within(box()).getAllByRole("radio")).toHaveLength(1);
    await pick(/^Tour 11/);
    await userEvent.type(within(box()).getByLabelText("Find a task"), "x");
    // What is picked stays in sight.
    expect(within(box()).getByRole("radio")).toBeChecked();
  });
});
