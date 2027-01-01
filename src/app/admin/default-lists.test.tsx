import { act, screen, waitFor } from "@testing-library/react";
import type { FunctionReturnType } from "convex/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import {
  as,
  button,
  enter,
  goBack,
  heading,
  link,
  main,
  nowIs,
  server,
  show,
  words,
} from "./paper-test-setup";

type List = FunctionReturnType<typeof api.onboarding.usualLists>[number];
type Entry = List["entries"][number];

const entry = (title: string, fields: Partial<Entry> = {}): Entry => ({
  taskId: title as Entry["taskId"],
  title,
  kind: "video",
  active: true,
  replacement: null,
  ...fields,
});
const list = (
  role: List["role"],
  workType: List["workType"],
  ...entries: Entry[]
): List => ({ role, workType, entries }) as List;

const WELCOME = entry("Welcome");
const PAY = entry("Pay agreement", { kind: "sign" });
const OLD = entry("Old shop tour", { active: false });
const LISTS = [
  list("hr", "employee", WELCOME, PAY, OLD),
  list("employee", "employee"),
  list("hr", "contractor", WELCOME),
];

const wide = Object.assign(new EventTarget(), { matches: true });
const ALL = "?screen=onboarding-lists";
const rows = () => [...document.querySelectorAll("main a.admin-row")];
const tasks = () => [...document.querySelectorAll("main ol > li")].map(words);
const open = () =>
  rows()
    .filter((at) => at.ariaCurrent === "true")
    .map((at) => at.getAttribute("href"));

beforeEach(() => {
  wide.matches = true;
  vi.stubGlobal("matchMedia", () => wide);
  as("onboarding.manage", "users.read");
  server.reads["onboarding:usualLists"] = LISTS;
  server.reads["onboarding:tasks"] = [
    { taskId: "Welcome", kind: "video", seconds: 125, edition: null },
  ];
  return () => vi.unstubAllGlobals();
});

describe("on a wide screen", () => {
  test("the lists are in two groups, with the first one open beside them", () => {
    show(ALL);
    expect(heading()).toBe("Default lists");
    expect(screen.getAllByRole("heading", { level: 2 }).map(words)).toEqual([
      "On payroll",
      "Contractors",
      "HR, on payroll",
    ]);
    expect(rows().map(words)).toEqual([
      "HR 3 tasks",
      "Employee No tasks yet",
      "HR 1 task",
    ]);
    expect(open()).toEqual(["/admin?screen=onboarding-lists&id=hr.employee"]);
    expect(main()).toContain("3 tasks, in this order");
    expect(tasks()).toEqual([
      "1Welcome Video, 3 minutes",
      "2Pay agreement Read and sign",
      "3Old shop tour Video No longer in use",
    ]);
    expect(main()?.match(/No longer in use/g)).toHaveLength(1);
  });

  test("another list opens beside them, and Back returns", async () => {
    show(ALL);
    await enter(rows()[2] as HTMLElement);
    expect(window.location.search).toBe(`${ALL}&id=hr.contractor`);
    expect(heading()).toBe("Default lists");
    expect(open()).toEqual(["/admin?screen=onboarding-lists&id=hr.contractor"]);
    expect(tasks()).toHaveLength(1);
    expect(rows()[2]).toHaveFocus();
    await goBack();
    expect(tasks()).toHaveLength(3);
  });

  test("a list without tasks says so", () => {
    show(`${ALL}&id=employee.employee`);
    expect(tasks()).toEqual([]);
    expect(main()).toContain(
      "New people with this role and work type start without tasks.",
    );
  });
});

describe("on a phone", () => {
  beforeEach(() => {
    wide.matches = false;
  });

  test("one thing at a time, and the focus goes to its title", async () => {
    show(ALL);
    expect(heading()).toBe("Default lists");
    expect(open()).toEqual([]);
    expect(tasks()).toEqual([]);
    await enter(link("HR 3 tasks"));
    expect(heading()).toBe("HR, on payroll");
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    expect(rows()).toEqual([]);
    expect(tasks()).toHaveLength(3);
    await enter(link("Default lists"));
    await waitFor(() => expect(heading()).toBe("Default lists"));
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  test("a phone that gets wide keeps the list that is open", () => {
    show(`${ALL}&id=hr.contractor`);
    expect(heading()).toBe("HR, contractor");
    wide.matches = true;
    act(() => void wide.dispatchEvent(new Event("change")));
    expect(heading()).toBe("Default lists");
    expect(open()).toEqual(["/admin?screen=onboarding-lists&id=hr.contractor"]);
  });
});

test.each([true, false])(
  "a list that isn't there for them leads to the lists (wide: %s)",
  async (matches) => {
    wide.matches = matches;
    show(`${ALL}&id=owner.employee`);
    await waitFor(() => expect(window.location.search).toBe(ALL));
    expect(heading()).toBe("Default lists");
    expect(main()).not.toContain("Owner");
    expect(rows()).toHaveLength(3);
  },
);

test("says so when they may change none of them", () => {
  server.reads["onboarding:usualLists"] = [];
  show(ALL);
  expect(main()).toContain("You can't change any of these lists.");
  expect(main()).toContain("Ask the owner.");
  expect(link("Onboarding")).toBeTruthy();
});

test("lists that don't load can be asked for again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  server.reads["onboarding:usualLists"] = new Error("No connection");
  show(ALL);
  expect(heading()).toBe("Default lists");
  expect(main()).toContain("The lists didn't load");
  expect(link("Onboarding")).toBeTruthy();
  server.reads["onboarding:usualLists"] = LISTS;
  await enter(await button(/Try again/));
  expect(rows()).toHaveLength(3);
});

test.each([true, false])(
  "a list that doesn't load leaves the others to open, wide: %s",
  async (matches) => {
    wide.matches = matches;
    vi.spyOn(console, "error").mockImplementation(() => {});
    show(`${ALL}&id=hr.contractor`);
    const loaded = server.reads["onboarding:tasks"];
    if (!matches) await enter(link("Default lists"));
    server.reads["onboarding:tasks"] = new Error("No connection");
    await enter(link(/^HR 3 tasks/));
    expect(main()).toContain("This list didn't load");
    server.reads["onboarding:tasks"] = loaded;
    await goBack();
    if (!matches) await goBack();
    await waitFor(() => expect(tasks()).toHaveLength(1));
    expect(main()).not.toContain("didn't load");
  },
);

test("waits for the lists, and keeps a list's address until they are in", () => {
  server.reads["onboarding:usualLists"] = undefined;
  const view = show(`${ALL}&id=hr.contractor`);
  expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
  nowIs(view, { "onboarding:usualLists": LISTS });
  expect(window.location.search).toBe(`${ALL}&id=hr.contractor`);
  expect(tasks()).toHaveLength(1);
});
