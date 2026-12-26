import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import AdminConsole from "./admin-console";
import { startSession, trackPunch } from "./unsaved-changes";

const server = vi.hoisted(() => ({
  me: null as unknown,
  answers: {} as Record<string, unknown>,
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) => {
    const name = getFunctionName(fn);
    return name === "people:me" ? server.me : server.answers[name];
  },
  useAction: () => async () => null,
  useMutation: () => async () => null,
  useConvexConnectionState: () => ({ inflightMutations: 0 }),
}));

const MABEL = {
  id: "mabel",
  name: "Mabel Testerman",
  email: "mabel@example.test",
  role: "owner",
  permissions: ["settings.shop", "users.read", "users.invite"],
};

/** What the server keeps about her, for her Profile page. */
const DETAILS = {
  name: MABEL.name,
  phone: null,
  email: MABEL.email,
  role: MABEL.role,
  title: null,
  supervisorName: null,
  hiredAt: null,
};

/** The browser's word on whether the window is wide enough for the sidebar. */
const windowIs = (matches: boolean) =>
  Object.assign(new EventTarget(), { matches });
let wide = windowIs(true);

beforeEach(() => {
  server.me = MABEL;
  server.answers = { "people:list": [], "people:myProfile": DETAILS };
  wide = windowIs(true);
  vi.stubGlobal("matchMedia", () => wide);
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
});

afterEach(() => {
  cleanup();
  startSession();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

const show = (search = "") => {
  window.history.replaceState(null, "", `/admin${search}`);
  render(<AdminConsole />);
};
const account = () => screen.getByRole("button", { name: /^Account/ });
const drawer = () => screen.getByRole("button", { name: "Menu" });
const card = () => screen.queryByRole("group", { name: /Testerman|No name/ });
const row = (name: "Profile" | "Settings" | "Sign out") =>
  within(card()!).getByRole(name === "Sign out" ? "button" : "link", { name });
const title = (name: string) => screen.getByRole("heading", { level: 1, name });
const press = async (it: HTMLElement) => {
  // As with a keyboard: every fake pointer is on one spot, where a second quick
  // press on something else counts as a slip.
  fireEvent.click(it);
};
const open = () => press(account());

describe("what is in it", () => {
  test("who is signed in, by name and role and not by email", async () => {
    show();
    expect(account()).toHaveAccessibleName("Account MT Mabel Testerman Owner");
    await open();
    expect(card()).toHaveAccessibleName("Mabel Testerman Owner");
    expect(screen.queryByText(MABEL.email)).toBeNull();
  });

  test("their profile, the settings and the way out, from the first", async () => {
    show();
    await open();
    expect(row("Profile")).toHaveFocus();
    expect(row("Sign out")).toBeTruthy();
    expect(within(card()!).getAllByRole("link")).toEqual([
      row("Profile"),
      row("Settings"),
    ]);
  });

  test("a person without a name gets no made-up initials", async () => {
    server.me = { ...MABEL, name: null };
    show();
    expect(account()).toHaveAccessibleName("Account No name yet Owner");
    // Nor any other letters, which only the eye would see.
    expect(account()).toHaveTextContent(/^Account No name yet Owner$/);
    await open();
    expect(card()).toHaveAccessibleName("No name yet Owner");
  });

  test.each([
    ["no section", []],
    ["everything but the settings", ["users.read", "users.write"]],
  ])(
    "someone with %s has their profile and the way out",
    async (_, permissions) => {
      server.me = { ...MABEL, permissions };
      show();
      await open();
      expect(row("Profile")).toHaveFocus();
      expect(within(card()!).getAllByRole("link")).toEqual([row("Profile")]);
      expect(row("Sign out")).toBeTruthy();
      await press(row("Profile"));
      expect(title("Profile")).toHaveFocus();
    },
  );
});

test("the way out, the profile and the settings are only in the menu", async () => {
  show();
  const all = () => [
    ...screen.queryAllByRole("button", { name: "Sign out" }),
    ...screen.queryAllByRole("link", { name: /^(Profile|Settings)$/ }),
  ];
  expect(all()).toEqual([]);
  await open();
  expect(all()).toEqual([row("Sign out"), row("Profile"), row("Settings")]);
  expect(screen.queryByText("Admin")).toBeNull();
});

describe("closing it", () => {
  test.each([
    ["Escape", () => userEvent.keyboard("{Escape}")],
    [
      "a press beside it",
      () => press(screen.getByRole("button", { name: "Close menu" })),
    ],
    ["the initials again", () => press(account())],
    ["the page they are on", () => press(row("Settings"))],
    ["the shop's name", () => press(screen.getByText("Shop admin"))],
    ["a heading in the sidebar", () => press(screen.getByText("Team"))],
  ])("%s gives the focus back to the initials", async (_, close) => {
    show("?screen=settings");
    await open();
    expect(row("Settings")).toHaveFocus();
    expect(screen.getByRole("main")).toHaveAttribute("inert");
    await close();
    expect(card()).toBeNull();
    expect(account()).toHaveFocus();
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
  });

  test.each(["Profile", "Settings"] as const)(
    "%s opens with the focus on its title, and the mark is on it alone",
    async (name) => {
      show();
      expect(account()).not.toHaveClass("is-here");
      await open();
      await press(row(name));
      expect(card()).toBeNull();
      expect(title(name)).toHaveFocus();
      expect(account()).toHaveClass("is-here");
      const marked = () => [
        ...document.querySelectorAll('[aria-current="page"]'),
      ];
      expect(marked()).toEqual([]);
      await open();
      expect(marked()).toEqual([row(name)]);
      expect(row(name)).toHaveFocus();
    },
  );

  test("the drawer and the menu are never both open", async () => {
    wide.matches = false;
    show();
    await press(drawer());
    await open();
    expect(drawer()).toHaveAttribute("aria-expanded", "false");
    expect(row("Profile")).toHaveFocus();

    await press(drawer());
    expect(card()).toBeNull();
    expect(account()).toHaveAttribute("aria-expanded", "false");
    expect(drawer()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "People" })).toHaveFocus();
  });

  test("Back goes to the title, also of a page that was already there", async () => {
    show("?screen=people&q=park");
    // The same list without its search, and then another page.
    await press(screen.getByRole("link", { name: "People" }));
    await open();
    await press(row("Settings"));
    for (const search of ["?screen=people", "?screen=people&q=park"]) {
      await open();
      act(() => window.history.back());
      await waitFor(() => expect(window.location.search).toBe(search));
      await waitFor(() => expect(card()).toBeNull());
      expect(title("People")).toHaveFocus();
    }
  });

  test("a window that gets wide closes it and leaves the page usable", async () => {
    show();
    await open();
    act(() => void wide.dispatchEvent(new Event("change")));
    expect(card()).toBeNull();
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
    expect(title("People")).toHaveFocus();
  });

  test("Tab back to a section closes it, as it can cover that section", async () => {
    show();
    await open();
    await userEvent.tab({ shift: true });
    expect(account()).toHaveFocus();
    expect(card()).toBeTruthy();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole("link", { name: "People" })).toHaveFocus();
    expect(card()).toBeNull();
  });

  test("Tab past Sign out and around to a section closes it too", async () => {
    // With no form on the page: a browser skips the page behind the menu, and
    // this test's page does not.
    server.me = { ...MABEL, permissions: ["settings.shop", "users.read"] };
    show();
    await open();
    await userEvent.tab();
    expect(row("Settings")).toHaveFocus();
    await userEvent.tab();
    expect(row("Sign out")).toHaveFocus();
    // Out of the page, and in again at a button that only a phone draws.
    await userEvent.tab();
    await userEvent.tab();
    expect(drawer()).toHaveFocus();
    expect(card()).toBeTruthy();
    await userEvent.tab();
    const [first] = within(
      screen.getByRole("navigation", { name: "Sections" }),
    ).getAllByRole("link");
    expect(first).toHaveFocus();
    expect(card()).toBeNull();
  });
});

