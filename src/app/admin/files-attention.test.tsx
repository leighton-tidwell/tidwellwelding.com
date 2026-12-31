import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference, FunctionReturnType } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import AdminConsole from "./admin-console";
import { startSession } from "./unsaved-changes";

type Files = FunctionReturnType<typeof api.signedCopyOpens.list>;
type Row = Files["rows"][number];
type Job = NonNullable<Row["job"]>;

const LIST = "signedCopyOpens:list";
const server = vi.hoisted(() => ({
  /** What it would answer now, by function name. An error is thrown, and nothing
   * means it is loading. */
  reads: {} as Record<string, unknown>,
  /** What it did answer. It stays until the page lets go of it and asks again. */
  sent: {} as Record<string, unknown>,
  asked: [] as string[],
  press: vi.fn(),
  pages: new Set<() => void>(),
  version: 0,
}));

vi.mock("convex/react", () => {
  return {
    useQuery: (fn: FunctionReference<"query">, args: unknown) => {
      useSyncExternalStore(
        (page) => {
          server.pages.add(page);
          return () => server.pages.delete(page);
        },
        () => server.version,
      );
      const name = getFunctionName(fn);
      if (args === "skip") {
        delete server.sent[name];
        return undefined;
      }
      server.asked.push(name);
      server.sent[name] ??= server.reads[name];
      const read = server.sent[name];
      if (read instanceof Error) throw read;
      return read;
    },
    useAction: () => async () => null,
    useMutation: (fn: FunctionReference<"mutation">) =>
      getFunctionName(fn) === "signedCopyOpens:startAgain"
        ? server.press
        : async () => null,
    useConvexConnectionState: () => ({ inflightMutations: 0 }),
  };
});

const late = (person: string, job: Partial<Job> = {}): Row => ({
  ...{ person, paper: "Example paper", problem: "late", tries: 28 },
  signedAt: Date.UTC(2027, 0, 4, 19, 52),
  job: { id: person as Job["id"], stopped: true, canStart: true, ...job },
});
const going = { stopped: false, canStart: false };
const used = { stopped: true, canStart: false };
const wrong = (person: string): Row => ({
  ...{ person, paper: "Example paper", problem: "wrong file", tries: 1 },
  signedAt: Date.UTC(2027, 0, 4, 19, 52),
});

/** The answer changes, and an open page is told. */
const push = (...rows: Row[]) =>
  act(async () => {
    server.reads[LIST] = { rows, more: false };
    server.sent = {};
    server.version += 1;
    for (const page of server.pages) page();
  });
const show = (...rows: Row[]) => {
  server.reads[LIST] = { rows, more: false };
  window.history.replaceState(null, "", "/admin?screen=papers");
  return render(<AdminConsole />);
};
const words = (at: Element | null | undefined) =>
  at?.textContent?.replace(/\s+/g, " ").trim();
const section = () => screen.queryByText("Files that need attention");
const rowOf = (person: string) =>
  screen.getByText(person).closest("li") as HTMLElement;
const buttonOf = (person: string) =>
  within(rowOf(person)).queryByRole("button") as HTMLElement;
const enter = async (person: string) => {
  act(() => buttonOf(person).focus());
  await userEvent.keyboard("{Enter}");
};
/** A press that the server answers when the test says so. */
const waiting = () => {
  const { promise, resolve, reject } = Promise.withResolvers<{
    started: boolean;
  }>();
  server.press.mockReturnValueOnce(promise);
  return {
    answer: (started: boolean) => act(async () => resolve({ started })),
    fail: (error: Error) => act(async () => reject(error)),
  };
};

const SIGNED = "Example paperSigned Jan 4, 2027, 1:52 PM";
const TRYING =
  "The copy isn't ready an hour after signing. The site tries again by itself.";
const STOPPED =
  "The copy isn't ready, and the site has stopped trying. Tell whoever looks after the site.";
const PRESS = `${STOPPED} When they say it is fixed, press Try again.`;
const PRESSED =
  "The site is trying again. Look here again in a few hours. If this row is gone, the copy is ready.";
const NO_ANSWER =
  "We didn't get an answer.Check the connection, then try again. Doing it twice won't save it twice.";

