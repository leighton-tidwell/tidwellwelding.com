import { act, screen, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  alerts,
  as,
  enter,
  heading,
  link,
  main,
  notes,
  nowIs,
  press,
  server,
  show,
  words,
} from "./paper-test-setup";

const LIST = "onboardingMissing:list";
const GIVE = "onboardingMissing:giveNow";
const PROGRESS = "onboardingProgress:list";
const task = (title?: string, reason?: string) => ({
  ...{ taskId: title ?? "hidden" },
  ...(title && { title }),
  ...(reason && { reason }),
});
const person = (name: string, ...tasks: object[]) => ({
  ...{ userId: name, name, role: "manager", workType: "employee" },
  tasks,
});
const PRIYA = person("Priya Example", task("Shop tour"), task("W-9", "w9Off"));
const RITA = person("Rita Example", task("Shop tour"));
const AGAIN = "Somebody else gave it.";
const GONE =
  "Shop tour isn't missing for Rita Example any more. Somebody else may have given it.";

const section = () => screen.queryByRole("region", { name: "Not given yet" });
/** One line for each task. */
const rows = () =>
  [...(section()?.querySelectorAll(".op-left > li") ?? [])].map(words);
const give = (title: string, name: string) =>
  screen.queryByRole("button", { name: `Give it now: ${title} to ${name}` });
const focused = () => words(document.activeElement);

beforeEach(() => {
  as("onboarding.manage", "users.read");
  server.reads[PROGRESS] = [];
  server.reads[LIST] = [PRIYA, RITA];
  server.run = async () => ({ notGiven: [] });
});

describe("the list", () => {
  test("says who misses what and why", () => {
    show("?screen=onboarding");
    expect(words(section())).toBe(
      "Not given yetOn their default list, but they never got it." +
        "Priya Example Manager, on payroll Shop tour It can be given now.Give it now" +
        "W-9 The W-9 isn't turned on yet." +
        "Rita Example Manager, on payroll Shop tour It can be given now.Give it now",
    );
  });

  test.each([
    ["notReady", "This video isn't ready yet."],
    ["videosOff", "Videos can't be given yet."],
    ["w9Off", "The W-9 isn't turned on yet."],
    ["workType", "It isn't for their work type."],
    ["notApproved", "It has to be approved again."],
    ["notInUse", "It is no longer in use. Take it off the default list."],
    ["withdrawn", "It was withdrawn. Take it off the default list."],
  ])("%s has its own sentence and no button", (reason, why) => {
    server.reads[LIST] = [person("Priya Example", task("Shop tour", reason))];
    show("?screen=onboarding");
    expect(rows()).toEqual([`Shop tour ${why}`]);
    expect(within(section() as HTMLElement).queryByRole("button")).toBeNull();
  });

  test.each([
    [undefined, "Somebody who can see it in Resources has to give it."],
    ["notReady", "This video isn't ready yet."],
    ["notInUse", "It is no longer in use. Take it off the default list."],
  ])("a video without a title (%s) can't be given here", (reason, why) => {
    server.reads[LIST] = [person("Priya Example", task(undefined, reason))];
    show("?screen=onboarding");
    expect(rows()).toEqual([`A video ${why}`]);
    expect(within(section() as HTMLElement).queryByRole("button")).toBeNull();
  });

  test("the link opens the list it is on", async () => {
    const gone = task("Shop tour", "withdrawn");
    server.reads[LIST] = [
      { ...person("Cal Example", gone), role: "hr", workType: "contractor" },
    ];
    show("?screen=onboarding");
    await enter(link("Take it off the default list"));
    expect(window.location.search).toBe(
      "?screen=onboarding-lists&id=hr.contractor",
    );
  });

  test("a name opens that person's page, for who can open People", async () => {
    const view = show("?screen=onboarding");
    as("onboarding.manage");
    nowIs(view, {});
    expect(
      within(section() as HTMLElement).queryAllByRole("link"),
    ).toHaveLength(0);
    as("onboarding.manage", "users.read");
    server.reads["people:list"] = undefined;
    nowIs(view, {});
    await enter(link("Rita Example"));
    expect(window.location.search).toBe("?screen=people&id=Rita+Example");
  });

  test("starts with a few people, and can show all of them", async () => {
    server.reads[LIST] = Array.from({ length: 12 }, (_, i) =>
      person(`Person ${i + 1}`, task("Shop tour")),
    );
    show("?screen=onboarding");
    expect(rows()).toHaveLength(5);
    const all = screen.getByRole("button", { name: "Show all 12" });
    const about = all.getAttribute("aria-describedby") ?? "";
    expect(words(document.getElementById(about))).toBe("Not given yet");
    await enter(all);
    expect(rows()).toHaveLength(12);
    expect(focused()).toMatch(/^Person 6 /);
  });

  test("is gone when nobody misses anything, and not there while it loads", () => {
    server.reads[LIST] = undefined;
    const view = show("?screen=onboarding");
    expect(section()).toBeNull();
    nowIs(view, { [LIST]: [RITA] });
    expect(section()).toBeTruthy();
    nowIs(view, { [LIST]: [] });
    expect(section()).toBeNull();
    expect(main()).not.toMatch(/Not given yet/);
  });

  test("when it fails, it says so and can be tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.reads[LIST] = new Error("No connection");
    show("?screen=onboarding");
    expect(words(section())).toBe(
      "Not given yetThis list didn't loadCheck the connection, then try again.Try again",
    );
    server.reads[LIST] = [RITA];
    await press(/^Try again$/);
    expect(rows()).toHaveLength(1);
  });

  test("trying again with nobody left is right under Progress too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.reads[LIST] = new Error("No connection");
    show("?screen=onboarding");
    server.reads[LIST] = [];
    await press(/^Try again$/);
    expect(section()).toBeNull();
    expect(words(screen.getByRole("region", { name: "Progress" }))).toMatch(
      /^ProgressEverybody is finished/,
    );
  });
});

