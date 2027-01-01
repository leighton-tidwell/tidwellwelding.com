import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  as,
  button,
  day,
  enter,
  goBack,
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
  [...progress().querySelectorAll("ul.admin-list > li .admin-row__main")].map(
    words,
  );
const tick = (name: string) =>
  screen.getByRole<HTMLInputElement>("checkbox", { name: `Tick ${name}` });
const ticked = () =>
  [...progress().querySelectorAll<HTMLInputElement>("input:checked")].map(
    (at) => words(at.labels?.[0]),
  );
const bar = () => screen.queryByRole("region", { name: "People ticked" });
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

describe("ticks", () => {
  /** As the page Give tasks gets them. */
  const offer = (...people: { name: string }[]) => {
    server.reads["onboardingChoices:choices"] = {
      people,
      tasks: [
        {
          ...{ taskId: "rules", title: "Shop rules", kind: "acknowledge" },
          ...{ audience: "both", reason: null, notFor: [] },
        },
      ],
      ...{ maxPeople: 25, maxPairs: 100 },
    };
  };
  const chosen = () =>
    [...document.querySelectorAll(".gv-chosen li")].map(words);
  const red = () =>
    [...document.querySelectorAll("main .tsws-btn--primary")].map(words);

  test("bring the bar, whose button opens Give tasks with these people", async () => {
    offer(LATE, TODAY, UNDATED);
    show("?screen=onboarding");
    expect(bar()).toBeNull();
    expect(red()).toEqual(["Give tasks"]);
    // It has to be there before the first tick for a screen reader to say it.
    const status = within(progress()).getByRole("status");
    expect(words(status)).toBe("");

    fireEvent.click(tick("Luis Example"));
    expect(words(bar())).toBe("1 person tickedUntick allGive 1 person tasks");
    fireEvent.click(tick("Dana Example"));
    expect(bar()?.contains(status)).toBe(true);
    expect(words(status)).toBe("2 people ticked");
    expect(red()).toEqual(["Give 2 people tasks"]);

    await press(/^Give 2 people tasks$/);
    expect(heading()).toBe("Give tasks");
    expect(chosen()).toEqual([
      "Luis Example Employee, on payroll",
      "Dana Example Manager, on payroll",
    ]);

    await goBack();
    await waitFor(() => expect(heading()).toBe("Onboarding"));
    expect(ticked()).toEqual(["Tick Luis Example", "Tick Dana Example"]);
    fireEvent.click(tick("Luis Example"));
    await press(/^Give tasks$/);
    expect(chosen()).toEqual(["Dana Example Manager, on payroll"]);
  });

  test("are gone once these people are given something", async () => {
    offer(LATE, TODAY);
    show("?screen=onboarding");
    fireEvent.click(tick("Dana Example"));
    await press(/^Give 1 person tasks$/);
    fireEvent.click(screen.getByRole("checkbox", { name: /^Shop rules/ }));
    fireEvent.click(screen.getByRole("radio", { name: "No date" }));
    server.run = async () => ({
      people: [
        { userId: "Dana Example", given: 1, madeRequired: 0, alreadyHad: 0 },
      ],
    });
    await press(/^Give 1 task to 1 person$/);
    await waitFor(() => expect(heading()).toBe("Onboarding"));
    expect(ticked()).toEqual([]);
    expect(bar()).toBeNull();
  });

  test('"Untick all" gives the focus to the first tick', async () => {
    show("?screen=onboarding");
    fireEvent.click(tick("Dana Example"));
    fireEvent.click(tick("Joanna Example"));
    await press(/^Untick all$/);
    expect(ticked()).toEqual([]);
    expect(bar()).toBeNull();
    expect(document.activeElement).toBe(tick("Luis Example"));
  });

  test("stay on people who are hidden", async () => {
    server.reads[LIST] = crowd(12);
    show("?screen=onboarding");
    await press(/^Show all 12$/);
    fireEvent.click(tick("Person 2"));
    fireEvent.click(tick("Person 12"));
    await press(/^Give 2 people tasks$/);
    await goBack();
    await waitFor(() => expect(heading()).toBe("Onboarding"));
    expect(ticked()).toEqual(["Tick Person 2"]);
    expect(words(bar())).toMatch(/^2 people ticked/);
    await press(/^Show all 12$/);
    expect(ticked()).toEqual(["Tick Person 2", "Tick Person 12"]);
  });

  test("go with somebody who is finished, and the focus isn't lost", async () => {
    const view = show("?screen=onboarding");
    fireEvent.click(tick("Luis Example"));
    fireEvent.click(tick("Dana Example"));
    nowIs(view, { [LIST]: [TODAY, UNDATED] });
    expect(words(bar())).toMatch(/^1 person ticked/);
    const give = await button(/^Give 1 person tasks$/);
    act(() => give.focus());
    nowIs(view, { [LIST]: [UNDATED] });
    await waitFor(() =>
      expect(words(document.activeElement)).toBe("Onboarding"),
    );
    expect(bar()).toBeNull();
    expect(red()).toEqual(["Give tasks"]);
  });

  test("hand the focus on when the row with the ticked box goes", async () => {
    const view = show("?screen=onboarding");
    act(() => tick("Luis Example").focus());
    fireEvent.click(tick("Luis Example"));
    nowIs(view, { [LIST]: [TODAY, UNDATED] });
    await waitFor(() =>
      expect(words(document.activeElement)).toBe("Onboarding"),
    );
  });

  test("leave the button at the top red while the list doesn't load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const view = show("?screen=onboarding");
    fireEvent.click(tick("Dana Example"));
    nowIs(view, { [LIST]: new Error("No connection") });
    expect(bar()).toBeNull();
    expect(red()).toEqual(["Give tasks"]);
    server.reads[LIST] = [LATE, TODAY];
    await press(/^Try again$/);
    expect(ticked()).toEqual(["Tick Dana Example"]);
    expect(red()).toEqual(["Give 1 person tasks"]);
  });

  test("stay while the list loads again", () => {
    const view = show("?screen=onboarding");
    fireEvent.click(tick("Dana Example"));
    nowIs(view, { [LIST]: undefined });
    nowIs(view, { [LIST]: [LATE, TODAY] });
    expect(ticked()).toEqual(["Tick Dana Example"]);
  });

  test("go when somebody else signs in on the same tab", async () => {
    const view = show("?screen=onboarding");
    fireEvent.click(tick("Dana Example"));
    const me = server.reads["people:me"] as object;
    nowIs(view, { "people:me": { ...me, id: "other" } });
    // The one in the menu.
    await enter(screen.getByRole("link", { name: "Onboarding" }));
    await waitFor(() => expect(heading()).toBe("Onboarding"));
    expect(ticked()).toEqual([]);
    expect(bar()).toBeNull();
  });

  test("say which of two people with one name it is", () => {
    server.reads[LIST] = ["one", "two"].map((userId) =>
      person("Pat Example", { userId, email: `pat.${userId}@example.com` }),
    );
    show("?screen=onboarding");
    const about = screen
      .getAllByRole("checkbox", { name: "Tick Pat Example" })
      .map((at) => at.getAttribute("aria-describedby") ?? "")
      .map((id) => words(document.getElementById(id)));
    expect(about).toEqual([
      "Employee, on payroll pat.one@example.com",
      "Employee, on payroll pat.two@example.com",
    ]);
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
    expect(setUp()).toHaveLength(3);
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