beforeEach(() => {
  server.reads = {
    "people:me": {
      ...{ id: "me", name: "Sam Example", role: "admin" },
      permissions: ["users.read", "onboarding.manage", "settings.shop"],
    },
    "people:list": [],
    "onboarding:tasks": [],
    "paperState:list": [],
    "paperLook:loaded": [],
  };
  server.sent = {};
  server.asked = [];
  server.press.mockReset().mockResolvedValue({ started: true });
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  startSession();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("what it says", () => {
  test("each kind of row, and a button only where it can be started now", () => {
    show(
      wrong("Ann"),
      late("Bo", going),
      late("Cy"),
      late("Di", { stopped: true, canStart: false }),
    );
    expect(section()?.tagName).toBe("H2");
    const rows = within(section()?.parentElement as HTMLElement);
    expect(rows.getAllByRole("listitem").map(words)).toEqual([
      `Ann${SIGNED}The site is keeping this file back.It is missing or it has changed. Don't delete anything. Tell whoever looks after the site.`,
      `Bo${SIGNED}Late${TRYING}`,
      `Cy${SIGNED}Late${PRESS}Try again: Cy, Example paper`,
      `Di${SIGNED}Late${STOPPED}`,
    ]);
    const button = buttonOf("Cy");
    const more = button.getAttribute("aria-describedby") ?? "";
    expect(words(document.getElementById(more))).toBe(
      "Signed Jan 4, 2027, 1:52 PM",
    );
  });

  test("that there are more than it shows, only when there are", async () => {
    show(late("Cy"));
    const more = "These are the first 100. There are more.";
    expect(screen.queryByText(more)).toBeNull();
    cleanup();
    server.sent = {};
    server.reads[LIST] = { rows: [late("Cy")], more: true };
    render(<AdminConsole />);
    expect(screen.getByText(more)).toBeTruthy();
  });

  test("nothing at all without a row", async () => {
    show(late("Cy"));
    expect(section()).toBeTruthy();
    await push();
    expect(screen.getByText("Published")).toBeTruthy();
    expect(section()).toBeNull();
  });

  test("one part can load or fail while the other shows", () => {
    show();
    cleanup();
    server.sent = {};
    server.reads[LIST] = undefined;
    render(<AdminConsole />);
    expect(screen.getByText("Published")).toBeTruthy();
    expect(screen.getByText("Loading…")).toBeTruthy();
    cleanup();
    server.sent = {};
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.reads[LIST] = new Error("Made up");
    render(<AdminConsole />);
    expect(screen.getByText("Published")).toBeTruthy();
    expect(screen.getByText("This list didn't load")).toBeTruthy();
    cleanup();
    server.sent = {};
    server.reads["paperState:list"] = undefined;
    show(late("Cy"));
    expect(screen.queryByText("Published")).toBeNull();
    expect(buttonOf("Cy")).toBeTruthy();
  });

  test("nothing without the permission, and it isn't asked for", () => {
    show(late("Cy"));
    expect(section()).toBeTruthy();
    expect(server.asked).toContain(LIST);
    cleanup();
    Object.assign(server, { sent: {}, asked: [] });
    Object.assign(server.reads["people:me"] as object, {
      permissions: ["users.read", "settings.shop"],
    });
    show(late("Cy"));
    expect(section()).toBeNull();
    expect(server.asked).toContain("people:me");
    expect(server.asked).not.toContain(LIST);
  });
});

describe("pressing Try again", () => {
  test("is busy, sends once, then the sentence has the focus", async () => {
    const press = waiting();
    show(late("Cy"), late("Di"));
    await enter("Cy");
    await userEvent.keyboard("{Enter}");
    expect(server.press.mock.calls).toEqual([
      [{ token: "the-token", jobId: "Cy" }],
    ]);
    expect(buttonOf("Cy").getAttribute("aria-busy")).toBe("true");
    expect(buttonOf("Di").getAttribute("aria-busy")).not.toBe("true");
    // The list can be faster than the answer: the row waits for the answer.
    await push(late("Cy", going), late("Di"));
    expect(words(rowOf("Cy"))).toContain(PRESS);
    expect(document.activeElement).toBe(buttonOf("Cy"));
    await press.answer(true);
    expect(words(rowOf("Cy"))).toBe(`Cy${SIGNED}Late${PRESSED}`);
    expect(words(document.activeElement)).toBe(PRESSED);
    expect(document.activeElement?.getAttribute("role")).toBeNull();
    expect(words(rowOf("Di"))).toContain(PRESS);
  });

  test("reads the sentence out to who has moved on, and leaves them there", async () => {
    const press = waiting();
    show(late("Cy"), late("Di"));
    await enter("Cy");
    const status = within(rowOf("Cy")).getByRole("status");
    act(() => buttonOf("Di").focus());
    await press.answer(true);
    expect(words(status)).toBe(PRESSED);
    expect(status.getAttribute("role")).toBe("status");
    expect(document.activeElement).toBe(buttonOf("Di"));
  });

  test("works in two rows at once", async () => {
    const [first, second] = [waiting(), waiting()];
    show(late("Cy"), late("Di"));
    await enter("Cy");
    await enter("Di");
    expect(server.press).toHaveBeenCalledTimes(2);
    await first.answer(true);
    expect(words(rowOf("Cy"))).toContain(PRESSED);
    expect(buttonOf("Di").getAttribute("aria-busy")).toBe("true");
    await second.answer(true);
    expect(words(rowOf("Di"))).toContain(PRESSED);
  });

  test.each([
    ["no answer", new Error("Made up"), NO_ANSWER],
    ["a refusal", new ConvexError("Made-up reason."), "Made-up reason."],
  ])(
    "%s: says so in that row, and it can be pressed again",
    async (_, error, said) => {
      const press = waiting();
      show(late("Cy"), late("Di"));
      await enter("Cy");
      await press.fail(error);
      expect(words(within(rowOf("Cy")).getByRole("alert"))).toBe(said);
      expect(within(rowOf("Di")).queryByRole("alert")).toBeNull();
      expect(document.activeElement).toBe(buttonOf("Cy"));
      await userEvent.keyboard("{Enter}");
      expect(words(rowOf("Cy"))).toBe(`Cy${SIGNED}Late${PRESSED}`);
    },
  );

  test("somebody else was first: the row says what the list says", async () => {
    const press = waiting();
    show(late("Cy"));
    await enter("Cy");
    await push(late("Cy", going));
    await press.answer(false);
    expect(words(rowOf("Cy"))).toBe(`Cy${SIGNED}Late${TRYING}`);
    expect(words(document.activeElement)).toBe(TRYING);
  });

  test("a failure goes with the button, and doesn't come back with it", async () => {
    const press = waiting();
    show(late("Cy"));
    await enter("Cy");
    await press.fail(new Error("Made up"));
    await push(late("Cy", going));
    expect(screen.queryByRole("alert")).toBeNull();
    await push(late("Cy"));
    expect(buttonOf("Cy")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("the sentence stays until the copy has stopped once more", async () => {
    show(late("Cy"));
    await enter("Cy");
    // The list hasn't caught up yet.
    await push(late("Cy", used));
    expect(words(rowOf("Cy"))).toContain(PRESSED);
    await push(late("Cy", going));
    expect(words(rowOf("Cy"))).toContain(PRESSED);
    await push(late("Cy", used));
    expect(words(rowOf("Cy"))).toBe(`Cy${SIGNED}Late${STOPPED}`);
    await push(late("Cy"));
    expect(words(rowOf("Cy"))).toContain(PRESS);
    expect(buttonOf("Cy")).toBeTruthy();
  });
});

describe("where the focus goes", () => {
  test("to the sentence when only the button goes", async () => {
    show(late("Cy"));
    act(() => buttonOf("Cy").focus());
    await push(late("Cy", going));
    expect(words(document.activeElement)).toBe(TRYING);
  });

  test("to the section when the row goes, and to the page when all do", async () => {
    show(late("Cy"), late("Di"));
    act(() => buttonOf("Cy").focus());
    await push(late("Di"));
    expect(document.activeElement).toBe(section());
    act(() => buttonOf("Di").focus());
    await push();
    expect(section()).toBeNull();
    expect(words(document.activeElement)).toBe("Documents for signing");
    expect(document.activeElement?.tagName).toBe("H1");
  });

  test("to the page when the section's own heading had it", async () => {
    show(late("Cy"));
    act(() => section()?.focus());
    await push();
    expect(words(document.activeElement)).toBe("Documents for signing");
  });

  test("nowhere when it was somewhere else", async () => {
    show(late("Cy"), late("Di"));
    act(() => buttonOf("Di").focus());
    await push(late("Di"));
    expect(document.activeElement).toBe(buttonOf("Di"));
  });
});

describe("asking again", () => {
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  test("is by itself, within 2 minutes, and more than once", async () => {
    vi.useFakeTimers();
    show(late("Cy", used));
    for (const job of [{}, used, {}]) {
      // Only the time went on, so an open page isn't told.
      server.reads[LIST] = { rows: [late("Cy", job)], more: false };
      await wait(1_000);
      await wait(119_000);
      expect(words(rowOf("Cy"))?.includes(PRESS)).toBe(job !== used);
    }
  });

  test("changes nothing on the page while there is no answer yet", async () => {
    vi.useFakeTimers();
    show(late("Cy"), late("Di"));
    await act(async () => buttonOf("Cy").click());
    expect(words(rowOf("Cy"))).toContain(PRESSED);
    const button = buttonOf("Di");
    act(() => button.focus());
    const before = document.querySelector("main")?.innerHTML;
    server.reads[LIST] = undefined;
    await wait(120_000);
    expect(document.querySelector("main")?.innerHTML).toBe(before);
    expect(document.activeElement).toBe(button);
    expect(buttonOf("Di")).toBe(button);
  });
});
