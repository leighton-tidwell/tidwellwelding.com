import { act, cleanup, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  as,
  day,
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

const LIST = "onboardingProgress:list";
const task = (title: string, dueOn?: string) => ({
  ...{ title, dueOn, kind: "video" },
});
const person = (name: string, fields: object = {}) => ({
  ...{ userId: name, name, role: "employee", workType: "employee" },
  ...{ invited: false, left: 1, done: 0, tasks: [task("Shop tour")] },
  ...fields,
});
const crowd = (n: number) =>
  Array.from({ length: n }, (_, i) => person(`Person ${i + 1}`));
/** In the order the server gives them. */
const LATE = person("Luis Example", {
  dueOn: "2026-12-30",
  tasks: [task("Clock in", "2026-12-30")],
});
const TODAY = person("Dana Example", {
  ...{ role: "manager", left: 2, dueOn: "2027-01-06" },
  tasks: [task("Shop tour", "2027-01-06"), task("Safety", "2027-01-08")],
});
const UNDATED = person("Joanna Example", {
  ...{ role: null, workType: "contractor", left: 5 },
  tasks: [task("Shop tour"), task("Safety"), task("Shop tour")],
});

const progress = () => screen.getByRole("region", { name: "Progress" });
const rows = () =>
  [...progress().querySelectorAll("ul.admin-list > li")].map(words);
const setUp = () => [...document.querySelectorAll("main a.admin-row")];

let width = 1280;
/** Of the window, with an open page told of it. */
const windows = new Set<() => void>();
const resize = (to: number) =>
  act(() => {
    width = to;
    for (const tell of windows) tell();
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: day(6) });
  width = 1280;
  windows.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      const [, side, edge] =
        /\((min|max)-width: ([\d.]+)px\)/.exec(query) ?? [];
      return side === "min" ? width >= Number(edge) : width <= Number(edge);
    },
    addEventListener: (_: string, tell: () => void) => windows.add(tell),
    removeEventListener: (_: string, tell: () => void) => windows.delete(tell),
  }));
  as("onboarding.manage", "users.read");
  server.reads[LIST] = [LATE, TODAY, UNDATED];
  server.reads["onboardingMissing:list"] = [];
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});

describe("the list", () => {
  test("has the late ones first, each task with its date in words", () => {
    show("?screen=onboarding");
    expect(rows()).toEqual([
      "Luis Example Late Employee, on payroll Clock in Was due Dec 30, 2026",
      "Dana Example Manager, on payroll Shop tour TodaySafety Until Jan 8, 2027",
      "Joanna Example Contractor Shop tour No dateSafety No dateShop tour No dateand 2 more",
    ]);
    expect(
      [...progress().querySelectorAll(".ob-due--late")].map(words),
    ).toEqual(["Was due Dec 30, 2026"]);
  });

  test("a task gets late at midnight in Central time, also on an open page", () => {
    vi.useFakeTimers({
      toFake: ["Date", "setInterval", "clearInterval"],
      now: new Date("2027-01-06T23:59:30-06:00"),
    });
    show("?screen=onboarding");
    expect(rows()[1]).toMatch(/^Dana Example Manager.* Shop tour Today/);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(rows()[1]).toMatch(/^Dana Example Late .* Was due Jan 6, 2027/);
  });

  test("a name opens that person's page", async () => {
    server.reads["people:list"] = undefined;
    show("?screen=onboarding");
    await enter(link("Dana Example"));
    expect(window.location.search).toBe("?screen=people&id=Dana+Example");
  });

  test("a name is no link for who can't open People", () => {
    as("onboarding.manage");
    show("?screen=onboarding");
    expect(rows()).toHaveLength(3);
    expect(within(progress()).queryAllByRole("link")).toEqual([]);
  });
});

