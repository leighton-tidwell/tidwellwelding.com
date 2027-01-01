import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import {
  alerts,
  as,
  button,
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

type Choices = FunctionReturnType<typeof api.onboardingChoices.choices>;
type Person = Choices["people"][number];
type Task = Choices["tasks"][number];

const person = (name: string, fields: Partial<Person> = {}): Person => ({
  userId: name.split(" ")[0]?.toLowerCase() as Person["userId"],
  name,
  role: "employee",
  workType: "employee",
  ...fields,
});
const task = (title: string, fields: Partial<Task> = {}): Task => ({
  taskId: title as Task["taskId"],
  title,
  kind: "acknowledge",
  audience: "both",
  reason: null,
  notFor: [],
  ...fields,
});
const offer = (fields: Partial<Choices> = {}) => ({
  "onboardingChoices:choices": {
    people: [
      person("Dana Example", { role: "manager" }),
      person("Lee Example", { workType: "contractor" }),
      // Whoever is signed in.
      person("Sam Example", { userId: "me" as never, role: "hr" }),
    ],
    tasks: [task("Shop rules"), task("Tool list")],
    maxPeople: 25,
    maxPairs: 100,
    ...fields,
  } satisfies Choices,
});
const many = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    person(`P${i} Example`, { role: i < 3 ? "manager" : "employee" }),
  );

const tick = (name: RegExp) =>
  screen.getByRole<HTMLInputElement>("checkbox", { name });
const radio = (name: string) => screen.getByRole("radio", { name });
const pick = (...names: RegExp[]) => {
  for (const name of names) fireEvent.click(tick(name));
};
const dayBox = () => screen.getByLabelText<HTMLInputElement>(/^Day/);
const errors = () => alerts().filter(Boolean);
const sent = () => server.runs.map(([, args]) => args);
const open = (fields: Partial<Choices> = {}) => {
  Object.assign(server.reads, offer(fields));
  return show("?screen=onboarding-give");
};
/** Both people, both tasks, without a date. */
const fillIn = () => {
  pick(/^Dana/, /^Lee/, /^Shop rules/, /^Tool list/);
  fireEvent.click(radio("No date"));
};
type Result = {
  userId: string;
  given: number;
  madeRequired: number;
  alreadyHad: number;
};
const result = (userId: string, given: number, alreadyHad = 0): Result => ({
  ...{ userId, given, madeRequired: 0, alreadyHad },
});
const answers = (answer: unknown) => {
  server.run = async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  };
};

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 1, 18), toFake: ["Date"] });
  return () => vi.useRealTimers();
});

