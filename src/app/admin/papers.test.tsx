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
import { NO_SAMPLE, WRONG_FILE } from "../../../convex/lib/paperAnswers";
import AdminConsole from "./admin-console";
import { startSession } from "./unsaved-changes";

type Row = FunctionReturnType<typeof api.paperState.list>[number];
type Paper = NonNullable<FunctionReturnType<typeof api.paperState.document>>;
type Draft = FunctionReturnType<typeof api.paperLook.loaded>[number];
type Holder = NonNullable<Paper["holder"]>;

const server = vi.hoisted(() => ({
  /** By function name. An error is thrown, and nothing means it is loading. */
  reads: {} as Record<string, unknown>,
  /** What it did answer. An open page keeps it until it asks again. */
  sent: {} as Record<string, unknown>,
  /** Whether an open page isn't told of a change, as when only the time moves on. */
  keeps: false,
  asked: [] as unknown[],
  runs: [] as unknown[],
  run: async (): Promise<unknown> => null,
}));

vi.mock("convex/react", () => {
  const runs = new Map<string, (args: unknown) => Promise<unknown>>();
  const run = (fn: FunctionReference<"mutation">) => {
    const name = getFunctionName(fn);
    // The same one every time, as the real one is.
    const known =
      runs.get(name) ??
      (async (args: unknown) => {
        server.runs.push([name, args]);
        return server.run();
      });
    runs.set(name, known);
    return known;
  };
  return {
    useQuery: (fn: FunctionReference<"query">, args: unknown) => {
      const name = getFunctionName(fn);
      if (args === "skip") {
        delete server.sent[name];
        return undefined;
      }
      server.asked.push([name, args]);
      const read = server.sent[name] ?? server.reads[name];
      if (read instanceof Error) throw read;
      if (server.keeps) server.sent[name] = read;
      return read;
    },
    useAction: run,
    useMutation: run,
    useConvexConnectionState: () => ({ inflightMutations: 0 }),
  };
});

/** Noon in the shop, some days into 2027. */
const day = (n: number) => Date.UTC(2027, 0, n, 18);
const row = (fields: Partial<Row> = {}): Row => ({
  taskId: "paper-1" as Row["taskId"],
  title: "Example paper",
  editionLabel: "1.0",
  editionDate: Date.UTC(2027, 0, 2),
  act: "agreed",
  publishedAt: day(5),
  active: true,
  holder: null,
  ...fields,
});
const paper = (fields: Partial<Paper> = {}): Paper => ({
  taskId: "paper-1" as Paper["taskId"],
  title: "Example paper",
  editionLabel: "1.0",
  editionDate: Date.UTC(2027, 0, 2),
  pages: 2,
  audience: "contractor",
  act: "agreed",
  statement: "I agree to the example.",
  published: { by: "Robin Example", at: day(5) },
  sha256: null,
  active: true,
  stopped: null,
  withdrawnAt: null,
  signingOn: true,
  runsSigning: "yes",
  change: "stop",
  mayGive: false,
  holder: null,
  ...fields,
});
const SHA = "a".repeat(64);
/** One that waits to be published. */
const draft = (fields: Partial<Draft> = {}): Draft => ({
  sha256: SHA,
  wordsSha256: "b".repeat(64),
  pages: 2,
  words: {
    ...{ title: "Example paper", editionLabel: "1.0" },
    ...{ editionDate: "2027-01-02", act: "agreed" },
    ...{ statement: "I agree to the example.", audience: "contractor" },
  },
  loadedAt: day(3),
  ...fields,
});
/** As an account that doesn't run signing gets it. */
const holder = (fields: Partial<Holder> = {}): Holder => ({
  assignmentId: "assignment-1" as Holder["assignmentId"],
  name: "Pat Example",
  state: "toDo",
  givenAt: day(6),
  closed: null,
  signedAt: null,
  problem: null,
  copy: null,
  ...fields,
});
/** As one of the two accounts that do. */
const run = (fields: Partial<Holder> = {}) =>
  holder({ email: "pat@example.com", mayClose: true, ...fields });
const signed = (fields: Partial<Holder> = {}) =>
  holder({ state: "signed", signedAt: day(7), copy: "ready", ...fields });
const refused = (
  earlier: boolean,
  said: "refused" | "wontSign" = "wontSign",
) => ({
  refused: { said, earlier, at: day(7) },
});

const as = (...permissions: string[]) => {
  server.reads["people:me"] = {
    ...{ id: "me", name: "Sam Example", role: "admin", permissions },
  };
};
const show = (search: string) => {
  window.history.replaceState(null, "", `/admin${search}`);
  return render(<AdminConsole />);
};
const list = (...rows: Row[]) => {
  server.reads["paperState:list"] = rows;
  show("?screen=papers");
};
const page = (fields: Partial<Paper> | null = {}) => {
  server.reads["paperState:document"] = fields && paper(fields);
  show("?screen=paper&id=paper-1");
};
const waiting = (...drafts: Draft[]) => {
  server.reads["paperLook:loaded"] = drafts;
  show(`?screen=paper&id=${SHA}`);
};
const words = (at: Element | null | undefined) =>
  at?.textContent?.replace(/\s+/g, " ").trim();