describe("with something not saved", () => {
  const edit = () =>
    fireEvent.change(screen.getByLabelText(/^Name/), {
      target: { value: "Wally Example" },
    });
  const question = () => screen.findByRole<HTMLDialogElement>("alertdialog");

  test.each(["Profile", "Settings", "Sign out"] as const)(
    "%s closes the menu, asks, and staying keeps the text",
    async (name) => {
      show("?screen=people");
      edit();
      await open();
      await press(row(name));
      await question();
      expect(card()).toBeNull();
      await press(screen.getByRole("button", { name: "Keep editing" }));
      await waitFor(() => expect(account()).toHaveFocus());
      expect(screen.getByLabelText(/^Name/)).toHaveValue("Wally Example");
    },
  );

  test("a section closes the menu, asks, and has the focus back", async () => {
    server.me = {
      ...MABEL,
      permissions: [...MABEL.permissions, "businesses.read"],
    };
    show("?screen=people");
    edit();
    await open();
    const customers = screen.getByRole("link", { name: "Customers" });
    customers.focus();
    await press(customers);
    await question();
    expect(card()).toBeNull();
    await press(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(customers).toHaveFocus());
    expect(title("People")).toBeTruthy();
  });

  test("a section clicked without getting the focus, as in Safari, gives it to the button", async () => {
    server.me = {
      ...MABEL,
      permissions: [...MABEL.permissions, "businesses.read"],
    };
    show("?screen=people");
    edit();
    await open();
    await press(screen.getByRole("link", { name: "Customers" }));
    await question();
    expect(card()).toBeNull();
    await press(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(account()).toHaveFocus());
    expect(title("People")).toBeTruthy();
  });

  test("Sign out asks about the time clock and then the text", async () => {
    show("?screen=people");
    edit();
    void trackPunch(() => new Promise(() => {}));
    await open();
    await press(row("Sign out"));
    await press(await screen.findByRole("button", { name: "Stay signed in" }));
    await waitFor(() => expect(account()).toHaveFocus());

    await open();
    await press(row("Sign out"));
    await press(await screen.findByRole("button", { name: "Sign out anyway" }));
    await press(await screen.findByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(account()).toHaveFocus());
    expect(card()).toBeNull();
  });
});

describe("the drawer, which leaves Settings to the menu", () => {
  test("on the Settings page starts on a section it shows", async () => {
    show("?screen=settings");
    await press(drawer());
    expect(screen.getByRole("link", { name: "People" })).toHaveFocus();
  });

  test("with no section to show leaves the focus on its button", async () => {
    server.me = { ...MABEL, permissions: ["settings.shop"] };
    show();
    expect(title("Settings")).toBeTruthy();
    await press(drawer());
    expect(drawer()).toHaveFocus();
  });
});
