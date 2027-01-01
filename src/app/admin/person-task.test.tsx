import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import AdminConsole from "./admin-console";
import { startSession } from "./unsaved-changes";

const server = vi.hoisted(() => ({
  me: {} as object,
  people: [] as object[],
  tasks: [] as object[],
  asked: [] as unknown[],
  closings: [] as unknown[],
  close: async () => null as unknown,
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">, args: unknown) => {
    switch (getFunctionName(fn)) {
      case "people:list":
        return server.people;
      case "onboarding:forPerson":
        server.asked.push(args);
        return { canGive: true, tasks: server.tasks };
      case "people:me":
        return server.me;
      default:
        return undefined;
    }
  },
  useAction: () => async () => null,
  useMutation: (fn: FunctionReference<"mutation">) => async (args: unknown) => {
    if (getFunctionName(fn) !== "onboarding:closeTask") return null;
    server.closings.push(args);
    return server.close();
  },
  useConvexConnectionState: () => ({ inflightMutations: 0 }),
}));

/** 8:10 in the morning at the shop, on that day of December 2026. */
const day = (n: number) => Date.UTC(2026, 11, n, 14, 10);
const MAY = { may: true };
const NO_ANSWER =
  "We didn't get an answer. Check the connection, then try again. Doing it twice won't save it twice.";

const task = (fields: object = {}) => ({
  assignmentId: "a1",
  taskId: "t1",
  kind: "sign",
  title: "Shop rules",
  required: true,
  state: "open",
  givenAt: day(1),
  givenBy: "Hana Example",
  closedAt: null,
  closedBy: null,
  misfit: null,
  edition: null,
  mayEnd: MAY,
  ...fields,
});

const person = (id: string, name: string, role: string, workType?: string) => ({
  id,
  name,
  role,
  workType: workType ?? null,
  email: `${id}@x.test`,
  title: null,
  status: "active",
  supervisorId: null,
  linkExpiresAt: null,
  overrides: [],
});

function signIn(
  role: string,
  permissions = ["users.read", "users.manage", "onboarding.manage"],
  runsSigning = false,
) {
  server.me = { id: role, role, permissions, runsSigning };
}

function open(fields: object | null = {}, of = "eli") {
  server.tasks = fields ? [task(fields)] : [];
  window.history.replaceState(
    null,
    "",
    `/admin?screen=person-task&id=a1&person=${of}`,
  );
  return render(<AdminConsole />);
}

const main = () => screen.getByRole("main");
const choice = () => screen.queryByRole("button", { name: /^Close this task/ });
const history = () =>
  within(screen.getByRole("region", { name: "History" }))
    .getAllByRole("listitem")
    // The clock has a narrow space in it.
    .map((row) => row.textContent?.replace(/\s/g, " "));