describe("giving", () => {
  test("two people get two tasks until one day, and Onboarding says so", async () => {
    Object.assign(server.reads, offer());
    show("?screen=onboarding");
    await press(/^Give tasks$/);
    expect(heading()).toBe("Give tasks");
    expect(
      screen
        .getAllByRole("checkbox")
        .map((at) => (at as HTMLInputElement).checked),
    ).not.toContain(true);
    expect(main()).not.toContain("Sam Example");

    pick(/^Dana/, /^Lee/, /^Shop rules/, /^Tool list/);
    fireEvent.click(radio("Until a day"));
    fireEvent.change(dayBox(), { target: { value: "2027-01-08" } });
    answers({ people: [result("dana", 1, 1), result("lee", 2)] });
    await press(/^Give 2 tasks to 2 people$/);

    await waitFor(() => expect(heading()).toBe("Onboarding"));
    expect(sent()).toEqual([
      {
        token: "the-token",
        userIds: ["dana", "lee"],
        taskIds: ["Shop rules", "Tool list"],
        dueOn: "2027-01-08",
      },
    ]);
    expect(notes()).toEqual([
      "Given to 2 people, until Jan 8, 2027.Dana Example already had 1 of the 2 tasks. It stays as it was, with its own date.",
    ]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const said = () => screen.getAllByRole("status").map(words).join();
    expect(said()).toContain("Given to 2 people, until Jan 8, 2027.");
    // Back goes past the page that gave them, and what it said is gone, also
    // for a screen reader.
    act(() => window.history.back());
    await waitFor(() => expect(notes()).toEqual([]));
    expect(said()).not.toContain("Given to");
    expect(heading()).toBe("Onboarding");
  });

  test('what is given from "Not given yet" after that comes above it', async () => {
    const tasks = [{ taskId: "tour", title: "Shop tour" }];
    server.reads["onboardingMissing:list"] = [
      { ...{ userId: "lee", name: "Lee Example", role: "employee" }, tasks },
    ];
    open();
    pick(/^Lee/, /^Shop rules/);
    fireEvent.click(radio("No date"));
    answers({ people: [result("lee", 1)] });
    await press(/^Give 1 task to 1 person$/);
    await waitFor(() => expect(notes()).toEqual(["Given to 1 person."]));
    answers({ notGiven: [] });
    await press(/^Give it now: Shop tour to Lee Example$/);
    expect(notes()).toEqual([
      "Lee Example has it now.Shop tour shows under their tasks.",
      "Given to 1 person.",
    ]);
  });

  test("one task to one person without a date", async () => {
    open();
    pick(/^Lee/, /^Shop rules/);
    // A day that was filled in first doesn't go along.
    fireEvent.click(radio("Until a day"));
    fireEvent.change(dayBox(), { target: { value: "2027-01-08" } });
    fireEvent.click(radio("No date"));
    answers({ people: [result("lee", 1)] });
    await press(/^Give 1 task to 1 person$/);
    await waitFor(() => expect(notes()).toEqual(["Given to 1 person."]));
    expect(words(document.activeElement)).toBe("Onboarding");
    expect(sent()).toEqual([
      { token: "the-token", userIds: ["lee"], taskIds: ["Shop rules"] },
    ]);
  });

  test("several who had some of them are counted", async () => {
    open();
    fillIn();
    answers({ people: [result("dana", 1, 1), result("lee", 1, 1)] });
    await press(/^Give 2/);
    await waitFor(() =>
      expect(notes()).toEqual([
        "Given to 2 people.2 people already had some of them. Those stay as they were.",
      ]),
    );
  });

  test("when everybody had everything, the page stays and says so", async () => {
    open();
    fillIn();
    answers({ people: [result("dana", 0, 2), result("lee", 0, 2)] });
    await press(/^Give 2/);
    await waitFor(() =>
      expect(errors()).toEqual([
        "Nothing was given. They already have these tasks.",
      ]),
    );
    expect(heading()).toBe("Give tasks");
    pick(/^Lee/);
    expect(errors()).toEqual([]);
  });

  test("somebody who has left the page isn't taken back to Onboarding", async () => {
    open();
    fillIn();
    let finish = (_: unknown) => {};
    server.run = () => new Promise((resolve) => (finish = resolve));
    await press(/^Give 2/);
    expect(words(await button(/^Giving…$/))).toBe("Giving…");
    // What is on its way can't be changed any more.
    pick(/^Lee/);
    expect(tick(/^Lee/).checked).toBe(true);
    fireEvent.click(radio("Until a day"));
    expect(screen.queryByLabelText(/^Day/)).toBeNull();
    await enter(link("Onboarding"));
    await enter(await button(/^Leave/));
    await enter(link(/^Default lists/));
    await act(async () => finish({ people: [result("dana", 2)] }));
    expect(heading()).toBe("Default lists");
  });
});

describe("before it is sent", () => {
  test("what is missing is said at each part, and the first has the focus", async () => {
    open();
    await press(/^Give tasks$/);
    expect(errors()).toEqual([
      "Tick at least one person.",
      "Tick at least one task.",
      "Choose until a day or no date.",
    ]);
    expect(words(document.activeElement)).toBe("Tick at least one person.");
    pick(/^Lee/);
    await press(/^Give tasks$/);
    expect(words(document.activeElement)).toBe("Tick at least one task.");
    pick(/^Shop rules/);
    fireEvent.click(radio("Until a day"));
    expect(errors()).toEqual(["Choose a day."]);

    for (const [value, problem] of [
      ["", "Choose a day."],
      ["2026-12-31", "Choose today or a later day."],
      ["2028-01-02", "Choose a day within one year."],
    ]) {
      fireEvent.change(dayBox(), { target: { value } });
      await press(/^Give 1 task/);
      expect(main()).toContain(problem);
      expect(document.activeElement).toBe(dayBox());
    }
    expect(server.runs).toEqual([]);
  });

  test("the limits show while people and tasks are ticked", async () => {
    open({
      people: many(27),
      tasks: ["One", "Two", "Three", "Four", "Five"].map((one) => task(one)),
    });
    pick(/^Tick everybody shown \(27\)/);
    const tooMany = "You can give tasks to 25 people at once. Untick 2.";
    expect(errors()).toEqual([tooMany]);
    await press(/^Give tasks$/);
    expect(words(document.activeElement)).toBe(tooMany);
    pick(/^P0 /, /^P1 /);
    pick(/^One/, /^Two/, /^Three/, /^Four/);
    fireEvent.click(radio("No date"));
    expect(errors()).toEqual([]);
    pick(/^Five/);
    expect(errors()).toEqual([
      "That is 125 tasks for everybody together. You can give 100 at once. Untick some people or tasks.",
    ]);
    await press(/^Give 5 tasks to 25 people$/);
    expect(server.runs).toEqual([]);
  });

  test("leaving with something ticked asks first", async () => {
    open();
    pick(/^Lee/);
    await press(/^Cancel$/);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(heading()).toBe("Give tasks");
  });
});

describe("a refusal", () => {
  test.each([
    [
      "Lee Example: Shop rules is no longer in use. Untick it.",
      "Lee Example: Shop rules is no longer in use. Untick it.",
    ],
    [
      "Lee Example: Lee Example already signed a W-9. Untick it.",
      "Lee Example already signed a W-9. Untick it.",
    ],
  ])("%s keeps every tick", async (reason, shown) => {
    open();
    fillIn();
    answers(new ConvexError(reason));
    await press(/^Give 2/);
    await waitFor(() =>
      expect(errors()).toEqual([`Nobody was given anything.${shown}`]),
    );
    for (const name of [/^Dana/, /^Lee/, /^Shop rules/, /^Tool list/]) {
      expect(tick(name).checked).toBe(true);
    }
    expect(radio("No date")).toHaveProperty("checked", true);
  });

  test("a failure without an answer doesn't say that nobody got anything", async () => {
    open();
    fillIn();
    answers(new Error("No connection"));
    await press(/^Give 2/);
    await waitFor(() =>
      expect(errors()).toEqual([
        "Something went wrong. Try again. Whoever has a task already keeps it as it is.",
      ]),
    );
  });

  test("a video that isn't ready can be unticked there, and the rest is given", async () => {
    open();
    fillIn();
    const video = { taskId: "Tool list", title: "Tool list" };
    answers({
      people: [],
      // Once for each person.
      notReady: [
        { ...video, state: "waiting" },
        { ...video, state: "waiting" },
      ],
    });
    await press(/^Give 2/);
    await waitFor(() =>
      expect(errors()).toEqual([
        "Nobody was given anything yet.Tool list isn't ready yet. Untick it, or try again in a few minutes.Untick it",
      ]),
    );
    await press(/^Untick it$/);
    expect(errors()).toEqual([]);
    expect(tick(/^Tool list/).checked).toBe(false);
    expect(words(document.activeElement)).toBe("Give 1 task to 2 people");
  });

  test("a video that failed isn't worth another try", async () => {
    open();
    fillIn();
    answers({
      people: [],
      notReady: [{ taskId: "Tool list", title: "Tool list", state: "failed" }],
    });
    await press(/^Give 2/);
    await waitFor(() =>
      expect(errors()[0]).toContain(
        "Tool list couldn't be made ready. Untick it.",
      ),
    );
  });
});

describe("who and what can be chosen", () => {
  const group = (name: string) => screen.getByRole("group", { name });

  test("what can't be given says why", () => {
    const view = open({
      people: [
        person("Dana Example"),
        person("Lee Example", { workType: "contractor" }),
        person("Olive Example", { role: "owner" }),
      ],
      tasks: [
        task("Any video", { kind: "video", audience: null }),
        task("Late video", {
          kind: "video",
          audience: null,
          reason: "notReady",
        }),
        task("New video", {
          kind: "video",
          audience: null,
          reason: "videosOff",
        }),
        task("Invoices", {
          audience: "contractor",
          notFor: ["dana", "olive"] as never,
        }),
        task("Paid leave", {
          audience: "employee",
          notFor: ["lee", "olive"] as never,
        }),
        task("W-9", {
          kind: "taxform",
          audience: "contractor",
          reason: "w9Off",
        }),
      ],
    });
    server.reads["onboarding:tasks"] = [
      { taskId: "Any video", kind: "video", seconds: 180, edition: null },
    ];
    nowIs(view, {});
    const rows = (name: string) =>
      within(group(name))
        .getAllByRole<HTMLInputElement>("checkbox")
        .map(
          (at) =>
            `${at.disabled ? "no" : "yes"}: ${words(at.closest("label"))}`,
        );
    expect(rows("Videos")).toEqual([
      "yes: Any video Video, 3 minutes",
      "no: Late video Not ready yet",
      "no: New video Not turned on yet",
    ]);
    expect(rows("Documents")[2]).toBe("no: W-9 Not turned on yet");
    // Nobody is chosen who it doesn't fit.
    expect(rows("Documents")[0]).toMatch(/^yes: Invoices/);

    pick(/^Dana/);
    expect(rows("Documents").slice(0, 2)).toEqual([
      "no: Invoices For contractors only. Dana Example is on payroll.",
      expect.stringMatching(/^yes: Paid leave/),
    ]);
    pick(/^Dana/, /^Paid leave/, /^Lee/);
    // It was ticked before, so it can be taken off.
    expect(rows("Documents")[1]).toBe(
      "yes: Paid leave For people on payroll only. Lee Example is a contractor.",
    );
    pick(/^Olive/);
    expect(rows("Documents")[1]).toContain(
      "only. Not for Lee Example and Olive Example.",
    );
  });

  test("with more than ten people, a search and a group, which can be ticked as a whole", () => {
    open({ people: many(11) });
    const names = () =>
      within(group("People")).queryAllByRole("checkbox").length;
    expect(names()).toBe(11);
    fireEvent.change(screen.getByLabelText("Find a person"), {
      target: { value: "p10" },
    });
    expect(names()).toBe(1);
    fireEvent.change(screen.getByLabelText("Find a person"), {
      target: { value: "nobody" },
    });
    expect(main()).toContain("Nobody found.");
    fireEvent.change(screen.getByLabelText("Find a person"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "Manager, on payroll" },
    });
    pick(/^Tick everybody shown \(3\)/, /^Shop rules/);
    expect(
      screen.getByRole("button", { name: "Give 1 task to 3 people" }),
    ).toBeTruthy();
    pick(/^Tick everybody shown \(3\)/);
    expect(screen.getByRole("button", { name: "Give tasks" })).toBeTruthy();
    cleanup();

    open({ people: many(10) });
    expect(screen.queryByLabelText("Find a person")).toBeNull();
    expect(screen.queryByLabelText("Show")).toBeNull();
  });

  test("people who look the same show their email address", () => {
    const pat = (userId: string, email?: string) =>
      person("Pat Example", { userId: userId as Person["userId"], email });
    open({
      people: [
        pat("one", "pat.one@example.com"),
        pat("two", "pat.two@example.com"),
        person("Lee Example"),
      ],
    });
    const rows = within(group("People")).getAllByRole("checkbox");
    expect(rows.map((one) => words(one.closest("label")))).toEqual([
      "Pat Example Employee, on payroll pat.one@example.com",
      "Pat Example Employee, on payroll pat.two@example.com",
      "Lee Example Employee, on payroll",
    ]);
  });

  test("ticked people that the search hides are counted under the button", () => {
    open({ people: many(11) });
    const find = (value: string) =>
      fireEvent.change(screen.getByLabelText("Find a person"), {
        target: { value },
      });
    pick(/^P0 /, /^P1 /, /^P2 /);
    find("p2");
    // The button doesn't name anybody yet.
    expect(main()).not.toContain("your search");
    pick(/^Shop rules/);
    expect(main()).toContain("2 of them aren't shown by your search.");
    find("example");
    expect(main()).not.toContain("your search");
    pick(/^P1 /, /^P2 /);
    find("p2");
    expect(main()).toContain("1 of them isn't shown by your search.");
  });

  test("with more than ten tasks, a search", () => {
    const tasks = Array.from({ length: 11 }, (_, i) => task(`Task ${i}`));
    open({ tasks });
    fireEvent.change(screen.getByLabelText("Find a task"), {
      target: { value: "10" },
    });
    expect(within(group("Documents")).getAllByRole("checkbox")).toHaveLength(1);
    cleanup();
    open({ tasks: tasks.slice(1) });
    expect(screen.queryByLabelText("Find a task")).toBeNull();
  });

  test("somebody who is gone by now no longer counts", async () => {
    const view = open();
    fillIn();
    nowIs(view, offer({ people: [person("Dana Example")] }));
    answers({ people: [result("dana", 2)] });
    await press(/^Give 2 tasks to 1 person$/);
    expect(sent()).toMatchObject([{ userIds: ["dana"] }]);
  });

  test("documents to sign have their own way, which only who runs signing can open", async () => {
    open();
    expect(main()).toContain(
      "Documents people sign are given one at a time, by the owner.",
    );
    expect(screen.queryByRole("link", { name: "Open Documents" })).toBeNull();
    cleanup();
    as("onboarding.manage");
    Object.assign(server.reads["people:me"] as object, { runsSigning: true });
    server.reads["paperState:list"] = [];
    open();
    expect(main()).toContain(
      "Documents people sign are given one at a time, with your own password.",
    );
    await enter(link("Open Documents"));
    expect(heading()).toBe("Documents for signing");
  });

  test("people chosen on the way here show by name, and can be changed", async () => {
    // Only now: before the made-up server is there, it would get the real one.
    const { GiveTasks } = await import("./give-tasks");
    Object.assign(server.reads, offer());
    render(
      <GiveTasks
        token="the-token"
        me={{ id: "me", runsSigning: false }}
        back={{
          label: "Onboarding",
          to: { name: "onboarding" },
          onOpen: () => {},
        }}
        onOpenPapers={() => {}}
        onGiven={() => {}}
        start={["lee"]}
      />,
    );
    expect(screen.getAllByRole("listitem").map(words)).toEqual([
      "Lee Example Employee, contractor",
    ]);
    pick(/^Shop rules/);
    expect(
      screen.getByRole("button", { name: "Give 1 task to 1 person" }),
    ).toBeTruthy();
    await press(/^Change people$/);
    expect(words(document.activeElement)).toBe("People");
    expect(tick(/^Lee/).checked).toBe(true);
    expect(tick(/^Dana/).checked).toBe(false);
  });
});