describe("show all", () => {
  test.each([
    [390, 5],
    [1280, 10],
  ])("at %i wide it starts with %i people", async (to, first) => {
    width = to;
    server.reads[LIST] = crowd(12);
    show("?screen=onboarding");
    expect(rows()).toHaveLength(first);
    await press(/^Show all 12$/);
    expect(rows()).toHaveLength(12);
    expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull();
    expect(words(document.activeElement)).toMatch(`Person ${first + 1} `);
  });

  test("keeps the focus on the same person when somebody above is finished", async () => {
    server.reads[LIST] = crowd(12);
    const view = show("?screen=onboarding");
    await press(/^Show all 12$/);
    nowIs(view, { [LIST]: crowd(12).slice(1) });
    const focused = progress().querySelector("li[tabindex='-1']");
    expect(words(focused)).toMatch("Person 11 ");
    expect(document.activeElement).toBe(focused);
  });

  test("isn't there when everybody fits, also after the window changes", () => {
    server.reads[LIST] = crowd(10);
    show("?screen=onboarding");
    expect(rows()).toHaveLength(10);
    expect(screen.queryByRole("button", { name: /^Show all/ })).toBeNull();
    resize(390);
    expect(rows()).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Show all 10" })).toBeTruthy();
  });
});

describe("without a list", () => {
  test("it says so when everybody is finished", () => {
    server.reads[LIST] = [];
    show("?screen=onboarding");
    expect(words(progress())).toBe(
      "ProgressEverybody is finishedWhen somebody gets a task, it shows here until it is done.",
    );
  });

  test("it says so while it loads", () => {
    server.reads[LIST] = undefined;
    show("?screen=onboarding");
    expect(within(progress()).getByRole("status")).toBeTruthy();
    expect(main()).not.toMatch(/finished/);
  });

  test("when it fails, Set up still works and it can be tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.reads[LIST] = new Error("No connection");
    show("?screen=onboarding");
    expect(words(screen.getByRole("alert"))).toBe(
      "This list didn't loadCheck the connection, then try again.Try again",
    );
    expect(setUp()).toHaveLength(2);
    server.reads[LIST] = [LATE];
    await press(/^Try again$/);
    expect(rows()).toHaveLength(1);
    await enter(link(/^Default lists/));
    expect(heading()).toBe("Default lists");
  });
});

describe("the row over the first screen on a phone", () => {
  // Not the one in the menu.
  const door = () =>
    within(screen.getByRole("main")).queryByRole("link", {
      name: /^Onboarding/,
    });
  beforeEach(() => {
    width = 390;
    as("onboarding.manage", "users.read", "businesses.read");
  });

  test("says how many aren't finished and are late, and opens the page", async () => {
    const view = show("");
    expect(heading()).not.toBe("Onboarding");
    expect(words(door())).toBe(
      "Onboarding 3 people aren't finished, 1 is late",
    );
    nowIs(view, { [LIST]: [LATE, LATE] });
    expect(words(door())).toBe(
      "Onboarding 2 people aren't finished, 2 are late",
    );
    nowIs(view, { [LIST]: [UNDATED] });
    expect(words(door())).toBe("Onboarding 1 person isn't finished");
    nowIs(view, { [LIST]: [] });
    expect(words(door())).toBe("Onboarding Everybody is finished");
    await enter(link(/^Onboarding/));
    expect(heading()).toBe("Onboarding");
    expect(rows()).toEqual([]);
  });

  test("still opens the page when its numbers don't load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.reads[LIST] = new Error("No connection");
    show("");
    expect(words(door())).toBe("Onboarding");
    await enter(link("Onboarding"));
    expect(heading()).toBe("Onboarding");
  });

  test.each<[string, number, string[], string]>([
    ["beside the menu", 900, ["onboarding.manage"], ""],
    ["for who has Settings", 390, ["onboarding.manage", "settings.shop"], ""],
    ["for who can't manage onboarding", 390, [], ""],
    ["on another screen", 390, ["onboarding.manage"], "?screen=profile"],
  ])("isn't there %s", (_, to, rights, search) => {
    show("");
    expect(
      within(screen.getByRole("main")).getByText("Onboarding"),
    ).toBeTruthy();
    width = to;
    as("users.read", "businesses.read", ...rights);
    server.asked = [];
    cleanup();
    show(search);
    expect(main()).not.toMatch(/Onboarding/);
    expect(JSON.stringify(server.asked)).not.toMatch(LIST);
  });
});
