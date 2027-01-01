import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Questions } from "./ask";
import Profile from "./profile";
import { hasUnsaved, signOutSafely, startSession } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  /** What the server keeps about the person. */
  details: undefined as unknown,
  sent: [] as Record<string, unknown>[],
  failure: null as Error | null,
  /** Holds a save back until it settles. */
  wait: null as Promise<void> | null,
}));

// Any other query or change throws: the page is open to everyone, so it may
// ask only for what belongs to the person who looks.
vi.mock("convex/react", () => {
  const only = (fn: Parameters<typeof getFunctionName>[0], name: string) => {
    if (getFunctionName(fn) !== name) throw new Error(getFunctionName(fn));
  };
  return {
    useQuery: (fn: Parameters<typeof getFunctionName>[0]) => {
      if (getFunctionName(fn) === "onboarding:mine") return { tasks: [] };
      only(fn, "people:myProfile");
      return h.details;
    },
    useMutation: (fn: Parameters<typeof getFunctionName>[0]) => {
      only(fn, "people:updateMyProfile");
      return async (args: Record<string, unknown>) => {
        h.sent.push(args);
        await h.wait;
        if (h.failure) throw h.failure;
      };
    },
  };
});

const ELI = {
  name: "Eli Park",
  phone: "(316) 555-0142",
  email: "eli@example.test",
  role: "employee",
  title: "Welder",
  supervisorName: "Mark Lowry",
  hiredAt: Date.UTC(2025, 2, 3, 18),
};

/** The server's own words, from convex/people.ts. */
const TAKEN =
  "That name is taken or too close to another one. Ask someone who manages accounts to set it.";
const LETTERS =
  "Use letters from A to Z, with or without accents. Numbers, spaces and . ' - are fine too. If your name needs anything else, ask someone who manages accounts to set it.";
const HIDDEN =
  "The phone number has a hidden character in it. Type it instead of pasting it.";

const box = (name: "Full name" | "Phone") =>
  screen.getByRole<HTMLInputElement>("textbox", { name: new RegExp(name) });
const type = (name: "Full name" | "Phone", value: string) =>
  fireEvent.change(box(name), { target: { value } });
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
const show = (over: object = {}) => {
  h.details = { ...ELI, ...over };
  return render(<Profile token="t" onOpen={() => {}} />);
};

beforeEach(() => {
  h.sent = [];
  h.failure = null;
  h.wait = null;
});
afterEach(cleanup);