describe("give it now", () => {
  test("gives that one task, and the message has the focus once the row is gone", async () => {
    const view = show("?screen=onboarding");
    await press(/^Give it now: Shop tour to Priya Example$/);
    expect(server.runs).toEqual([
      [
        GIVE,
        { token: "the-token", userId: "Priya Example", taskId: "Shop tour" },
      ],
    ]);
    const said = "Priya Example has it now.Shop tour shows under their tasks.";
    expect(notes()).toEqual([said]);
    expect(focused()).toBe(said);

    nowIs(view, { [LIST]: [RITA] });
    await press(/^Give it now: Shop tour to Rita Example$/);
    nowIs(view, { [LIST]: [] });
    expect(section()).toBeNull();
    expect(focused()).toMatch(/^Rita Example has it now\./);
  });

  test("gives the one that was pressed, not the first person or task", async () => {
    const both = [task("Rules"), task("Shop tour")];
    server.reads[LIST] = [
      person("Priya Example", ...both),
      person("Rita Example", ...both),
    ];
    show("?screen=onboarding");
    await press(/^Give it now: Shop tour to Rita Example$/);
    expect(server.runs).toEqual([
      [
        GIVE,
        { token: "the-token", userId: "Rita Example", taskId: "Shop tour" },
      ],
    ]);
  });

  test("while it runs its button is busy, and no other one gives anything", async () => {
    let done = (_: unknown) => {};
    server.run = () => new Promise((resolve) => (done = resolve));
    show("?screen=onboarding");
    await press(/^Give it now: Shop tour to Priya Example$/);
    expect(give("Shop tour", "Priya Example")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await press(/^Give it now: Shop tour to Priya Example$/);
    await press(/^Give it now: Shop tour to Rita Example$/);
    expect(server.runs).toHaveLength(1);
    await act(async () => done({ notGiven: [] }));
    expect(give("Shop tour", "Rita Example")).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  test("a refusal stands under its button, and goes with the next try", async () => {
    server.run = async () => ({
      notGiven: [{ taskId: "Shop tour", reason: "notReady" }],
    });
    const view = show("?screen=onboarding");
    await press(/^Give it now: Shop tour to Rita Example$/);
    const said =
      "Rita Example wasn't given anything. This video isn't ready yet.";
    expect(alerts()).toEqual([said]);
    expect(rows()[2]).toBe(`Shop tour It can be given now.Give it now${said}`);
    expect(focused()).toBe(said);
    expect(notes()).toEqual([]);

    // The list says it by itself now.
    nowIs(view, {
      [LIST]: [PRIYA, person("Rita Example", task("Shop tour", "notReady"))],
    });
    expect(rows()[2]).toBe(
      "Shop tour This video isn't ready yet.Rita Example wasn't given anything.",
    );
    // And the old reason doesn't come back.
    nowIs(view, { [LIST]: [PRIYA, RITA] });
    expect(rows()[2]).toBe(
      "Shop tour It can be given now.Give it nowRita Example wasn't given anything.",
    );

    server.run = async () => ({ notGiven: [] });
    await press(/^Give it now: Shop tour to Priya Example$/);
    expect(alerts()).toEqual([]);
    expect(notes()).toHaveLength(1);
  });

  test.each([
    ["the server's words", new ConvexError(AGAIN), AGAIN],
    ["a fault", new Error("500"), "Something went wrong. Try again."],
  ])("an error is shown as %s", async (_, error, why) => {
    server.run = async () => {
      throw error;
    };
    show("?screen=onboarding");
    await press(/^Give it now: Shop tour to Rita Example$/);
    expect(alerts()).toEqual([`Rita Example wasn't given anything. ${why}`]);
    expect(give("Shop tour", "Rita Example")).toBeTruthy();
  });

  test("a refusal whose row goes later doesn't say they don't have it", async () => {
    server.run = async () => {
      throw new Error("500");
    };
    const view = show("?screen=onboarding");
    await press(/^Give it now: Shop tour to Rita Example$/);
    act(() => link("Priya Example").focus());
    nowIs(view, { [LIST]: [PRIYA] });
    expect(alerts()).toEqual([GONE]);
    expect(focused()).toBe("Priya Example");
  });

  test("a refusal is still said when its row goes at the same time", async () => {
    let refuse = (_: unknown) => {};
    server.run = () => new Promise((_, reject) => (refuse = reject));
    const view = show("?screen=onboarding");
    await press(/^Give it now: Shop tour to Rita Example$/);
    nowIs(view, { [LIST]: [] });
    await act(async () => refuse(new ConvexError(AGAIN)));
    expect(alerts()).toEqual([GONE]);
    expect(focused()).toBe(GONE);
    expect(section()).toBeNull();
  });

  test("the focus isn't lost when somebody else gives what it is on", async () => {
    const view = show("?screen=onboarding");
    act(() => give("Shop tour", "Rita Example")?.focus());
    await act(async () => nowIs(view, { [LIST]: [PRIYA] }));
    expect(focused()).toBe("Onboarding");
  });

  test.each([
    [
      "the button, when it can't be given any more",
      () => give("Shop tour", "Rita Example"),
      [person("Rita Example", task("Shop tour", "videosOff"))],
    ],
    ["the name, when the person goes", () => link("Rita Example"), [PRIYA]],
    [
      "the heading, when the section goes",
      () => screen.getByRole("heading", { name: "Not given yet" }),
      [],
    ],
  ])("nor from %s", async (_, at, list) => {
    const view = show("?screen=onboarding");
    act(() => at()?.focus());
    await act(async () => nowIs(view, { [LIST]: list }));
    expect(focused()).toBe("Onboarding");
  });
});

describe("nobody has an open task", () => {
  const progress = () =>
    words(screen.getByRole("region", { name: "Progress" }));
  const NOBODY = "Nobody has an open task";

  test("Progress says everybody is finished only when nobody misses anything", () => {
    const view = show("?screen=onboarding");
    expect(progress()).toBe(
      `Progress${NOBODY}When somebody gets a task, it shows here until it is done.`,
    );
    nowIs(view, { [LIST]: undefined });
    expect(progress()).not.toMatch(/Nobody|finished/);
    nowIs(view, { [LIST]: [] });
    expect(progress()).toMatch(/^ProgressEverybody is finished/);
  });

  test("and doesn't say it either when it can't tell", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.reads[LIST] = new Error("No connection");
    show("?screen=onboarding");
    expect(progress()).toMatch(`Progress${NOBODY}`);
  });

  test.each([
    ["the row on a phone", ["onboarding.manage"], "", "Onboarding"],
    [
      "Settings",
      ["onboarding.manage", "settings.shop"],
      "?screen=settings",
      "Progress",
    ],
  ])("%s says the same", (_, rights, search, title) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      ...{ matches: query.includes("max-width"), addEventListener: () => {} },
      removeEventListener: () => {},
    }));
    as("users.read", "businesses.read", ...rights);
    const view = show(search);
    const row = () => words(link(new RegExp(`^${title}`)));
    expect(row()).toBe(`${title} ${NOBODY}`);
    nowIs(view, { [LIST]: [] });
    expect(row()).toBe(`${title} Everybody is finished`);
    nowIs(view, { [LIST]: undefined });
    expect(row()).toBe(title);
    vi.unstubAllGlobals();
  });
});

describe("opened from what an invite left out", () => {
  const ADDRESS = "?screen=onboarding&id=not-given";

  test("the section takes the focus once it is there", () => {
    server.reads[LIST] = undefined;
    const view = show(ADDRESS);
    expect(heading()).toBe("Onboarding");
    nowIs(view, { [LIST]: [RITA] });
    expect(focused()).toBe("Not given yet");
    expect(window.location.search).toBe(ADDRESS);
  });

  test("but not from somebody who went on, or later", () => {
    server.reads[LIST] = undefined;
    const view = show(ADDRESS);
    act(() => link(/^Documents/).focus());
    nowIs(view, { [LIST]: [RITA] });
    expect(section()).toBeTruthy();
    expect(focused()).toMatch(/^Documents/);
    act(() => link(/^Documents/).blur());
    nowIs(view, { [LIST]: [] });
    nowIs(view, { [LIST]: [RITA] });
    expect(document.activeElement).toBe(document.body);
  });

  test("the page by itself leaves the focus alone", () => {
    show("?screen=onboarding");
    expect(section()).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });
});
