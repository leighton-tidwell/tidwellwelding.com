import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NO_SAMPLE, WRONG_FILE } from "../../../convex/lib/paperAnswers";
import {
  as,
  blobs,
  button,
  type Draft,
  day,
  draft,
  type Each,
  each,
  enter,
  files,
  type Holder,
  heading,
  holder,
  link,
  list,
  looked,
  main,
  notes,
  nowIs,
  openTabs,
  type Paper,
  page,
  paper,
  press,
  refused,
  row,
  run,
  SHA,
  server,
  show,
  signed,
  signs,
  tab,
  waiting,
  words,
} from "./paper-test-setup";

describe("the ways in", () => {
  test.each([
    ["?screen=task-list", /^Documents/],
    ["?screen=settings", /^Documents/],
    ["?screen=onboarding", /^Documents/],
  ])(
    "from %s, and back to Onboarding, also after a document",
    async (from, way) => {
      server.reads["onboarding:usualLists"] = [];
      server.reads["paperState:list"] = [row()];
      server.reads["paperState:document"] = paper();
      show(from);
      await enter(link(way));
      expect(heading()).toBe("Documents");
      await enter(link(/^Example paper/));
      expect(heading()).toBe("Example paper");
      await enter(link("Documents"));
      await waitFor(() => expect(heading()).toBe("Documents"));
      await enter(link("Onboarding"));
      await waitFor(() => expect(heading()).toBe("Onboarding"));
    },
  );

  test("they and the videos open without People, and someone's task doesn't", () => {
    as("onboarding.manage", "settings.shop");
    list();
    expect(heading()).toBe("Documents");
    expect(link("Onboarding")).toBeTruthy();
    cleanup();
    show("?screen=task-list");
    expect(heading()).toBe("Videos");
    expect(link("Onboarding")).toBeTruthy();
    cleanup();
    show("?screen=person-task&id=a1&person=eli");
    expect(heading()).toBe("Onboarding");
  });

  test("without the permission there is no way in, and nothing is asked for", () => {
    show("?screen=settings");
    expect(link(/^Documents/)).toBeTruthy();
    cleanup();
    server.asked = [];
    as("users.read", "settings.shop");
    show("?screen=settings");
    expect(heading()).toBe("Settings");
    expect(screen.queryByText(/^Documents/)).toBeNull();
    for (const search of ["?screen=papers", "?screen=paper&id=paper-1"]) {
      cleanup();
      show(search);
      expect(heading()).not.toMatch(/Documents|can't be shown/);
    }
    expect(JSON.stringify(server.asked)).not.toMatch(
      /paperState:|signedCopyOpens:/,
    );
  });
});

describe("the list", () => {
  const W9 = "W-9Built into this site · Contractors onlyNot turned on yet";

  test("each document with who has it", () => {
    const pat = { name: "Pat Example" };
    list(
      row({ title: "New" }),
      row({ title: "Open", holder: { ...pat, state: "toDo" } }),
      row({ title: "Agreed", holder: { ...pat, state: "signed" } }),
      row({
        ...{ title: "Received", act: "received" },
        holder: { ...pat, state: "signed" },
      }),
      row({ title: "Closed", holder: { ...pat, state: "closed" } }),
      row({
        ...{ title: "Stopped", active: false },
        holder: { ...pat, state: "toDo" },
      }),
      row({ title: "Never used", active: false }),
    );
    const made = "Edition 1.0, Jan 2, 2027 · Published Jan 5, 2027";
    const rows = [...document.querySelectorAll("main .admin-row")].map(words);
    expect(rows).toEqual([
      `New${made}Nobody has it yet`,
      `Open${made}Pat Example: To do`,
      `Agreed${made}Pat Example: Agreed and signed here`,
      `Received${made}Pat Example: Received here`,
      `Closed${made}Pat Example: Closed`,
      `Stopped${made}No longer in use · Pat Example: To do`,
      `Never used${made}No longer in use`,
      W9,
    ]);
    expect(document.querySelectorAll(".lucide-info")).toHaveLength(2);
  });

  test("a withdrawn one says so first, also when it is no longer in use", () => {
    const withdrawn = true;
    const pat = { name: "Pat Example" };
    list(
      row({ title: "Nobody", withdrawn }),
      row({ title: "Open", withdrawn, holder: { ...pat, state: "toDo" } }),
      row({
        ...{ title: "Both", withdrawn, active: false },
        holder: { ...pat, state: "signed" },
      }),
    );
    const states = [...document.querySelectorAll("main .ob-state")];
    expect(states.map(words)).toEqual([
      "Withdrawn",
      "Withdrawn · Pat Example: To do",
      "Withdrawn · Pat Example: Agreed and signed here",
      "Not turned on yet",
    ]);
    for (const state of states.slice(0, 3)) {
      expect(state.querySelector(".lucide-circle-slash-2")).toBeTruthy();
    }
  });

  test("says when nothing is published, but not while it loads", () => {
    show("?screen=papers");
    expect(heading()).toBe("Documents");
    expect(main()).not.toContain("Nothing is published yet");
    cleanup();
    list();
    expect(main()).toContain(
      `Nothing is published yetA document shows here once the owner publishes it.${W9}`,
    );
    // There is nothing to open.
    expect(screen.queryByRole("link", { name: /W-9/ })).toBeNull();
    cleanup();
    signs(true);
    list();
    expect(main()).toContain(
      `Nothing is published yetAdd a PDF, look at it, then publish it.${W9}`,
    );
  });
});

describe("one document", () => {
  test("says what it is and who published it", () => {
    page();
    expect(main()).toContain(
      "Edition 1.0, Jan 2, 2027 · Published Jan 5, 2027 by Robin Example",
    );
    expect(notes()).toEqual(["Published. Nobody has it yet."]);
    expect(main()).toContain("Who can get itContractors only");
    expect(main()).toContain("I agree to the example.");
    expect(screen.queryByText("Who has it")).toBeNull();
  });

  test("an unknown one can't be shown", () => {
    page(null);
    expect(heading()).toBe("This document can't be shown");
  });

  test("nobody has it: other accounts read who can give it", () => {
    page({ runsSigning: "no", mayGiveAnyone: false });
    expect(JSON.stringify(server.asked)).not.toContain("paperGiving:people");
    expect(main()).toContain(
      "Nobody has it yet. Only an owner or developer can give it to someone.",
    );
    cleanup();
    page({ runsSigning: "nobody", mayGive: false, mayGiveAnyone: false });
    expect(notes()).toEqual([
      "Published. Nobody has it yet.",
      expect.stringMatching(/^Nobody can give this right now.*looks after/),
    ]);
  });

  test("when giving is unavailable, a giver outside signing sees why there is no list once", () => {
    as("onboarding.manage", "onboarding.give.anyone");
    for (const runsSigning of ["no", "nobody"] as const) {
      page({ runsSigning, mayGive: false, mayGiveAnyone: false });
      expect(notes()).toEqual([
        "Published. Nobody has it yet.",
        "It can't be given right nowAsk whoever looks after the site.",
      ]);
      expect(main()).not.toContain("Only an owner or developer");
      cleanup();
    }
  });

  const now = day(8);
  const stop = { active: false, stopped: { by: "Robin Example", at: day(8) } };
  const gone = "Nobody can get it or sign it any more.";
  const old = "It can't be given to anyone new. Nothing was deleted.";
  test.each<[string, Partial<Paper>, string]>([
    [
      "withdrawn, never given",
      { withdrawnAt: now },
      `${gone} Nobody ever had it.`,
    ],
    [
      "withdrawn, signed",
      { withdrawnAt: now, holder: signed() },
      `${gone} The signed copy stays.`,
    ],
    [
      "withdrawn, open, for the two accounts",
      { withdrawnAt: now, holder: run() },
      "Nobody can sign it any more. Pat Example still has an open task. Close it, so that it doesn't wait for them.",
    ],
    [
      "withdrawn, open, for others",
      { withdrawnAt: now, holder: holder() },
      "Nobody can sign it any more. Pat Example still has an open task.",
    ],
    [
      "not in use, open, for the two accounts",
      { ...stop, holder: run() },
      `Stopped by Robin Example, Jan 8, 2027.${old} Pat Example can still sign it. To stop that, close the task.`,
    ],
    [
      "not in use, open, for the one of the two who can't close it",
      { ...stop, holder: run({ mayClose: false }) },
      `${old} Pat Example can still sign it. To stop that, ask the other account that runs signing.`,
    ],
    [
      "not in use, open, for others",
      { ...stop, runsSigning: "no", holder: holder() },
      `${old} Pat Example can still sign it. To stop that, ask the owner.`,
    ],
    [
      "not in use, signed",
      { ...stop, holder: signed() },
      `${old} Signed copies stay and still open.`,
    ],
    [
      "not in use, by an account that is gone",
      { active: false, stopped: { by: null, at: day(8) } },
      `Stopped by someone, Jan 8, 2027.${old}`,
    ],
    [
      "the account is off",
      { holder: run({ problem: "accountOff" }) },
      "This account isn't activePat Example can't sign in now, so they can't sign it. You can still close the task.",
    ],
    [
      "it no longer fits, for others",
      { holder: holder({ problem: "noLongerFits" }) },
      "No longer fitsTheir role or work type has changed, so Pat Example can't sign it.",
    ],
    [
      "it has to be approved again",
      { holder: run({ problem: "approveAgain" }) },
      "It has to be approved againThe words for signing electronically have changed since it was approved, so Pat Example can't sign it. You can still close the task.",
    ],
    [
      "not in use, open, and it has to be approved again",
      { ...stop, holder: holder({ problem: "approveAgain" }) },
      "It has to be approved againThe words for signing electronically have changed since it was approved, so Pat Example can't sign it.",
    ],
  ])("%s", (_, fields, note) => {
    page(fields);
    // What is wrong with the document or its person is said last, or alone.
    expect(notes().at(-1)?.slice(-note.length)).toBe(note);
  });

  test("withdrawn and no longer in use: only the note that it was withdrawn", () => {
    page({ ...stop, withdrawnAt: now, holder: signed() });
    expect(notes()).toEqual([
      `Withdrawn on Jan 8, 2027${gone} The signed copy stays.`,
    ]);
  });
});

describe("who has it", () => {
  const card = () =>
    words(screen.getByText("Who has it").closest("section"))?.replace(
      "Who has it",
      "",
    );
  const given = "Given Jan 6, 2027, 12:00 PM";
  const email = "PersonPat Examplepat@example.com ";
  const second = { mayClose: false, otherDecides: true } as const;
  const refusedState = { copy: null, ...refused(false, "refused") };
  test.each<[string, Partial<Paper>, string]>([
    [
      "open",
      { holder: run() },
      `${email}To do${given}Pat Example gets it under their tasks.`,
    ],
    [
      "open, but the document is no longer in use",
      { active: false, holder: run() },
      `${email}To do${given}`,
    ],
    [
      "open, with an account that is off",
      { holder: run({ problem: "accountOff" }) },
      `This account isn't activePat Example can't sign in now, so they can't sign it. You can still close the task.${email}To do${given}`,
    ],
    [
      "open, for others",
      { holder: holder() },
      `PersonPat Example To do${given}`,
    ],
    [
      "said no, for the owner account",
      {
        holder: run({
          ...refused(false),
          message: {
            messageId: "message-1" as never,
            ...{ text: "Not this one.", textRemoved: false },
            ...{ at: day(7), handled: null },
          },
        }),
      },
      `${email}Said they don't want to sign${given} · Told us Jan 7, 2027, 12:00 PMWhat they told you“I don't want to sign”“Not this one.”Jan 7, 2027, 12:00 PMPat Example can still sign it here. Only you can close this task or give it again.`,
    ],
    [
      "said no, for the second account",
      { holder: run({ ...refused(false), ...second }) },
      `${email}Said they don't want to sign${given} · Told us Jan 7, 2027, 12:00 PMPat Example said they don't want to sign it, so the other account that runs signing decides what happens next.`,
    ],
    [
      "refused, for the second account",
      { holder: run({ ...refusedState, ...second }) },
      `${email}Refused to sign${given}Pat Example refused to sign it, so the other account that runs signing decides what happens next.`,
    ],
    [
      "said no before it was given again",
      { holder: run(refused(true)) },
      `${email}To do${given} · Said no earlier, Jan 7, 2027Pat Example can sign it here. Only you can close this task or give it again.`,
    ],
    [
      "closed after a no, for the second account",
      {
        holder: run({
          ...{ state: "closed", reason: "Not needed.", ...second },
          closed: { by: "Robin Example", at: day(8) },
          ...refused(false),
        }),
      },
      `${email}Closed by Robin Example, Jan 8, 2027, 12:00 PM Reason: Not needed.Said no earlier, Jan 7, 2027Pat Example said before that they don't want to sign it, so the other account that runs signing decides what happens next.`,
    ],
    [
      "closed after a refusal, for the second account",
      {
        holder: run({
          ...{ ...refusedState, state: "closed", ...second },
          ...{ closed: { by: "Robin Example", at: day(8) }, reason: "Wrong." },
        }),
      },
      `${email}Closed by Robin Example, Jan 8, 2027, 12:00 PM Reason: Wrong.Refused earlier, Jan 7, 2027Pat Example refused it before, so the other account that runs signing decides what happens next.`,
    ],
    [
      "closed after a refusal, for the second account, and no longer in use",
      {
        active: false,
        holder: run({
          ...{ ...refusedState, state: "closed", ...second },
          ...{ closed: { by: "Robin Example", at: day(8) }, reason: "Wrong." },
        }),
      },
      `${email}Closed by Robin Example, Jan 8, 2027, 12:00 PM Reason: Wrong.Refused earlier, Jan 7, 2027`,
    ],
    [
      "closed, for others",
      {
        holder: holder({
          ...{ state: "closed", closed: { by: "Robin Example", at: day(8) } },
        }),
      },
      "PersonPat Example Closed by Robin Example, Jan 8, 2027, 12:00 PM",
    ],
    [
      "signed, without the right to open copies",
      { holder: signed({ copy: "no" }) },
      "PersonPat Example Agreed and signed hereSigned Jan 7, 2027, 12:00 PMYou can't open signed copies with this account.",
    ],
    [
      "received, while the copy is made",
      { act: "received", holder: signed({ copy: "making" }) },
      "PersonPat Example Received hereSigned Jan 7, 2027, 12:00 PMThe copy isn't ready yetThe signature is saved. The site makes the copy by itself, and tries again if it has to.",
    ],
    [
      "signed, when the site has stopped making the copy",
      { holder: signed({ copy: "stopped" }) },
      "PersonPat Example Agreed and signed hereSigned Jan 7, 2027, 12:00 PMThe copy isn't ready yetThe signature is saved. The copy isn't ready, and the site has stopped trying. Tell whoever looks after the site.",
    ],
  ])("%s", (_, fields, text) => {
    page(fields);
    expect(card()).toBe(text);
  });

  test("says when no account can close it", () => {
    page({ runsSigning: "nobody", holder: holder() });
    expect(card()).toMatch(
      /To doGiven Jan 6, 2027, 12:00 PMNobody can close this task right now/,
    );
  });

  test.each([
    ["never had a text shows no empty quotes", false, ""],
    ["lost its text says so", true, "This text was removed."],
  ])("a refusal that %s", (_, textRemoved, shown) => {
    const message = { messageId: "message-1" as never, text: null, at: day(7) };
    page({
      holder: run({
        ...refused(false),
        message: { ...message, textRemoved, handled: null },
      }),
    });
    expect(card()).toContain(
      `What they told you“I don't want to sign”${shown}Jan 7, 2027, 12:00 PMPat Example can still sign it here.`,
    );
  });

  test("says who dealt with the message", () => {
    const handled = { by: "Robin Example", at: day(8) };
    const message = { messageId: "message-1" as never, text: "", at: day(7) };
    page({
      holder: run({
        ...refused(false),
        message: { ...message, textRemoved: false, handled },
      }),
    });
    expect(card()).toContain(
      "“I don't want to sign”Jan 7, 2027, 12:00 PM · Dealt with by Robin Example, Jan 8, 2027, 12:00 PM",
    );
  });
});

describe("several people", () => {
  const person = (name: string, fields: Partial<Holder>, may?: Partial<Each>) =>
    each(run({ assignmentId: name as never, name, ...fields }), may);
  const sam = person("Sam Sample", {});
  const pat = person("Pat Example", { mayClose: false });
  const signer = (name: string, may?: Partial<Each>) =>
    person(name, signed({ name, assignmentId: name as never }), may);
  const closed = person("Lee Sample", {
    ...{ state: "closed", mayClose: false },
    closed: { by: "Robin Example", at: day(8) },
  });
  const stopped = { active: false };
  const gone = { withdrawnAt: day(9) };

  test("each has their own part, in the order the server gives", () => {
    page({ holders: [sam, signer("Pat Example"), closed] });
    const parts = [...document.querySelectorAll(".ob-people > li")].map(words);
    expect(parts).toEqual([
      expect.stringMatching(/Sam Sample.*To do.*Sam Sample gets it under/),
      expect.stringMatching(/Pat Example.*Agreed and signed here/),
      expect.stringMatching(/Lee Sample.*Closed by Robin Example/),
    ]);
    expect(screen.getAllByRole("heading", { name: "Who has it" })).toHaveLength(
      1,
    );
  });

  test("a screen reader hears whose copy each button opens", () => {
    const names = ["Sam Sample", "Pat Example"];
    const holders = names.map((name, n) =>
      each(signed({ name, assignmentId: `task-${n}` as never })),
    );
    page({ holders });
    const name = /^Open the signed copy/;
    for (const description of names) {
      expect(screen.getByRole("button", { name, description })).toBeVisible();
    }
  });

  test("who opened a copy is asked for each person the server allows it for", () => {
    server.reads["paperState:openedCopy"] = { rows: [], more: false };
    const may = { mayReadOpenings: true as const };
    page({
      holders: [
        signer("Sam Sample", may),
        signer("Lee Sample"),
        signer("Pat Example", may),
      ],
    });
    const asked = server.asked.filter((one) =>
      JSON.stringify(one).includes("openedCopy"),
    );
    expect(asked).toEqual(
      ["Sam Sample", "Pat Example"].map((assignmentId) => [
        "paperState:openedCopy",
        { token: "the-token", assignmentId },
      ]),
    );
  });

  test.each<[string, Partial<Paper>, string]>([
    [
      "withdrawn, two open",
      { ...gone, holders: [sam, pat] },
      "Nobody can sign it any more. Sam Sample still has an open task. Close it, so that it doesn't wait for them. Pat Example still has an open task.",
    ],
    [
      "withdrawn, one open and one signed",
      { ...gone, holders: [pat, signer("Sam Sample")] },
      "Nobody can sign it any more. Pat Example still has an open task. The signed copy stays.",
    ],
    [
      "withdrawn, two signed",
      { ...gone, holders: [signer("Pat Example"), signer("Sam Sample")] },
      "Nobody can get it or sign it any more. The signed copies stay.",
    ],
    [
      "not in use, two open and one signed",
      { ...stopped, holders: [sam, pat, signer("Lee Sample")] },
      "Signed copies stay and still open. Sam Sample can still sign it. To stop that, close the task. Pat Example can still sign it. To stop that, ask the other account that runs signing.",
    ],
  ])("%s", (_, fields, note) => {
    page(fields);
    expect(notes().at(-1)?.slice(-note.length)).toBe(note);
  });

  test("only the two accounts read about the other one", () => {
    const people = [holder({ name: "Sam Sample" }), holder(), signed()];
    const holders = people.map((one, n) =>
      each({ ...one, assignmentId: `task-${n}` as never }),
    );
    for (const runsSigning of ["no", "nobody"] as const) {
      for (const state of [{}, stopped, gone]) {
        page({ ...state, runsSigning, holders });
        expect(document.querySelectorAll(".ob-people > li")).toHaveLength(3);
        expect(main()).not.toContain("the other account");
        cleanup();
      }
    }
  });

  test("the list counts who has it open or signed it", () => {
    list(
      row({ title: "Three", holders: [sam, pat, signer("Lee Sample")] }),
      row({ title: "One", holders: [closed, sam] }),
      row({ title: "None", holders: [closed, { ...closed, name: "Pat" }] }),
    );
    const rows = [...document.querySelectorAll("main .admin-row")].map(words);
    expect(rows).toEqual([
      expect.stringMatching(/^Three.*Jan 5, 20273 people have it$/),
      expect.stringMatching(/^One.*Jan 5, 20271 person has it$/),
      expect.stringMatching(/^None.*Jan 5, 2027Lee Sample: Closed$/),
      expect.stringMatching(/^W-9/),
    ]);
  });
});

describe("the signed copy", () => {
  const ready = () => ({
    ...{ state: "ready", fileName: "a.pdf", file: new ArrayBuffer(4) },
  });
  const tab = { opener: window, location: { href: "" }, close: vi.fn() };
  const open = () =>
    enter(screen.getByRole("button", { name: /^Open the signed copy/ }));
  beforeEach(() => {
    Object.assign(tab, { opener: window, location: { href: "" } });
    tab.close = vi.fn();
    vi.spyOn(window, "open").mockReturnValue(tab as never);
    URL.createObjectURL = () => "blob:the-file";
    URL.revokeObjectURL = () => {};
    page({ holder: signed() });
  });

  test("opens in a tab of its own, which can't reach this page", async () => {
    server.run = async () => ready();
    await open();
    await waitFor(() => expect(tab.location.href).toBe("blob:the-file"));
    expect(tab.opener).toBeNull();
    expect(server.runs).toEqual([
      [
        "papers:openSigned",
        { token: "the-token", assignmentId: "assignment-1" },
      ],
    ]);
  });

  test("a blocked tab says so and never asks for the file", async () => {
    vi.mocked(window.open).mockReturnValue(null);
    await open();
    expect(words(screen.getByRole("alert"))).toMatch(/blocked the new tab/);
    expect(server.runs).toEqual([]);
  });

  test("a refusal closes the empty tab and shows the server's words", async () => {
    server.run = async () => {
      throw new ConvexError("You do not have access to that.");
    };
    await open();
    expect(words(await screen.findByRole("alert"))).toBe(
      "You do not have access to that.",
    );
    expect(tab.close).toHaveBeenCalledOnce();
  });

  test("a copy that isn't made yet closes the empty tab", async () => {
    server.run = async () => ({ state: "making" });
    await open();
    expect(words(await screen.findByRole("alert"))).toMatch(/isn't ready yet/);
    expect(tab.close).toHaveBeenCalledOnce();
  });

  test("a file that comes after the page is gone closes the empty tab", async () => {
    const made = vi.fn(() => "blob:the-file");
    URL.createObjectURL = made;
    let send = (_: unknown) => {};
    server.run = () => new Promise((resolve) => (send = resolve));
    await open();
    expect(server.runs).toHaveLength(1);
    cleanup();
    await act(async () => send(ready()));
    expect(tab.close).toHaveBeenCalledOnce();
    expect(tab.location.href).toBe("");
    expect(made).not.toHaveBeenCalled();
  });

  test("the file's address ends a minute after the page is gone", async () => {
    const ended = vi.fn();
    URL.revokeObjectURL = ended;
    server.run = async () => ready();
    await open();
    await waitFor(() => expect(tab.location.href).toBe("blob:the-file"));
    vi.useFakeTimers();
    try {
      cleanup();
      vi.advanceTimersByTime(59_999);
      expect(ended).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(ended.mock.calls).toEqual([["blob:the-file"]]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("an open page", () => {
  const TRIES =
    "The site makes the copy by itself, and tries again if it has to.";
  const STOPPED = "The copy isn't ready, and the site has stopped trying.";
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const now = (holder: Holder) => {
    server.reads["paperState:document"] = paper({ holder });
  };
  beforeEach(() => {
    vi.useFakeTimers();
    server.keeps = true;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("says within 2 minutes that the site stopped, and that it tries again", async () => {
    page({ holder: signed({ copy: "making" }) });
    for (const copy of ["stopped", "making", "stopped"] as const) {
      now(signed({ copy }));
      await wait(1_000);
      await wait(119_000);
      expect(main()?.includes(STOPPED)).toBe(copy === "stopped");
      expect(main()?.includes(TRIES)).toBe(copy === "making");
    }
    now(signed());
    await wait(120_000);
    expect(main()).toContain("Open the signed copy");
    expect(notes()).toEqual([]);
  });

  test("keeps the last answer, and the focus, until the next one, but never for another document", async () => {
    page({ holder: signed({ copy: "making" }) });
    const back = link("Documents");
    act(() => back.focus());
    now(signed({ copy: "stopped" }));
    await wait(120_000);
    const before = screen.getByRole("main").innerHTML;
    expect(main()).toContain(STOPPED);
    server.reads["paperState:document"] = undefined;
    await wait(120_000);
    expect(screen.getByRole("main").innerHTML).toBe(before);
    expect(document.activeElement).toBe(back);

    await act(async () => {
      window.history.replaceState(null, "", "/admin?screen=paper&id=paper-2");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(server.asked.at(-1)).toEqual([
      "paperState:document",
      { token: "the-token", taskId: "paper-2" },
    ]);
    expect(main()).not.toContain("Pat Example");
  });
});

describe("who opened the signed copy", () => {
  const openings = { mayReadOpenings: true as const, holder: signed() };
  const asked = () => JSON.stringify(server.asked).includes("openedCopy");

  test("the newest first, and whether there are more", () => {
    server.reads["paperState:openedCopy"] = {
      rows: [
        { by: "Nora Example", at: day(8) },
        { by: "Robin Example", at: day(7) },
      ],
      more: true,
    };
    page(openings);
    expect([...document.querySelectorAll(".ob-opened li")].map(words)).toEqual([
      "Nora Example, Jan 8, 2027, 12:00 PM",
      "Robin Example, Jan 7, 2027, 12:00 PM",
    ]);
    expect(main()).toContain("These are the newest 10. There are more.");
  });

  test("nobody yet", () => {
    server.reads["paperState:openedCopy"] = { rows: [], more: false };
    page(openings);
    expect(main()).toContain("Opened byNobody else yet");
    expect(main()).not.toContain("There are more");
  });

  test("isn't asked for, or hinted at, unless the server says so", () => {
    page(openings);
    expect(asked()).toBe(true);
    cleanup();
    server.asked = [];
    page({ holder: signed() });
    expect(asked()).toBe(false);
    expect(main()).not.toContain("Opened by");
  });

  test("isn't asked for once the site has stopped making the copy", () => {
    page({ ...openings, holder: signed({ copy: "stopped" }) });
    expect(main()).toContain("Pat Example");
    expect(asked()).toBe(false);
    expect(main()).not.toContain("Opened by");
  });

  test("when it can't be read, the rest stays and it can be tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.reads["paperState:openedCopy"] = new Error("offline");
    page(openings);
    expect(main()).toContain("We couldn't get who opened it. Try again.");
    expect(main()).toContain("Pat Example");
    server.reads["paperState:openedCopy"] = { rows: [], more: false };
    await enter(screen.getByRole("button", { name: "Try again" }));
    expect(main()).toContain("Opened byNobody else yet");
  });
});

describe("documents that wait to be published", () => {
  test("are listed over the published ones, and open their own page", async () => {
    signs(true);
    server.reads["paperLook:loaded"] = [draft()];
    list();
    expect(main()).toContain(
      "Ready to look atExample paperEdition 1.0, Jan 2, 2027 · 2 pages · Contractors onlyNot published yetPublished",
    );
    server.run = () => new Promise(() => {});
    await enter(link(/^Example paper/));
    expect(heading()).toBe("Example paper");
    expect(window.location.search).toContain(SHA);
    expect(main()).toContain("Not published yet");
  });

  test("the list waits for both parts, and has no empty part", () => {
    signs(true);
    server.reads["paperLook:loaded"] = undefined;
    list(row());
    expect(main()).not.toContain("Example paper");
    cleanup();
    server.reads["paperLook:loaded"] = [];
    list(row());
    expect(main()).toContain("Example paper");
    expect(main()).not.toContain("Ready to look at");
  });

  test("other accounts see none, and don't ask for them", () => {
    signs(false);
    server.reads["paperLook:loaded"] = [draft({ sha256: "d".repeat(64) })];
    server.asked = [];
    list(row());
    expect(main()).toContain("Only the owner can add one.");
    expect(main()).not.toContain("Ready to look at");
    expect(JSON.stringify(server.asked)).not.toContain("paperLook:loaded");
  });

  test("the page shows the words that would be signed", () => {
    server.run = () => new Promise(() => {});
    waiting(draft());
    expect(main()).toContain("Contractors only");
    expect(main()).toContain("I agree to the example.");
    expect(screen.queryByRole("button", { name: /Change|Throw/ })).toBeNull();
  });

  test("one that isn't there, or not any more, can't be shown", () => {
    waiting(draft());
    expect(heading()).toBe("Example paper");
    cleanup();
    server.runs = [];
    waiting(draft({ sha256: "c".repeat(64) }));
    expect(main()).toMatch(/document can't be shown/);
    expect(server.runs).toEqual([]);
  });
});

describe("a document that goes away while its page is open", () => {
  const GONE = "This document can't be shown";
  beforeEach(openTabs);

  test.each([
    [
      "one that waits",
      () => waiting(draft()),
      { "paperLook:loaded": [] as Draft[] },
    ],
    [
      "a published one",
      () => page({ sha256: SHA }),
      { "paperState:document": null },
    ],
  ])("%s: the focus goes to what the page says now", async (_, open, gone) => {
    // Not when it never was there: the focus stays where the browser put it.
    const never = page(null);
    expect(heading()).toBe(GONE);
    expect(document.activeElement).toBe(document.body);
    never.unmount();

    const view = open();
    const opener = await button(/^Open the document/);
    act(() => opener.focus());
    nowIs(view, gone);
    expect(words(document.activeElement)).toBe(GONE);
  });
});

describe("looking at both files", () => {
  beforeEach(openTabs);

  test("gets them once, and marks each one that was opened", async () => {
    waiting(draft());
    expect(main()).toContain("Getting the document and the sample…");
    await press(/^Open the document/);
    await waitFor(() => expect(tab.location.href).toBe("blob:1"));
    expect(tab.opener).toBeNull();
    expect([...document.querySelectorAll(".ob-state")].map(words)).toEqual([
      "Opened",
      "Not opened yet",
    ]);
    await press(/^Open the sample/);
    await waitFor(() => expect(main()).not.toContain("Not opened yet"));
    expect(blobs.map(({ size }) => size)).toEqual([4, 9]);
    expect(server.runs).toEqual([looked]);
  });

  test("a lost connection can be tried again", async () => {
    server.run = async () => {
      throw new Error("lost");
    };
    waiting(draft());
    expect(words(await screen.findByRole("alert"))).toBe(
      "We couldn't get the files. Check the connection, then try again.",
    );
    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
    server.run = async () => files();
    await press(/^Try again/);
    await button(/^Open the document/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(words(document.activeElement)).toBe("Look at both files");
    expect(server.runs).toEqual([looked, looked]);
  });

  test("too many tries show the server's words", async () => {
    const text = "You have opened documents too many times. Try again later.";
    server.run = async () => {
      throw new ConvexError(text);
    };
    waiting(draft());
    expect(words(await screen.findByRole("alert"))).toBe(text);
    await button(/^Try again/);
  });

  test.each([
    [
      "another file than the one loaded",
      WRONG_FILE,
      "This isn't the file that was loadedIt can't be opened or published. Tell whoever looks after the site. Don't delete anything.",
    ],
    [
      "one whose sample can't be made",
      NO_SAMPLE,
      "We can't make the sample of this documentIt can't be opened or published. Tell whoever looks after the site. The site can't use this PDF. Print the document to PDF, then choose the new file.",
    ],
  ])("%s can't be opened or tried again", async (_, answer, shown) => {
    server.run = async () => {
      throw new ConvexError(answer);
    };
    waiting(draft());
    expect(words(await screen.findByRole("alert"))).toBe(shown);
    expect(screen.queryByRole("button", { name: /^(Open|Try)/ })).toBeNull();
  });

  test("a blocked tab offers the file to download instead", async () => {
    vi.mocked(window.open).mockReturnValue(null);
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(`${this.download} ${this.href}`);
    });
    waiting(draft());
    await press(/^Open the document/);
    expect(words(await screen.findByRole("alert"))).toBe(
      "Your browser blocked the new tab. Press “Open the document” again, or download it.",
    );
    expect(main()).not.toMatch(/Opened|Downloaded/);
    await press(/^Download the document/);
    await waitFor(() => expect(saved).toEqual(["Example paper.pdf blob:1"]));
    expect(main()).toContain("Downloaded");
  });

  test("the button that was pressed is the busy one", async () => {
    vi.mocked(window.open).mockReturnValue(null);
    server.run = () => new Promise(() => {});
    page({ sha256: SHA });
    await press(/^Open the sample/);
    await press(/^Download the sample/);
    const busy = document.querySelectorAll('button[aria-busy="true"]');
    expect([...busy].map(words)).toEqual(["Download the sample"]);
  });

  test("the files being there, and a download, are read out", async () => {
    vi.mocked(window.open).mockReturnValue(null);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    let send = (_: unknown) => {};
    server.run = () => new Promise((resolve) => (send = resolve));
    waiting(draft());
    const said = () => {
      const region = screen
        .getByRole("heading", { name: "Look at both files" })
        .parentElement?.querySelector('[role="status"]');
      return [...(region?.querySelectorAll("li") ?? [])].map(words);
    };
    expect(said()).toEqual([]);
    await act(async () => send(files()));
    expect(said()).toEqual([
      "The document: Not opened yet",
      "A sample of the signed copy: Not opened yet",
    ]);
    await press(/^Open the document/);
    await press(/^Download the document/);
    await waitFor(() =>
      expect(said()).toEqual([
        "The document: Downloaded",
        "A sample of the signed copy: Not opened yet",
      ]),
    );
    expect(words(document.activeElement)).toBe("Download the document");
  });

  test("a published one whose sample can't be made has nothing left to press", async () => {
    server.run = async () => {
      throw new ConvexError(NO_SAMPLE);
    };
    page({ sha256: SHA });
    await press(/^Open the document/);
    expect(words(await screen.findByRole("alert"))).toBe(
      "We can't make the sample of this documentIt can't be opened. Tell whoever looks after the site. The site can't use this PDF. Print the document to PDF, then choose the new file.",
    );
    expect(
      screen.queryByRole("button", { name: /^(Open|Try|Download)/ }),
    ).toBeNull();
    expect(tab.close).toHaveBeenCalled();
    expect(words(document.activeElement)).toBe("Look at both files");
  });

  test("a published one gives its files at the first press only", async () => {
    page({ sha256: SHA });
    expect(server.runs).toEqual([]);
    await press(/^Open the sample/);
    await waitFor(() => expect(tab.location.href).toBe("blob:1"));
    await press(/^Open the document/);
    await waitFor(() => expect(tab.location.href).toBe("blob:2"));
    expect(server.runs).toEqual([looked]);
    expect(main()).not.toMatch(/pened yet|Look at every page|Keep a copy/);
  });

  test("a download that comes after the page is gone saves nothing", async () => {
    vi.mocked(window.open).mockReturnValue(null);
    const saved = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    let send = (_: unknown) => {};
    server.run = () => new Promise((resolve) => (send = resolve));
    page({ sha256: SHA });
    await press(/^Open the document/);
    await press(/^Download the document/);
    expect(server.runs).toEqual([looked]);
    cleanup();
    await act(async () => send(files()));
    expect(saved).not.toHaveBeenCalled();
    expect(blobs).toEqual([]);
  });

  test("a published one that can't be given has no files to look at", () => {
    const shown = () => /Look at both files/.test(main() ?? "");
    const gone: Partial<Paper>[] = [
      {},
      { active: false },
      { withdrawnAt: day(8) },
      { sha256: null, holder: holder() },
    ];
    expect(
      gone.map((fields) => {
        cleanup();
        page({ sha256: SHA, ...fields });
        return shown();
      }),
    ).toEqual([true, false, false, false]);
  });
});
