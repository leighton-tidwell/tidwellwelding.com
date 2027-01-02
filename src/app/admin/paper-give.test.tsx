import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  alerts,
  box,
  button,
  day,
  each,
  enter,
  field,
  goBack,
  type Holder,
  heading,
  holder,
  link,
  main,
  notes,
  nowIs,
  type Paper,
  page,
  paper,
  person,
  press,
  refused,
  row,
  run,
  SHA,
  server,
  show,
  signs,
  words,
} from "./paper-test-setup";

const PUBLISHED = "Published. Nobody has it yet.";

describe("giving", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(day(6));
    account({});
  });
  const account = (fields: Record<string, unknown>) => {
    server.reads["paperGiving:person"] = {
      ...{ name: "Sam Example", email: "sam.two@example.com" },
      ...{ createdAt: Date.UTC(2026, 10, 3, 18) },
      ...{ invitedBy: { name: "Robin Example" }, ...fields },
    };
  };
  const select = () => screen.getByLabelText<HTMLSelectElement>(/^Person/);
  const pick = (email = "sam.two@example.com") =>
    userEvent.selectOptions(select(), email);
  const open = (fields: Partial<Paper> = {}) =>
    page({ sha256: SHA, ...fields });
  /** Closed, so it can be given again. */
  const over = (fields: Partial<Paper> = {}, of: Partial<Holder> = {}) =>
    paper({
      sha256: SHA,
      mayGive: true,
      holder: run({
        ...{ userId: "user-1" as Holder["userId"], state: "closed" },
        ...{ closed: { by: "Robin Example", at: day(8) }, mayClose: false },
        ...of,
      }),
      ...fields,
    });
  const again = () => page(over());
  const ask = async (fields: Partial<Paper> = {}) => {
    const view = open(fields);
    await pick();
    await press(/^Give to someone$/);
    await screen.findByRole("dialog");
    return view;
  };
  const send = async (yes = "Give it") => {
    await userEvent.type(field(), "my-own-password");
    await enter(within(box()).getByRole("button", { name: yes }));
  };
  const given = () =>
    server.runs.filter(([name]) => name === "paperGiving:give");
  const nowHas = (fields: Partial<Holder> = {}) =>
    paper({
      sha256: SHA,
      holder: run({
        ...{
          name: "Sam Example",
          userId: "sam.two@example.com" as Holder["userId"],
        },
        ...fields,
      }),
    });

  test("tells two people of the same name apart, before and in the question", async () => {
    await ask();
    expect(
      within(select())
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "Pick a person",
      "Alex Example (alex@example.com)",
      "Sam Example (sam.one@example.com)",
      "Sam Example (sam.two@example.com)",
    ]);
    expect(server.asked).toContainEqual([
      "paperGiving:person",
      { token: "the-token", userId: "sam.two@example.com" },
    ]);
    expect(words(box())).toContain(
      "Give it to Sam Example?Sam Examplesam.two@example.comAccount made: Nov 3, 2026, 2 months agoInvited by: Robin Example",
    );
    expect(document.activeElement).toBe(box().querySelector("h2"));
    expect(words(box())).not.toContain("This account is new");
  });

  test.each([
    [13, 0, "notKnown", true],
    // Late that evening, so not yet 14 times 24 hours.
    [14, 10, "commandLine", false],
  ])(
    "an account of %s days, made %s hours later in the day, inviter %s: warned about it is %s",
    async (days, hours, invitedBy, warned) => {
      const createdAt = day(6 - days) + hours * 60 * 60 * 1000;
      account({ createdAt, invitedBy });
      await ask();
      expect(words(box())).toContain(`${days} days agoInvited by: Not known`);
      expect(words(box())?.includes("This account is new")).toBe(warned);
    },
  );

  test("nobody picked: leads to the list and asks nothing", async () => {
    open();
    await press(/^Give to someone$/);
    expect(main()).toContain("Pick a person.");
    expect(document.activeElement).toBe(select());
    expect(screen.queryByRole("dialog")).toBeNull();
    await pick();
    expect(main()).not.toContain("Pick a person.");
  });

  test("an owner outside signing gives it to themselves and sees the news", async () => {
    signs(false);
    server.reads["paperGiving:people"] = [
      { ...person("Sam Example", "sam.two@example.com"), you: true },
    ];
    const view = await ask({ runsSigning: "no" });
    expect(select().selectedOptions[0]?.textContent).toBe(
      "Sam Example (you) (sam.two@example.com)",
    );
    server.run = async () => {
      nowIs(view, {
        "paperState:document": { ...nowHas(), runsSigning: "no" },
      });
      return { result: "given" };
    };
    await send();
    await screen.findByText("Sam Example has it now.");
  });

  test("gives it to that person with the password, and says so", async () => {
    const view = await ask();
    server.run = async () => {
      // This often comes before the answer.
      nowIs(view, { "paperState:document": nowHas() });
      return { result: "given" };
    };
    await send();
    await waitFor(() =>
      expect(words(document.activeElement)).toBe(
        "Sam Example has it now.It shows under their tasks.",
      ),
    );
    expect(document.activeElement?.getAttribute("role")).toBe("status");
    expect(given()).toEqual([
      [
        "paperGiving:give",
        {
          ...{ token: "the-token", userId: "sam.two@example.com" },
          ...{ taskId: "paper-1", password: "my-own-password" },
        },
      ],
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(main()).toContain("Who has it");
    expect(main()).not.toContain("Look at both files");
    expect(main()).toContain("You can give it to someone else too.");
    expect(select().value).toBe("");
    const says = () => main()?.includes("Sam Example has it now.");
    nowIs(view, {
      "paperState:document": { ...nowHas(), withdrawnAt: day(7) },
    });
    expect(says()).toBe(false);
    nowIs(view, { "paperState:document": nowHas() });
    expect(says()).toBe(true);
    // Closed since then, and given by the other account.
    const assignmentId = "assignment-2" as Holder["assignmentId"];
    nowIs(view, { "paperState:document": nowHas({ assignmentId }) });
    expect(says()).toBe(false);
  });

  test("a wrong password is asked for again, and Go back keeps the pick", async () => {
    await ask();
    server.run = async () => ({ result: "wrong" });
    await send();
    await waitFor(() =>
      expect(words(box())).toContain("That password is not right. Try again."),
    );
    await enter(within(box()).getByRole("button", { name: "Go back" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(words(document.activeElement)).toBe("Give to someone");
    expect(select().value).toBe("sam.two@example.com");
  });

  test("no answer: only that is left, until they look again", async () => {
    await ask();
    server.run = async () => {
      throw new Error("offline");
    };
    await send();
    await waitFor(() =>
      expect(alerts()).toEqual([
        "We didn't get an answer.We can't tell if they got it. Look again before you do anything else.",
      ]),
    );
    expect(main()).not.toContain("Look at both files");
    expect(screen.queryByLabelText(/^Person/)).toBeNull();
    await press(/^Look again$/);
    expect(words(document.activeElement)).toBe("Example paper");
    expect(select()).toBeTruthy();
    expect(main()).toContain("Look at both files");
  });

  test("a refusal takes the place of the form until something changes", async () => {
    const view = await ask();
    server.run = async () => {
      throw new ConvexError("Example paper can't be given right now.");
    };
    await send();
    await waitFor(() =>
      expect(alerts()).toEqual(["Example paper can't be given right now."]),
    );
    expect(document.activeElement).toBe(screen.getByRole("alert"));
    expect(screen.queryByLabelText(/^Person/)).toBeNull();
    expect(main()).toContain("Look at both files");
    nowIs(view, { "paperState:document": paper({ sha256: SHA }) });
    expect(alerts()).toEqual([]);
    expect(select().value).toBe("sam.two@example.com");
    await press(/^Give to someone$/);
    await screen.findByRole("dialog");
    await send();
    await waitFor(() => expect(alerts()).toHaveLength(1));
    const { "paperGiving:people": people } = server.reads;
    nowIs(view, { "paperGiving:people": [...(people as unknown[])] });
    expect(alerts()).toEqual([]);
  });

  test("a refusal that comes after the change it is about leaves the list there", async () => {
    const view = await ask();
    const said = "Example paper is already open for this person.";
    server.run = async () => {
      nowIs(view, {
        "paperState:document": nowHas(),
        "paperGiving:people": [
          person("Alex Example", "alex@example.com"),
          person("Sam Example", "sam.two@example.com", "hasIt"),
        ],
      });
      throw new ConvexError(said);
    };
    await send();
    await waitFor(() => expect(alerts()).toEqual([said]));
    expect(select().value).toBe("");
    await pick("alex@example.com");
    expect(alerts()).toEqual([]);
  });

  test("a refusal that comes after only the document changed leaves the list there", async () => {
    const view = await ask();
    const said = "Example paper can't be given right now.";
    server.run = async () => {
      nowIs(view, { "paperState:document": paper({ sha256: SHA }) });
      throw new ConvexError(said);
    };
    await send();
    await waitFor(() => expect(alerts()).toEqual([said]));
    expect(select().value).toBe("sam.two@example.com");
  });

  test.each([
    ["nobody can get it", []],
    [
      "everybody has it",
      [person("Sam Example", "sam.two@example.com", "hasIt")],
    ],
  ])("a refusal that comes once %s is still shown", async (_, people) => {
    const view = await ask();
    const said = "Example paper is already open for this person.";
    server.run = async () => {
      nowIs(view, {
        "paperState:document": nowHas(),
        "paperGiving:people": people,
      });
      throw new ConvexError(said);
    };
    await send();
    await waitFor(() => expect(alerts()).toEqual([said]));
    expect(document.activeElement).toBe(screen.getByRole("alert"));
    expect(main()).toContain("It can only go to an active account");
  });

  const LOST =
    "This person can't get it now. Their account or work type has changed. Pick again.";
  test("somebody who can't get it any more has to be picked again", async () => {
    server.reads["paperGiving:person"] = new ConvexError("Not that one.");
    open();
    await pick();
    await press(/^Give to someone$/);
    await waitFor(() => expect(alerts()).toEqual([LOST]));
    expect(select().value).toBe("");
    expect(screen.queryByRole("dialog")).toBeNull();
    account({});
    await pick();
    expect(alerts()).toEqual([]);
    await press(/^Give to someone$/);
    await screen.findByRole("dialog");
  });

  test("the question goes away when they had it and it was closed by now", async () => {
    const view = await ask();
    nowIs(view, {
      "paperGiving:people": [
        person("Sam Example", "sam.two@example.com", "closed"),
      ],
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(given()).toEqual([]);
  });

  test("the question goes away when they can't get it any more", async () => {
    const view = await ask();
    nowIs(view, {
      "paperGiving:people": [person("Alex Example", "alex@example.com")],
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alerts()).toEqual([LOST]);
    expect(select().value).toBe("");
    expect(given()).toEqual([]);
  });

  test("the question comes and stays while the list of people is fetched again", async () => {
    const { "paperGiving:people": people, "paperGiving:person": known } =
      server.reads;
    let answer = () => {};
    server.reads["paperGiving:person"] = new Promise((done) => {
      answer = () => done(known);
    });
    const view = open();
    await pick();
    await press(/^Give to someone$/);
    nowIs(view, { "paperGiving:people": undefined });
    await act(async () => answer());
    expect(words(box())).toContain("Give it to Sam Example?");
    nowIs(view, { "paperGiving:people": [...(people as unknown[])] });
    expect(words(box())).toContain("Give it to Sam Example?");
    expect(select().value).toBe("sam.two@example.com");
  });

  test("the details can't be had: the pick stays, to try again", async () => {
    server.reads["paperGiving:person"] = new Error("offline");
    open();
    await pick();
    await press(/^Give to someone$/);
    await waitFor(() =>
      expect(alerts()).toEqual([
        "We couldn't get the details of their account. Try again.",
      ]),
    );
    expect(select().value).toBe("sam.two@example.com");
    account({});
    await press(/^Give to someone$/);
    await screen.findByRole("dialog");
    expect(alerts()).toEqual([]);
  });

  test("nobody asks over another screen after they left", async () => {
    server.reads["paperState:list"] = [row()];
    open();
    await pick();
    let answer: (person: unknown) => void = () => {};
    server.reads["paperGiving:person"] = new Promise((done) => {
      answer = done;
    });
    await press(/^Give to someone$/);
    await enter(link("Documents"));
    await act(async () =>
      answer({ name: "Sam Example", email: "a@b.example" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test.each([
    ["no answer comes", new Error("offline"), true],
    ["it is refused", new ConvexError("Not that one."), true],
    ["they got it", null, false],
  ])(
    "back at the list before the answer, and %s",
    async (_what, fault, told) => {
      server.reads["paperState:list"] = [row()];
      server.reads["paperState:document"] = paper({ sha256: SHA });
      show("?screen=papers");
      await enter(link(/^Example paper/));
      await pick();
      await press(/^Give to someone$/);
      await screen.findByRole("dialog");
      let answer = () => {};
      server.run = () =>
        new Promise((resolve, reject) => {
          answer = () => (fault ? reject(fault) : resolve({ result: "given" }));
        });
      await send();
      await goBack();
      await act(async () => answer());
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const notice = screen.queryByRole("alertdialog");
      expect(Boolean(notice)).toBe(told);
      if (notice) {
        expect(words(notice)).toContain(
          "“Give it” may not have gone through. Open it again to check.",
        );
        await enter(within(notice).getByRole("button", { name: "OK" }));
      }
      expect(heading()).toBe("Documents");
    },
  );

  test.each([
    ["they got it", null],
    ["no answer comes", new Error("offline")],
  ])(
    "their session ends while it is on its way, and then %s: the next person sees nothing of it",
    async (_what, fault) => {
      const view = await ask();
      let answer = () => {};
      server.run = () =>
        new Promise((resolve, reject) => {
          answer = () => (fault ? reject(fault) : resolve({ result: "given" }));
        });
      await send();
      nowIs(view, { "people:me": null });
      const signIn = await screen.findByRole("heading", { name: "Shop admin" });
      await act(async () => answer());
      expect(given()).toHaveLength(1);
      expect(screen.queryByText(/has it now/)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(signIn).toBeVisible();
    },
  );

  test("nobody to pick leads to the people", async () => {
    server.reads["paperGiving:people"] = [];
    open();
    expect(notes()).toEqual([
      PUBLISHED,
      "Nobody can get it yetIt can only go to an active account that's marked as a contractor. You set the work type in People.",
    ]);
    expect(screen.queryByLabelText(/^Person/)).toBeNull();
    await enter(link("People"));
    expect(heading()).toBe("People");
  });

  test("while it can't be given to anyone, it says whom to ask and gets no list", () => {
    open({ mayGive: false, mayGiveAnyone: false });
    expect(notes()).toEqual([
      PUBLISHED,
      "It can't be given right nowAsk whoever looks after the site.",
    ]);
    expect(main()).toContain("Look at both files");
    expect(JSON.stringify(server.asked)).not.toContain("paperGiving:people");
  });

  test("the list can't be had: the files stay, and it can be tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { "paperGiving:people": people } = server.reads;
    server.reads["paperGiving:people"] = new Error("offline");
    open();
    expect(alerts()).toEqual(["We couldn't get the list of people."]);
    expect(main()).toContain("Look at both files");
    server.reads["paperGiving:people"] = people;
    await press(/^Look again$/);
    expect(select()).toBeTruthy();
  });

  test("again after closing, with what happens to the closed one", async () => {
    account({ name: "Pat Example", email: "pat@example.com" });
    const view = again();
    expect(main()).toContain("You can give it to Pat Example again.");
    await press(/^Give again$/);
    await screen.findByRole("dialog");
    expect(words(box())).toMatch(
      /^Give it to Pat Example again\?Pat Examplepat@example.com.*They get a new task for “Example paper” and can sign it\. The closed one stays on record\./,
    );
    server.run = async () => {
      nowIs(view, {
        "paperState:document": nowHas({
          name: "Pat Example",
          userId: "user-1" as Holder["userId"],
        }),
      });
      return { result: "given" };
    };
    await send("Give again");
    await waitFor(() =>
      expect(words(document.activeElement)).toBe(
        "Pat Example has it now.It shows under their tasks.",
      ),
    );
    expect(given()).toEqual([
      ["paperGiving:give", expect.objectContaining({ userId: "user-1" })],
    ]);
  });

  test.each<[string, Partial<Paper>, Partial<Holder>, string[]]>([
    [
      "the server would say no",
      { mayGive: false },
      {},
      ["It can't be given again nowAsk whoever looks after the site."],
    ],
    [
      "they no longer fit",
      { mayGive: false },
      { problem: "noLongerFits" },
      [
        "It can't be given again nowPat Example needs an active account and the work type Contractor.",
      ],
    ],
    [
      "they said no, for the second account",
      { mayGive: false },
      { ...refused(false), otherDecides: true },
      [],
    ],
    ["it was withdrawn", { mayGive: false, withdrawnAt: day(9) }, {}, []],
  ])("not again while %s", async (_, fields, of, texts) => {
    const view = again();
    await button(/^Give again$/);
    nowIs(view, { "paperState:document": over(fields, of) });
    expect(screen.queryByRole("button", { name: "Give again" })).toBeNull();
    expect(notes().filter((note) => !note?.startsWith("Withdrawn"))).toEqual(
      texts,
    );
  });

  test("again: a no about their account goes away once something changed", async () => {
    const view = again();
    server.reads["paperGiving:person"] = new ConvexError("Not that one.");
    await press(/^Give again$/);
    await waitFor(() => expect(alerts()).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Give again" })).toBeNull();
    nowIs(view, { "paperState:document": over({}, {}) });
    await button(/^Give again$/);
    expect(alerts()).toEqual([]);
  });

  test("again without an answer: it says so instead of offering it", async () => {
    again();
    await press(/^Give again$/);
    await screen.findByRole("dialog");
    server.run = async () => {
      throw new Error("offline");
    };
    await send("Give again");
    await waitFor(() =>
      expect(alerts().join()).toContain("We can't tell if they got it."),
    );
    expect(screen.queryByRole("button", { name: "Give again" })).toBeNull();
    await press(/^Look again$/);
    await button(/^Give again$/);
  });

  const stopped = {
    active: false,
    stopped: { by: "Sam Example", at: day(8) },
  };
  test("one that nobody has can't be given while it is not in use", async () => {
    const view = page({ ...stopped, mayGive: false });
    expect(main()).not.toContain("Give to someone");
    nowIs(view, { "paperState:document": paper() });
    await button(/^Give to someone$/);
  });

  const first =
    "This document is no longer in use. Bring it back first to give it again.";
  const closed = { state: "closed", userId: "pat" as never } as const;
  test.each<[string, Partial<Paper>, boolean]>([
    ["who could give it again", { holder: run(closed) }, true],
    [
      "others",
      { runsSigning: "no", holder: holder({ state: "closed" }) },
      false,
    ],
    [
      "who can't after a refusal",
      { holder: run({ ...closed, otherDecides: true }) },
      false,
    ],
    [
      "whose own it was",
      { holder: run({ state: "closed", userId: undefined }) },
      false,
    ],
    ["a replaced one", { change: null, holder: run(closed) }, false],
  ])("closed and not in use, for %s", async (_, fields, says) => {
    const view = again();
    await button(/^Give again$/);
    nowIs(view, { "paperState:document": paper({ ...stopped, ...fields }) });
    expect(screen.queryByRole("button", { name: "Give again" })).toBeNull();
    expect(main()?.includes(first)).toBe(says);
  });

  describe("more than one person", () => {
    const pat = run({ userId: "pat" as Holder["userId"] });
    const sam = run({
      ...{ assignmentId: "assignment-2" as Holder["assignmentId"] },
      ...{ userId: "sam" as Holder["userId"], name: "Sam Sample" },
      ...{ state: "closed", mayClose: false },
      closed: { by: "Robin Example", at: day(8) },
    });
    const holders = [each(pat), each(sam, { mayGive: true })];

    test("the list shows who has it already, but they can't be picked", async () => {
      server.reads["paperGiving:people"] = [
        person("Pat Example", "pat@example.com", "hasIt"),
        person("Sam Sample", "sam@example.com", "closed"),
        person("Alex Example", "alex@example.com"),
      ];
      open({ holders });
      expect(main()).toContain("You can give it to someone else too.");
      const has = within(select()).getByRole<HTMLOptionElement>("option", {
        name: "Pat Example (pat@example.com) · Has it already",
      });
      expect(has.disabled).toBe(true);
      expect(within(select()).getAllByText(/Has it already/)).toHaveLength(1);
    });

    test("somebody whose task was closed is asked about as again", async () => {
      server.reads["paperGiving:people"] = [
        person("Sam Sample", "sam@example.com", "closed"),
      ];
      account({ name: "Sam Sample" });
      open({ holders });
      await pick("sam@example.com");
      await press(/^Give to someone$/);
      await screen.findByRole("dialog");
      expect(words(box())).toMatch(
        /^Give it to Sam Sample again\?.*The closed one stays on record\./,
      );
    });

    test("when everybody has it, there is nobody to pick", () => {
      server.reads["paperGiving:people"] = [
        person("Pat Example", "pat@example.com", "hasIt"),
      ];
      open({ holders: [each(pat)] });
      expect(main()).toContain(
        "Give to someoneIt can only go to an active account that's marked as a contractor. You set the work type in People.",
      );
      expect(main()).not.toContain("You can give it to someone else too.");
      expect(screen.queryByLabelText(/^Person/)).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Give to someone" }),
      ).toBeNull();
    });

    test.each([
      [0, 1],
      [1, 0],
    ])(
      "two of the same name pressed one after the other: asks about the second, when answer %s comes first",
      async (...order) => {
        const two = ["one", "two"].map((id) =>
          each(
            {
              ...sam,
              assignmentId: id as Holder["assignmentId"],
              userId: id as Holder["userId"],
            },
            { mayGive: true },
          ),
        );
        open({ holders: two });
        const answers: (() => void)[] = [];
        for (const [at, again] of screen
          .getAllByRole("button", { name: "Give again" })
          .entries()) {
          server.reads["paperGiving:person"] = new Promise((done) => {
            answers[at] = () =>
              done({
                ...{ name: "Sam Sample", email: `${at}@example.com` },
                ...{ createdAt: day(1), invitedBy: "notKnown" },
              });
          });
          await enter(again);
        }
        for (const at of order) await act(async () => answers[at]?.());
        expect(words(box())).toContain("1@example.com");
        await send("Give again");
        expect(given()).toEqual([
          ["paperGiving:give", expect.objectContaining({ userId: "two" })],
        ]);
      },
    );

    test("only the one whose task was closed gets it again", async () => {
      account({ name: "Sam Sample" });
      const view = open({ holders });
      expect(main()).toContain("You can give it to Sam Sample again.");
      const again = { name: "Give again" };
      expect(screen.getAllByRole("button", again)).toEqual([
        screen.getByRole("button", { ...again, description: "Sam Sample" }),
      ]);
      await press(/^Give again$/);
      await screen.findByRole("dialog");
      // Their turn is over, while the other one's task can be given again.
      nowIs(view, {
        "paperState:document": paper({
          holders: [
            each({ ...pat, state: "closed" }, { mayGive: true }),
            each(sam),
          ],
        }),
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(given()).toEqual([]);
    });
  });
});