beforeEach(() => {
  Object.assign(server, { asked: [], closings: [], close: async () => null });
  server.people = [
    person("hr", "Hana Example", "hr", "employee"),
    person("eli", "Eli Example", "employee", "employee"),
    person("cody", "Cody Example", "employee", "contractor"),
    person("nova", "Nova Example", "employee"),
    person("owner", "Olga Example", "owner"),
    person("dev", "Dana Example", "developer"),
  ];
  signIn("hr");
  window.sessionStorage.setItem("tsws_admin_session", "t");
});
afterEach(() => {
  cleanup();
  startSession();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("the page", () => {
  test("says whose task it is, its state and its history, newest first", () => {
    open({ state: "waived", closedAt: day(9), closedBy: "Olga Example" });
    expect(
      screen.getByRole("heading", { level: 1, name: "Shop rules" }),
    ).toBeVisible();
    expect(main()).toHaveTextContent("Eli Example, Employee, on payroll");
    expect(history()).toEqual([
      "ClosedDec 9, 2026, 8:10 AM · Olga Example",
      "GivenDec 1, 2026, 8:10 AM · Hana Example",
    ]);
    expect(choice()).toBeNull();
  });

  test("a finished task was ended by the person", () => {
    open({ state: "done", closedAt: day(3) });
    expect(history()[0]).toBe("FinishedDec 3, 2026, 8:10 AM · Eli Example");
  });

  test("goes back to the person, and gives them the row's way in", async () => {
    open();
    fireEvent.click(screen.getByRole("link", { name: "Eli Example" }));
    const row = await screen.findByRole("link", { name: /^Shop rules/ });
    expect(window.location.search).toBe("?screen=people&id=eli");
    fireEvent.click(row);
    await waitFor(() =>
      expect(window.location.search).toBe(
        "?screen=person-task&id=a1&person=eli",
      ),
    );
  });

  test.each([
    ["somebody above them", "owner"],
    ["nobody", "gone"],
  ])("tells nothing and asks nothing about %s", (_, of) => {
    open({}, of);
    expect(main()).not.toHaveTextContent("Shop rules");
    expect(
      screen.getByRole("heading", { name: "This task can't be shown" }),
    ).toBeVisible();
    expect(server.asked).toEqual([]);
  });

  test("a task that isn't theirs isn't there", () => {
    open(null);
    expect(server.asked).toContainEqual({ token: "t", userId: "eli" });
    expect(
      screen.getByRole("heading", { name: "This task can't be shown" }),
    ).toBeVisible();
  });

  test("without the permission the address opens nothing of it", () => {
    open();
    expect(server.asked).toContainEqual({ token: "t", userId: "eli" });
    cleanup();
    server.asked = [];

    signIn("hr", ["users.read"]);
    open();
    expect(server.asked).toEqual([]);
    expect(screen.queryByText("Shop rules")).toBeNull();
  });
});

describe("what can be done", () => {
  const REFUSED = {
    may: false,
    cause: "ownerDecides",
    why: "refused",
    at: day(4),
  };

  test.each([undefined, null])(
    "offers and claims nothing while the server says %s",
    (mayEnd) => {
      open({ mayEnd });
      expect(history()).toHaveLength(1);
      expect(choice()).toBeNull();
      expect(main()).not.toHaveTextContent(/close|owner/i);
    },
  );

  test("never on a task that has ended, whatever the server says", () => {
    open({ state: "done", closedAt: day(3), mayEnd: MAY });
    expect(history()).toHaveLength(2);
    expect(choice()).toBeNull();
  });

  test.each`
    why                  | said
    ${"refused"}         | ${"A refusal of this document is on record from Dec 4, 2026."}
    ${"refusedEarlier"}  | ${"A refusal of this document is on record from Dec 4, 2026."}
    ${"wontSign"}        | ${"They said on Dec 4, 2026 that they don't want to sign this document."}
    ${"wontSignEarlier"} | ${"They said on Dec 4, 2026 that they don't want to sign this document."}
  `("leaves it to the owner after $why", ({ why, said }) => {
    const mayEnd = { may: false, cause: "ownerDecides", why, at: day(4) };
    open({ kind: "acknowledge", mayEnd });
    expect(choice()).toBeNull();
    expect(main()).toHaveTextContent("The owner decides what happens next.");
    expect(main()).toHaveTextContent(said);
  });

  test.each`
    viewer         | kind             | misfit
    ${"developer"} | ${"sign"}        | ${null}
    ${"developer"} | ${"sign"}        | ${"wrongWorkType"}
    ${"hr"}        | ${"acknowledge"} | ${null}
  `(
    "tells $viewer who closes a refused task ($kind, misfit $misfit)",
    ({ viewer, kind, misfit }) => {
      // On a document to sign, the server gives this answer to no one in HR.
      signIn(viewer);
      open({ kind, misfit, mayEnd: REFUSED });
      expect(
        screen.getByText("Only the site's owner account can close this task."),
      ).toBeVisible();
      expect(main()).not.toHaveTextContent(/sign it here/);
    },
  );

  test.each(["owner", "dev"])(
    "sends a developer to nobody for a refused task of %s, as nobody can close it",
    (of) => {
      signIn("developer");
      open({ kind: "acknowledge", mayEnd: REFUSED }, of);
      expect(screen.getByText("You can't close this task.")).toBeVisible();
      expect(main()).toHaveTextContent(
        "A refusal of this document is on record from Dec 4, 2026.",
      );
      expect(main()).not.toHaveTextContent(/owner (account|decides)/);
    },
  );

  test("a refused document to sign of another owner is left to the owner account", () => {
    signIn("developer", undefined, true);
    open({ mayEnd: REFUSED }, "owner");
    expect(main()).toHaveTextContent("The owner decides what happens next.");
    expect(main()).toHaveTextContent(
      "Only the site's owner account can close this task.",
    );
  });

  test("an owner who runs signing can close a document of somebody above them", async () => {
    signIn("owner", undefined, true);
    open({}, "dev");
    expect(main()).toHaveTextContent("Dana Example, Developer");
    fireEvent.click(choice() as HTMLElement);
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox"), {
      target: { value: "Given by mistake" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Close this task" }));
    await waitFor(() =>
      expect(server.closings).toEqual([
        { token: "t", assignmentId: "a1", reason: "Given by mistake" },
      ]),
    );
  });

  test("they aren't sent to set the work type of somebody above them", () => {
    signIn("owner", undefined, true);
    open({ misfit: "workTypeNotSet" }, "dev");
    expect(main()).toHaveTextContent("Dana Example has no work type yet");
    expect(screen.queryByRole("link", { name: "Set work type" })).toBeNull();
  });

  test.each([null, "wrongWorkType"])(
    "says who can close a document to sign, and nothing of a refusal, misfit %s",
    (misfit) => {
      open({ misfit, mayEnd: { may: false, cause: "signing" } });
      expect(choice()).toBeNull();
      expect(
        screen.getByText(
          "Only the accounts that run signing can close this task.",
        ),
      ).toBeVisible();
      expect(main()).not.toHaveTextContent(/owner|refus|want to sign/i);
    },
  );

  test("says that their rank is too low", () => {
    open({ mayEnd: { may: false, cause: "rank" } });
    expect(main()).toHaveTextContent("You can't close this person's tasks.");
  });

  test("their own: HR is told who can, an owner is told nothing", () => {
    const own = { givenBy: null, mayEnd: { may: false, cause: "own" } };
    open(own, "hr");
    expect(main()).toHaveTextContent(
      "Only someone above you can close your own tasks.",
    );
    // Not "Unknown person": who gave it is held back, not lost.
    expect(history()).toEqual(["GivenDec 1, 2026, 8:10 AM"]);
    cleanup();

    signIn("owner");
    open(own, "owner");
    expect(history()).toHaveLength(1);
    expect(main()).not.toHaveTextContent("Only someone above you");
  });

  test.each`
    misfit              | of        | said
    ${"wrongWorkType"}  | ${"eli"}  | ${"This document is for contractors only.Eli Example can't open or sign it. Close this task."}
    ${"wrongWorkType"}  | ${"cody"} | ${"This document is for employees only.Cody Example can't open or sign it. Close this task."}
    ${"workTypeNotSet"} | ${"nova"} | ${"Nova Example has no work type yet, so this document can't be opened or signed.Set work type"}
    ${"notMarked"}      | ${"eli"}  | ${"This document can't be opened yet."}
  `("a note for $misfit, for $of", ({ misfit, of, said }) => {
    open({ misfit }, of);
    expect(main()).toHaveTextContent(said);
  });

  test("a note asks for nothing this viewer can't do", () => {
    signIn("hr", ["users.read", "onboarding.manage"]);
    open({ misfit: "workTypeNotSet" }, "nova");
    expect(main()).toHaveTextContent("Nova Example has no work type yet");
    expect(screen.queryByRole("link", { name: "Set work type" })).toBeNull();
    cleanup();

    open({ misfit: "wrongWorkType", mayEnd: null });
    expect(main()).toHaveTextContent("Eli Example can't open or sign it.");
    expect(main()).not.toHaveTextContent("Close this task");
  });
});

describe("closing", () => {
  /** The notice outlives the page, so it is read before the test ends. */
  const readNotice = async () => {
    const notice = await screen.findByRole("alertdialog");
    expect(notice).toHaveTextContent("This task has ended already.");
    fireEvent.click(within(notice).getByRole("button", { name: "OK" }));
    expect(document.body).not.toHaveFocus();
    expect(document.activeElement).toHaveTextContent("Agreed and signed here");
  };
  const dialog = () => screen.getByRole("dialog");
  const box = () => within(dialog()).getByLabelText(/^Why are you closing it/);
  const type = (value: string) =>
    fireEvent.change(box(), { target: { value } });
  const send = () =>
    fireEvent.click(
      within(dialog()).getByRole("button", { name: "Close this task" }),
    );
  function start(fields: object = {}) {
    const view = open(fields);
    fireEvent.click(choice() as HTMLElement);
    return view;
  }
  const CLOSED = {
    state: "waived",
    closedAt: day(9),
    closedBy: "Hana Example",
  };

  test("sends the reason, then shows the new state and takes the focus there", async () => {
    const view = start();
    server.close = async () => {
      server.tasks = [task(CLOSED)];
      view.rerender(<AdminConsole />);
      return null;
    };
    expect(
      within(dialog()).getByRole("heading", { name: "Close “Shop rules”?" }),
    ).toHaveFocus();
    type("Signed on paper");
    send();
    expect(await screen.findByText("Closed.")).toHaveRole("status");
    expect(server.closings).toEqual([
      { token: "t", assignmentId: "a1", reason: "Signed on paper" },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("This task has ended already.")).toBeNull();
    expect(document.body).not.toHaveFocus();
    expect(document.activeElement).toContainElement(
      screen.getByText("Closed."),
    );
    expect(choice()).toBeNull();
  });

  test.each`
    typed                | said
    ${"  "}              | ${"Say why."}
    ${"x"}               | ${"Too short. Say why in a few words."}
    ${"a b".repeat(167)} | ${"1 character too many. The most is 500."}
    ${"a b".repeat(168)} | ${"4 characters too many. The most is 500."}
  `("sends nothing, and says: $said", ({ typed, said }) => {
    start();
    type(typed);
    send();
    expect(server.closings).toEqual([]);
    expect(within(dialog()).getByRole("alert")).toHaveTextContent(said);
    expect(box()).toHaveFocus();
    expect(box()).toHaveValue(typed);
    type("Signed on paper");
    expect(within(dialog()).queryByRole("alert")).toBeNull();
  });

  test("counts what is sent, and says at once when it is too much", () => {
    start();
    expect(dialog()).toHaveTextContent("0 of 500");
    type("  four ");
    expect(dialog()).toHaveTextContent("4 of 500");
    type("x".repeat(502));
    expect(dialog()).toHaveTextContent("2 characters too many.");
  });

  test("a tax form asks for no tax number and doesn't suggest paper", () => {
    start({ kind: "taxform" });
    expect(dialog()).toHaveTextContent("Don't type a tax number.");
    expect(dialog()).not.toHaveTextContent("Signed on paper");
  });

  test.each([
    [
      new ConvexError("You do not have access to that."),
      "You do not have access to that.",
    ],
    [new Error("socket"), NO_ANSWER],
  ])("keeps the text when it fails: %s", async (failure, said) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.close = async () => {
      throw failure;
    };
    start();
    type("Signed on paper");
    send();
    expect(await within(dialog()).findByRole("alert")).toHaveTextContent(said);
    expect(box()).toHaveValue("Signed on paper");
    expect(box()).toHaveFocus();
    expect(screen.queryByText("Closed.")).toBeNull();
  });

  test("a second press while it saves sends nothing more, and Escape can't close it", async () => {
    let refuse = (_: Error) => {};
    server.close = () =>
      new Promise((_, reject) => {
        refuse = reject;
      });
    start();
    type("Signed on paper");
    const question = dialog() as HTMLDialogElement;
    const button = within(question).getByRole("button", {
      name: "Close this task",
    });
    button.focus();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button).toHaveTextContent("Saving…");
    // The form can also be sent without a press of the button.
    fireEvent.submit(button.closest("form") as HTMLFormElement);
    expect(button).toHaveFocus();
    // What Escape does: the browser asks first, then closes.
    const closed = new Promise((done) =>
      question.addEventListener("close", done, { once: true }),
    );
    await act(async () => {
      question.dispatchEvent(new Event("cancel", { cancelable: true }));
      question.close();
      await closed;
    });
    expect(dialog()).toBe(question);
    expect(question.open).toBe(true);
    expect(server.closings).toHaveLength(1);

    await act(async () =>
      refuse(new ConvexError("You do not have access to that.")),
    );
    expect(within(dialog()).getByRole("alert")).toHaveTextContent(
      "You do not have access to that.",
    );
    expect(box()).toHaveValue("Signed on paper");
    expect(server.closings).toHaveLength(1);
  });

  test.each([
    [
      "refused",
      new ConvexError("You do not have access to that."),
      "You do not have access to that.",
    ],
    ["left without an answer", new Error("socket"), NO_ANSWER],
  ])("a reason %s after Back is told in a notice", async (_, failure, said) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.tasks = [task()];
    window.history.replaceState(null, "", "/admin?screen=people&id=eli");
    render(<AdminConsole />);
    /** Closes it, goes back while it saves, and gives what ends the save. */
    const goBackWhileSaving = async () => {
      let end = (_?: Error) => {};
      server.close = () =>
        new Promise((resolve, reject) => {
          end = (err) => (err ? reject(err) : resolve(null));
        });
      fireEvent.click(await screen.findByRole("link", { name: /^Shop rules/ }));
      await waitFor(() => expect(choice()).toBeVisible());
      fireEvent.click(choice() as HTMLElement);
      type("Signed on paper");
      send();
      act(() => window.history.back());
      await screen.findByRole("link", { name: /^Shop rules/ });
      expect(dialog()).toHaveTextContent("Saving…");
      return (err?: Error) => act(async () => end(err));
    };

    const save = await goBackWhileSaving();
    await save();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    const fail = await goBackWhileSaving();
    await fail(failure);
    expect(screen.queryByRole("dialog")).toBeNull();
    const notice = screen.getByRole("alertdialog");
    expect(notice).toHaveAccessibleName(
      `You tried to close “Shop rules”. ${said}`,
    );
    expect(within(notice).getByText(/^You tried/)).toHaveFocus();
    fireEvent.click(within(notice).getByRole("button", { name: "OK" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.body).not.toHaveFocus();
  });

  test("Keep the task changes nothing", () => {
    start();
    type("Signed on paper");
    fireEvent.click(
      within(dialog()).getByRole("button", { name: "Keep the task" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.closings).toEqual([]);
    expect(choice()).toBeVisible();
  });

  test("when it ends some other way meanwhile, the reason can't be sent", async () => {
    const view = start();
    type("Signed on paper");
    server.tasks = [task({ state: "done", closedAt: day(9) })];
    view.rerender(<AdminConsole />);
    await readNotice();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.closings).toEqual([]);
  });

  test("the same when it ended while a reason was on its way and refused", async () => {
    let refuse = (_: Error) => {};
    server.close = () =>
      new Promise((_, reject) => {
        refuse = reject;
      });
    const view = start();
    type("Signed on paper");
    send();
    server.tasks = [task({ state: "done", closedAt: day(9) })];
    view.rerender(<AdminConsole />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await act(async () =>
      refuse(new ConvexError("That task has already ended.")),
    );
    await readNotice();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Closed.")).toBeNull();
  });
});