describe("a save of your own details", () => {
  test("sends only the box that changed, and nothing about who you are", async () => {
    show();
    type("Phone", "316-555-0199");
    save();
    expect(await screen.findByText("Details saved.")).toBeInTheDocument();
    expect(h.sent).toEqual([{ token: "t", phone: "316-555-0199" }]);
  });

  test("the same number typed another way is not a change", async () => {
    show();
    type("Phone", "3165550142");
    expect(hasUnsaved()).toBe(true);
    fireEvent.blur(box("Phone"));
    expect(hasUnsaved()).toBe(false);
    type("Phone", "3165550142");
    save();
    expect(await screen.findByText("Details saved.")).toBeInTheDocument();
    expect(h.sent).toEqual([]);
  });

  test("an old phone that fails today's rule does not hold up a new name", async () => {
    show({ phone: "ask at the desk" });
    type("Full name", "Eli J. Park");
    save();
    await waitFor(() =>
      expect(h.sent).toEqual([{ token: "t", name: "Eli J. Park" }]),
    );
  });

  test("an emptied phone is sent, to clear it", async () => {
    show();
    type("Phone", "");
    save();
    await waitFor(() => expect(h.sent).toEqual([{ token: "t", phone: "" }]));
  });

  test.each([
    ["Full name", "  ", "Enter your name."],
    ["Full name", "a".repeat(101), "Keep the name under 101 characters."],
    ["Phone", "555-0100", "Enter a 10-digit number."],
    ["Phone", "3".repeat(101), "Keep the phone number under 101 characters."],
  ] as const)(
    "%s with %j goes to the box, not to the server",
    async (name, value, message) => {
      show();
      type(name, value);
      expect(box(name)).not.toHaveAccessibleDescription(
        expect.stringContaining(message),
      );
      save();
      await waitFor(() => expect(box(name)).toHaveFocus());
      expect(box(name)).toHaveAccessibleDescription(
        expect.stringContaining(message),
      );
      expect(h.sent).toEqual([]);
    },
  );

  test.each([
    ["Mark Lowry", TAKEN],
    ["Eli Парк", LETTERS],
  ])(
    "a refusal of %s goes under its own box and keeps what was typed",
    async (name, refusal) => {
      h.failure = new ConvexError({ field: "name", message: refusal });
      show();
      type("Full name", name);
      type("Phone", "316-555-0199");
      save();
      await waitFor(() => expect(box("Full name")).toHaveFocus());
      expect(box("Full name")).toHaveAccessibleDescription(
        expect.stringContaining(refusal),
      );
      expect(box("Phone")).not.toHaveAccessibleDescription(
        expect.stringContaining(refusal),
      );
      expect(box("Full name")).toHaveValue(name);
      expect(box("Phone")).toHaveValue("316-555-0199");
      expect(hasUnsaved()).toBe(true);
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      type("Full name", "Eli J. Park");
      expect(screen.queryByText(refusal)).toBeNull();
    },
  );

  test("any other failure is said once above the button", async () => {
    h.failure = new Error("[CONVEX M(people:updateMyProfile)] Server Error");
    show();
    type("Full name", "Eli J. Park");
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your details were not saved. Try again.",
    );
    expect(box("Full name")).toHaveValue("Eli J. Park");
    expect(hasUnsaved()).toBe(true);
  });

  /** Holds the next save back until the returned function is called. */
  const slow = () => {
    let arrive = () => {};
    h.wait = new Promise((resolve) => {
      arrive = resolve;
    });
    return () => arrive();
  };

  test("going through the phone box during a slow save changes nothing", async () => {
    const arrive = slow();
    show();
    type("Full name", "Eli J. Park");
    save();
    await screen.findByRole("button", { name: "Saving…" });
    fireEvent.blur(box("Phone"));
    arrive();
    expect(await screen.findByText("Details saved.")).toBeInTheDocument();
  });

  test("nor does it with the same number typed another way before the save", async () => {
    const arrive = slow();
    show();
    type("Full name", "Eli J. Park");
    type("Phone", "3165550142");
    save();
    await screen.findByRole("button", { name: "Saving…" });
    fireEvent.blur(box("Phone"));
    arrive();
    expect(await screen.findByText("Details saved.")).toBeInTheDocument();
    expect(h.sent).toEqual([{ token: "t", name: "Eli J. Park" }]);
  });

  test("spaces typed twice in a name are not taken for someone else's change", async () => {
    const arrive = slow();
    const page = show();
    type("Full name", "Eli  J. Park ");
    save();
    await screen.findByRole("button", { name: "Saving…" });
    type("Full name", "Eli J. Parker");
    expect(h.sent).toEqual([{ token: "t", name: "Eli J. Park" }]);
    h.details = { ...ELI, name: "Eli J. Park" };
    page.rerender(<Profile token="t" onOpen={() => {}} />);
    arrive();
    await screen.findByRole("button", { name: "Save changes" });
    expect(screen.queryByText(/Someone else/)).toBeNull();
    expect(box("Full name")).toHaveValue("Eli J. Parker");
  });

  test("a name that someone else changes meanwhile is told", () => {
    const page = show();
    type("Full name", "Eli J. Park");
    h.details = { ...ELI, name: "Eli Parks" };
    page.rerender(<Profile token="t" onOpen={() => {}} />);
    expect(
      screen.getByText(/Someone else changed Full name to “Eli Parks”/),
    ).toBeInTheDocument();
    expect(box("Full name")).toHaveValue("Eli J. Park");
  });

  test('typing again takes "Details saved." away', async () => {
    show();
    type("Full name", "Eli J. Park");
    save();
    await screen.findByText("Details saved.");
    type("Full name", "Eli J. Parker");
    expect(screen.queryByText("Details saved.")).toBeNull();
  });

  test("a late refusal is not put on text typed since", async () => {
    h.failure = new ConvexError({ field: "name", message: TAKEN });
    const arrive = slow();
    show();
    type("Full name", "Mark Lowry");
    save();
    await screen.findByRole("button", { name: "Saving…" });
    type("Full name", "Eli J. Park");
    box("Phone").focus();
    arrive();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your details were not saved. Try again.",
    );
    expect(screen.queryByText(TAKEN)).toBeNull();
    expect(box("Phone")).toHaveFocus();
    expect(box("Full name")).toHaveValue("Eli J. Park");
  });

  test("a refusal after leaving the page stays out of the page opened again", async () => {
    h.failure = new ConvexError({ field: "name", message: TAKEN });
    const arrive = slow();
    const left = show();
    type("Full name", "Mark Lowry");
    save();
    await screen.findByRole("button", { name: "Saving…" });
    left.unmount();
    show();
    box("Phone").focus();
    await act(async () => arrive());
    expect(box("Phone")).toHaveFocus();
  });

  test("a late refusal leaves someone typing in the other box there", async () => {
    h.failure = new ConvexError({ field: "name", message: TAKEN });
    const arrive = slow();
    show();
    type("Full name", "Mark Lowry");
    save();
    await screen.findByRole("button", { name: "Saving…" });
    box("Phone").focus();
    type("Phone", "316-555");
    arrive();
    await waitFor(() =>
      expect(box("Full name")).toHaveAccessibleDescription(
        expect.stringContaining(TAKEN),
      ),
    );
    expect(box("Phone")).toHaveFocus();
    expect(box("Phone")).toHaveValue("316-555");
  });

  test("a refusal goes once a manager has stored that very name", async () => {
    h.failure = new ConvexError({ field: "name", message: TAKEN });
    const page = show();
    type("Full name", "Mark Lowry");
    save();
    expect(await screen.findByText(TAKEN)).toBeInTheDocument();
    h.details = { ...ELI, name: "Mark Lowry" };
    page.rerender(<Profile token="t" onOpen={() => {}} />);
    expect(screen.queryByText(TAKEN)).toBeNull();
    expect(box("Full name")).toHaveValue("Mark Lowry");
    expect(hasUnsaved()).toBe(false);
  });

  test("after a save, a problem waits for the next one again", async () => {
    show();
    type("Phone", "555-0100");
    save();
    type("Phone", "316-555-0199");
    save();
    await screen.findByText("Details saved.");
    type("Phone", "316");
    expect(screen.queryByText("Enter a 10-digit number.")).toBeNull();
  });

  test("what is typed during a slow save stays, and is not called saved", async () => {
    const arrive = slow();
    show();
    type("Full name", "Eli J. Park");
    save();
    expect(
      await screen.findByRole("button", { name: "Saving…" }),
    ).toBeInTheDocument();
    type("Phone", "316-555-0199");
    arrive();
    expect(
      await screen.findByRole("button", { name: "Save changes" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Details saved.")).toBeNull();
    expect(box("Phone")).toHaveValue("316-555-0199");
    expect(hasUnsaved()).toBe(true);
  });
});

describe("a refused save that Sign out waits for", () => {
  afterEach(startSession);

  test.each([
    ["name", { "Full name": "Mark Lowry" }, TAKEN],
    ["phone", { Phone: "316-555-0199" }, HIDDEN],
    ["name", { "Full name": "Mark Lowry", Phone: "316-555-0199" }, TAKEN],
    ["phone", { "Full name": "Eli J. Park", Phone: "316-555-0199" }, HIDDEN],
  ] as const)(
    "for its %s, with %j typed, says nothing was saved and keeps it all",
    async (field, typed, why) => {
      let arrive = () => {};
      h.wait = new Promise((resolve) => {
        arrive = resolve;
      });
      h.failure = new ConvexError({ field, message: why });
      h.details = ELI;
      render(
        <>
          <Profile token="t" onOpen={() => {}} />
          <Questions />
        </>,
      );
      const boxes = Object.entries(typed) as ["Full name" | "Phone", string][];
      for (const [name, value] of boxes) type(name, value);
      save();
      await waitFor(() => expect(h.sent).toHaveLength(1));
      const leave = vi.fn();
      act(() => signOutSafely(leave));
      // An alert is read out even if it is gone again at once.
      const alerts: string[] = [];
      const watch = new MutationObserver((changes) => {
        for (const node of changes.flatMap((c) => [...c.addedNodes])) {
          if (node instanceof Element && node.matches("[role=alert]")) {
            alerts.push(node.id);
          }
        }
      });
      watch.observe(document.body, { childList: true, subtree: true });

      arrive();
      expect(
        await screen.findByRole("alertdialog", {
          name: "Your changes were not saved. Sign out anyway?",
        }),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
      await screen.findByRole("button", { name: "Save changes" });
      watch.disconnect();

      expect(leave).not.toHaveBeenCalled();
      expect(alerts).toEqual([`profile-${field}-error`]);
      expect(screen.getAllByText(why)).toHaveLength(1);
      expect(
        box(field === "name" ? "Full name" : "Phone"),
      ).toHaveAccessibleDescription(expect.stringContaining(why));
      for (const [name, value] of boxes) expect(box(name)).toHaveValue(value);
      expect(hasUnsaved()).toBe(true);
    },
  );
});

describe("what the shop keeps about you", () => {
  const fact = (name: string) =>
    within(screen.getByRole("region", { name: "Work details" })).getByText(name)
      .parentElement;

  test("is there to read, and says what is not set", () => {
    show({ title: null, hiredAt: null });
    expect(fact("Email")).toHaveTextContent("eli@example.test");
    expect(fact("Role")).toHaveTextContent("Employee");
    expect(fact("Supervisor")).toHaveTextContent("Mark Lowry");
    expect(fact("Job title")).toHaveTextContent("Not set");
    expect(fact("Hired")).toHaveTextContent("Not set");
    // Only the name and the phone can be typed in.
    expect(screen.getAllByRole("textbox")).toHaveLength(2);
  });

  test("says the day of the hire, not its number", () => {
    show();
    expect(fact("Hired")).toHaveTextContent("Mar 3, 2025");
  });

  test("a person without a name reads what others see instead", () => {
    show({ name: null });
    expect(box("Full name")).toHaveAccessibleDescription(
      "No name yet. Others see “Unnamed employee” until you add one.",
    );
  });
});