const main = () => words(screen.getByRole("main"));
const heading = () => words(screen.getByRole("heading", { level: 1 }));
const notes = () => [...document.querySelectorAll(".ob-note")].map(words);
const link = (name: string | RegExp) =>
  within(screen.getByRole("main")).getByRole("link", { name });
/** With the keyboard: clicks in jsdom all land on one spot, where the console
 * drops a quick second one. */
const enter = async (at: HTMLElement) => {
  act(() => at.focus());
  await userEvent.keyboard("{Enter}");
};

beforeEach(() => {
  server.reads = {
    "people:list": [],
    "onboarding:tasks": [],
    "signedCopyOpens:list": { rows: [], more: false },
    "paperLook:loaded": [],
    "settings:getProposalDefaults": {
      daysToPay: 30,
      terms: {
        ...{ progress: "", suspend: "", changes: "", acceptance: "" },
        ...{ exclusions: "", other: "" },
      },
    },
  };
  Object.assign(server, { sent: {}, keeps: false });
  server.asked = [];
  server.runs = [];
  server.run = async () => null;
  as("users.read", "onboarding.manage", "settings.shop");
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
});

afterEach(() => {
  cleanup();
  startSession();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("the ways in", () => {
  test.each([
    ["?screen=task-list", "Tasks and documents"],
    ["?screen=settings", "Settings"],
  ])("from %s, and back there, also after a document", async (from, name) => {
    server.reads["paperState:list"] = [row()];
    server.reads["paperState:document"] = paper();
    show(from);
    await enter(link(/^Documents for signing/));
    expect(heading()).toBe("Documents for signing");
    await enter(link(/^Example paper/));
    expect(heading()).toBe("Example paper");
    await enter(link("Documents for signing"));
    await waitFor(() => expect(heading()).toBe("Documents for signing"));
    await enter(link(name));
    await waitFor(() => expect(heading()).toBe(name));
  });

  test("a typed address leads back to the tasks", () => {
    list();
    expect(heading()).toBe("Documents for signing");
    expect(link("Tasks and documents")).toBeTruthy();
  });

  test("a typed address leads back only to a screen they may open", async () => {
    as("onboarding.manage", "settings.shop");
    list();
    await enter(link("Settings"));
    await waitFor(() => expect(heading()).toBe("Settings"));
    cleanup();
    as("onboarding.manage");
    list();
    expect(heading()).toBe("Documents for signing");
    expect(
      within(screen.getByRole("main")).queryByRole("link", {
        name: /Settings|Tasks and documents/,
      }),
    ).toBeNull();
  });

  test("they open without People, and the tasks still don't", () => {
    as("onboarding.manage", "settings.shop");
    list();
    expect(heading()).toBe("Documents for signing");
    cleanup();
    for (const search of [
      "?screen=task-list",
      "?screen=person-task&id=a1&person=eli",
    ]) {
      show(search);
      expect(heading()).toBe("Settings");
      cleanup();
    }
  });

  test("without the permission there is no way in, and nothing is asked for", () => {
    show("?screen=settings");
    expect(screen.getByText("Documents for signing")).toBeTruthy();
    cleanup();
    as("users.read", "settings.shop");
    show("?screen=settings");
    expect(heading()).toBe("Settings");
    expect(screen.queryByText("Documents for signing")).toBeNull();
    for (const search of ["?screen=papers", "?screen=paper&id=paper-1"]) {
      cleanup();
      show(search);
      expect(heading()).not.toMatch(/Documents for signing|can't be shown/);
    }
    expect(JSON.stringify(server.asked)).not.toMatch(
      /paperState:|signedCopyOpens:/,
    );
  });
});

describe("the list", () => {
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
      `New${made}`,
      `Open${made}Pat Example: To do`,
      `Agreed${made}Pat Example: Agreed and signed here`,
      `Received${made}Pat Example: Received here`,
      `Closed${made}Pat Example: Closed`,
      `Stopped${made}No longer in use · Pat Example: To do`,
      `Never used${made}No longer in use`,
    ]);
  });

  test("says when nothing is published, but not while it loads", () => {
    show("?screen=papers");
    expect(heading()).toBe("Documents for signing");
    expect(main()).not.toContain("Nothing is published yet");
    cleanup();
    list();
    expect(main()).toContain("Nothing is published yet");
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
    page({ runsSigning: "no" });
    expect(main()).toContain(
      "Nobody has it yet. Only the accounts that run signing can give it to someone.",
    );
    cleanup();
    page({ runsSigning: "nobody" });
    expect(notes()).toEqual([
      expect.stringMatching(/^Nobody can give this right now.*looks after/),
    ]);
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
      "signing off, for the two accounts",
      { signingOn: false, holder: run() },
      "Signing is offPat Example can't sign it now. You can still close the task.",
    ],
    [
      "signing off, for others",
      { signingOn: false, holder: holder() },
      "Signing is offPat Example can't sign it now.",
    ],
    [
      "not in use, open, for the two accounts",
      { ...stop, holder: run() },
      `Stopped by Robin Example, Jan 8, 2027.${old} Pat Example can still sign it. To stop that, close the task.`,
    ],
    [
      "not in use, open, for others",
      { ...stop, holder: holder() },
      `${old} Pat Example can still sign it. To stop that, ask the owner.`,
    ],
    [
      "not in use, open, signing off",
      { ...stop, signingOn: false, holder: holder() },
      old,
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
      "This account is offPat Example can't sign in, so they can't sign it. You can still close the task.",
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
});

describe("who has it", () => {
  const card = () =>
    words(screen.getByText("Who has it").closest("section"))?.replace(
      "Who has it",
      "",
    );
  const given = "Given Jan 6, 2027, 12:00 PM";
  const email = "PersonPat Examplepat@example.com ";
  const refusedState = { copy: null, ...refused(false, "refused") };
  test.each<[string, Partial<Paper>, string]>([
    [
      "open",
      { holder: run() },
      `${email}To do${given}Pat Example gets it under their tasks. It can't be moved to somebody else.`,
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
      { holder: run({ ...refused(false), mayClose: false }) },
      `${email}Said they don't want to sign${given} · Told us Jan 7, 2027, 12:00 PMPat Example said they don't want to sign it, so the owner decides what happens next.`,
    ],
    [
      "refused, for the second account",
      { holder: run({ ...refusedState, mayClose: false }) },
      `${email}Refused to sign${given}Pat Example refused to sign it, so the owner decides what happens next.`,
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
          ...{ state: "closed", mayClose: false, reason: "Not needed." },
          closed: { by: "Robin Example", at: day(8) },
          ...refused(false),
        }),
      },
      `${email}Closed by Robin Example, Jan 8, 2027, 12:00 PM Reason: Not needed.Said no earlier, Jan 7, 2027Pat Example said before that they don't want to sign it, so the owner decides what happens next.`,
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
    ["lost its text says so", true, "The owner removed this text."],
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
    const back = link("Documents for signing");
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
  const asked = () => JSON.stringify(server.asked).includes("openedBy");

  test("the newest first, and whether there are more", () => {
    server.reads["paperState:openedBy"] = {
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
    server.reads["paperState:openedBy"] = { rows: [], more: false };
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
    server.reads["paperState:openedBy"] = new Error("offline");
    page(openings);
    expect(main()).toContain("We couldn't get who opened it. Try again.");
    expect(main()).toContain("Pat Example");
    server.reads["paperState:openedBy"] = { rows: [], more: false };
    await enter(screen.getByRole("button", { name: "Try again" }));
    expect(main()).toContain("Opened byNobody else yet");
  });
});

describe("documents that wait to be published", () => {
  test("are listed over the published ones, and open their own page", async () => {
    server.reads["paperLook:loaded"] = [draft()];
    list();
    expect(main()).toContain(
      "Ready to look atExample paperEdition 1.0, Jan 2, 2027 · 2 pages · Contractors onlyPublished",
    );
    server.run = () => new Promise(() => {});
    await enter(link(/^Example paper/));
    expect(heading()).toBe("Example paper");
    expect(window.location.search).toContain(SHA);
    expect(main()).toContain("Not published yet");
  });

  test("with none, the list says who loads them", () => {
    list();
    expect(main()).toContain(
      "Nothing to look atWhoever looks after the site loads a document here first.",
    );
  });

  test("the list waits for both parts", () => {
    list();
    expect(main()).toContain("Nothing to look at");
    cleanup();
    server.reads["paperLook:loaded"] = undefined;
    list(row());
    expect(main()).not.toContain("Example paper");
  });

  test("the page shows the words that would be signed", () => {
    server.run = () => new Promise(() => {});
    waiting(draft());
    expect(main()).toContain("Contractors only");
    expect(main()).toContain("I agree to the example.");
    expect(main()).toContain("You can't change these here.");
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

describe("looking at both files", () => {
  const tab = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
  const blobs: Blob[] = [];
  const files = () => ({
    ...{ ...draft(), sampleSha256: "d".repeat(64) },
    ...{ file: new ArrayBuffer(4), sample: new ArrayBuffer(9) },
  });
  const button = (name: RegExp) => screen.findByRole("button", { name });
  const press = async (name: RegExp) => enter(await button(name));
  const looked = ["paperLook:check", { token: "the-token", sha256: SHA }];
  beforeEach(() => {
    blobs.length = 0;
    Object.assign(tab, { opener: window, location: { href: "" } });
    tab.close = vi.fn();
    vi.spyOn(window, "open").mockReturnValue(tab as never);
    URL.createObjectURL = (blob) => `blob:${blobs.push(blob as Blob)}`;
    URL.revokeObjectURL = () => {};
    server.run = async () => files();
  });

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
      "We can't make the sample of this documentIt can't be opened or published. Tell whoever looks after the site. The document has to be saved in another way and loaded again.",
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
