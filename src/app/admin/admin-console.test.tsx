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
import "@/instrumentation-client";
import { listenFirst } from "@/lib/first-popstate";
import { PERMISSIONS } from "../../../convex/lib/permissions";
import AdminConsole from "./admin-console";
import { startSession, trackPunch } from "./unsaved-changes";

/** What the server answers, and what it was asked to change. */
const server = vi.hoisted(() => ({
  me: null as unknown,
  /** Answers for the time clock, by query name. */
  answers: {} as Record<string, unknown>,
  calls: [] as { name: string; args: unknown }[],
  failure: null as Error | null,
  never: false,
  /** Holds every change back until it settles. */
  wait: null as Promise<void> | null,
  /** What a change returns. */
  result: null as unknown,
  /** How many changes are on their way. */
  sending: 0,
}));

/** How many more writes the browser takes. Safari refuses many in a row. */
const writes = vi.hoisted(() => {
  const writes = { left: Number.POSITIVE_INFINITY };
  // Before `keep-entry.ts` loads, which takes this for the browser's own.
  const write = window.history.replaceState.bind(window.history);
  window.history.replaceState = (...entry) => {
    if (writes.left === 0) throw new DOMException("too many", "SecurityError");
    writes.left--;
    write(...entry);
  };
  return writes;
});

vi.mock("convex/react", () => ({
  // Null is an answer: a record that is not there.
  useQuery: (fn: FunctionReference<"query">) => {
    const name = getFunctionName(fn);
    return name in server.answers ? server.answers[name] : server.me;
  },
  useAction: () => async () => null,
  useMutation: (fn: FunctionReference<"mutation">) => async (args: unknown) => {
    server.calls.push({ name: getFunctionName(fn), args });
    if (server.failure) throw server.failure;
    if (server.never) return new Promise(() => {});
    await server.wait;
    return server.result;
  },
  useConvexConnectionState: () => ({ inflightMutations: server.sending }),
}));

const signedInAs = (token: string) =>
  window.sessionStorage.setItem("tsws_admin_session", token);

/** Next.js has started, and shows the console. */
const nextStarted = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: {} };

beforeEach(() => {
  writes.left = Number.POSITIVE_INFINITY;
  window.history.replaceState(nextStarted, "", "/admin");
  window.history.replaceState(null, "");
  // No permissions, so no section opens and only the shell is on screen.
  server.me = { id: "eli", role: "employee", permissions: [] };
  server.calls = [];
  server.failure = null;
  server.never = false;
  server.wait = null;
  server.result = null;
  server.sending = 0;
  server.answers = {};
  signedInAs("the-token");
});

afterEach(() => {
  cleanup();
  // Forgets a punch or question the test left open, as a new sign-in does.
  startSession();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test.each([
  ["alone", [], "Restore", "Example Mill is restored."],
  [
    "with a job",
    [{ kind: "job", id: "j1", label: "J-1", about: "Rail", status: "queued" }],
    "Restore all",
    "Example Mill is restored, with all that was archived with it.",
  ],
])(
  "a customer restored %s says what came back",
  async (_, records, button, text) => {
    server.me = {
      id: "me",
      role: "owner",
      permissions: ["businesses.read", "businesses.write"],
    };
    server.answers = {
      "archive:preview": {
        label: "Example Mill",
        archived: true,
        plan: {
          records,
          unpaidCents: 0,
          clockedIn: [],
          blockers: [],
          seen: "first",
        },
      },
      "customers:get": {
        customer: { _id: "c1", kind: "company", name: "Example Mill" },
        contacts: [],
        history: [],
        jobs: [],
        quotes: [],
        invoices: [],
        packingSlips: [],
      },
      "history:list": { rows: [], more: false },
    };
    window.history.replaceState(
      null,
      "",
      "/admin?screen=archiveCustomer&id=c1",
    );
    render(<AdminConsole />);
    fireEvent.change(screen.getByLabelText(/^Reason/), {
      target: { value: "They called again" },
    });
    fireEvent.click(screen.getByRole("button", { name: button }));
    expect(await screen.findByText(text)).toHaveRole("status");
  },
);

describe("the invoice list", () => {
  /** Signs in someone holding `permissions`, on a server that refuses the
   * customers without `businesses.read`, as the real one does. */
  const allow = (permissions: string[]) => {
    server.me = { id: "me", role: "employee", permissions };
    server.answers = {
      "invoices:list": [
        {
          _id: "i1",
          number: "TSWS-1",
          status: "sent",
          customerId: "c1",
          customerName: "Example Mill",
          jobTitle: "Rail",
          issuedAt: 0,
          archived: false,
          totals: { totalCents: 25000, balanceCents: 25000, paidCents: 0 },
        },
      ],
      get "customers:list"() {
        if (!permissions.includes("businesses.read")) {
          throw new Error("You do not have access to that.");
        }
        return [{ _id: "c1", name: "Example Mill", status: "active" }];
      },
    };
  };
  const open = (permissions: string[]) => {
    allow(permissions);
    window.history.replaceState(null, "", "/admin?screen=invoices");
    return render(<AdminConsole />);
  };
  const box = () =>
    screen.queryByRole("region", { name: "Start a new invoice" });

  test("opens without the customers for someone who may not read them, and offers the box to someone who may", () => {
    const { unmount } = open(["financials.read", "financials.write"]);
    expect(screen.getByRole("link", { name: /TSWS-1/ })).toBeVisible();
    expect(screen.getByText("Outstanding")).toBeVisible();
    expect(box()).toBeNull();
    unmount();

    open(["financials.read", "financials.write", "businesses.read"]);
    expect(screen.getByRole("link", { name: /TSWS-1/ })).toBeVisible();
    expect(box()).toBeVisible();
  });

  test("stays, without the box, when the customers are denied to someone who has it open", () => {
    const { rerender } = open(["financials.read", "businesses.read"]);
    expect(box()).toBeVisible();

    allow(["financials.read"]);
    rerender(<AdminConsole />);
    expect(screen.getByRole("link", { name: /TSWS-1/ })).toBeVisible();
    expect(box()).toBeNull();
  });
});

describe.each([
  {
    list: "packing slip",
    at: "slips",
    query: "packingSlips:list",
    record: { shipToName: "Example Mill", lineItems: [], shippedAt: 0 },
    box: ["region", "Start a new packing slip"],
    empty: "Make this from the invoice when something ships.",
  },
  {
    list: "job",
    at: "jobs",
    query: "jobs:list",
    record: { title: "Rail", status: "lead", dueAt: null, crew: [] },
    box: ["form", "Start a job"],
    empty: "Jobs this account is put on show up here.",
  },
] as const)("the $list list", ({ at, query, record, box, empty }) => {
  const without = ["jobs.read.all", "jobs.write"];
  /** Signs in someone holding `permissions`, on a server that refuses the
   * customers without `businesses.read`, as the real one does. */
  const allow = (permissions: string[], rows: object[]) => {
    server.me = { id: "me", role: "employee", permissions };
    server.answers = {
      [query]: rows,
      get "customers:list"() {
        if (!permissions.includes("businesses.read")) {
          throw new Error("You do not have access to that.");
        }
        return [
          {
            _id: "c1",
            name: "Example Mill",
            kind: "company",
            status: "active",
          },
        ];
      },
      "customers:activeContacts": [],
    };
  };
  const row = {
    _id: "r1",
    number: "TSWS-1",
    customerId: "c1",
    customerName: "Example Mill",
    archived: false,
    ...record,
  };
  const open = (permissions: string[], rows: object[] = [row]) => {
    allow(permissions, rows);
    window.history.replaceState(null, "", `/admin?screen=${at}`);
    return render(<AdminConsole />);
  };
  const start = () => screen.queryByRole(box[0], { name: box[1] });

  test("opens without the customers for someone who may not read them, and offers the box to someone who may", () => {
    const { unmount } = open(without);
    expect(screen.getByRole("link", { name: /TSWS-1/ })).toBeVisible();
    expect(start()).toBeNull();
    unmount();

    open([...without, "businesses.read"]);
    expect(screen.getByRole("link", { name: /TSWS-1/ })).toBeVisible();
    expect(start()).toBeVisible();
  });

  test("stays, without the box, when the customers are denied to someone who has it open", () => {
    const { rerender } = open([...without, "businesses.read"]);
    expect(start()).toBeVisible();

    allow(without, [row]);
    rerender(<AdminConsole />);
    expect(screen.getByRole("link", { name: /TSWS-1/ })).toBeVisible();
    expect(start()).toBeNull();
  });

  test("does not point at the box when it is empty and the box is not there", () => {
    open(without, []);
    expect(screen.getByText(empty)).toBeVisible();
  });
});

test("Back from a person returns to the list of people", async () => {
  server.me = { id: "me", role: "owner", permissions: ["users.read"] };
  server.answers = {
    "people:list": [
      {
        id: "eli",
        email: "eli@example.com",
        role: "employee",
        name: "Eli Park",
        title: null,
        status: "active",
        supervisorId: null,
        linkExpiresAt: null,
        overrides: [],
      },
    ],
  };
  render(<AdminConsole />);
  fireEvent.click(screen.getByRole("link", { name: "People" }));
  fireEvent.click(await screen.findByRole("link", { name: /Eli Park/ }));
  expect(await screen.findByRole("heading", { name: "Eli Park" })).toBeTruthy();

  window.history.back();
  expect(await screen.findByRole("heading", { name: "People" })).toBeTruthy();
  expect(screen.getByRole("link", { name: /Eli Park/ })).toBeTruthy();
});

describe("opening a link", () => {
  const QUOTE = {
    _creationTime: Date.UTC(2027, 0, 8),
    customerName: "Example Mill",
    issuedAt: Date.UTC(2027, 0, 8),
    validUntil: Date.UTC(2027, 0, 15),
    status: "draft",
    standing: "draft",
    jobTitle: null,
    totals: { totalCents: 0 },
    archived: false,
  };
  const ELI = {
    id: "eli",
    email: "eli@example.com",
    role: "employee",
    name: "Eli Park",
    title: null,
    status: "invited",
    supervisorId: null,
    linkExpiresAt: null,
    overrides: [],
  };
  const address = () =>
    Object.fromEntries(new URLSearchParams(location.search));
  beforeEach(() => {
    server.me = {
      id: "me",
      role: "owner",
      permissions: ["financials.read", "financials.write", "users.read"],
    };
    server.answers = {
      "people:list": [],
      "customers:list": [],
      "invoices:list": [],
      "shopQuotes:list": [
        { ...QUOTE, _id: "q1", number: "TSWS-Q-1" },
        { ...QUOTE, _id: "q2", number: "TSWS-Q-2", archived: true },
      ],
    };
  });

  test("shows its screen and filter after signing in", async () => {
    window.sessionStorage.clear();
    window.history.replaceState(
      null,
      "",
      "/admin?screen=quotes&show=archived&q=mill",
    );
    server.result = { ok: true, token: "the-token" };
    render(<AdminConsole />);
    expect(address().q).toBe("mill");
    await userEvent.type(screen.getByLabelText("Email"), "ana@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "a long password");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("link", { name: /TSWS-Q-2/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /TSWS-Q-1/ })).toBeNull();
    expect(address().q).toBe("mill");
  });

  test("to the archived ones opens the usual list for someone who may not archive them", async () => {
    server.me = { id: "me", role: "hr", permissions: ["financials.read"] };
    window.history.replaceState(null, "", "/admin?screen=quotes&show=archived");
    render(<AdminConsole />);
    expect(screen.getByRole("link", { name: /TSWS-Q-1/ })).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    await waitFor(() => expect(address()).toEqual({ screen: "quotes" }));
  });

  test("to a screen this account may not see opens its own first screen", () => {
    server.me = {
      id: "me",
      role: "manager",
      permissions: ["users.read", "time.own"],
    };
    window.history.replaceState(null, "", "/admin?screen=quote&id=q1");
    render(<AdminConsole />);
    expect(screen.getByRole("heading", { name: "People" })).toBeTruthy();
    expect(address()).toEqual({ screen: "people" });
    // Without a word it would look as if the link was wrong.
    const why = () => screen.queryByText(/^Your account can't open that page/);
    expect(why()).toHaveRole("status");
    fireEvent.click(screen.getByRole("link", { name: "Time" }));
    expect(why()).toBeNull();
  });

  test("to the archiving of a record needs reading it and archiving it", () => {
    server.me = { id: "me", role: "employee", permissions: ["jobs.read.all"] };
    server.answers["jobs:list"] = [];
    server.answers["archive:preview"] = {
      label: "TSWS-J-010127",
      archived: false,
      plan: { refused: "Too many for one go." },
    };
    window.history.replaceState(null, "", "/admin?screen=archiveJob&id=j1");
    const { unmount } = render(<AdminConsole />);
    expect(screen.getByRole("heading", { name: "Jobs" })).toBeTruthy();
    expect(address()).toEqual({ screen: "jobs" });
    expect(screen.queryByText(/^Archive job/)).toBeNull();
    unmount();

    server.me = {
      id: "me",
      role: "employee",
      permissions: ["jobs.read.all", "businesses.write"],
    };
    window.history.replaceState(
      null,
      "",
      "/admin?screen=archiveCustomer&id=c1",
    );
    const customer = render(<AdminConsole />);
    expect(screen.queryByText(/^Archive customer/)).toBeNull();
    customer.unmount();

    server.me = {
      id: "me",
      role: "owner",
      permissions: ["jobs.read.all", "jobs.write"],
    };
    window.history.replaceState(null, "", "/admin?screen=archiveJob&id=j1");
    render(<AdminConsole />);
    expect(
      screen.getByRole("heading", { name: "Archive job TSWS-J-010127" }),
    ).toBeTruthy();
  });

  test.each([
    ["screen=quotes&id=q1&show=nope", { screen: "quotes" }],
    ["screen=people&id=nobody", { screen: "people" }],
  ])(
    "what its screen does not use goes from the address: %s",
    async (search, left) => {
      window.history.replaceState(null, "", `/admin?${search}`);
      render(<AdminConsole />);
      await waitFor(() => expect(address()).toEqual(left));
    },
  );

  test("the way back from a resource keeps the search it was found with, also after a reload", async () => {
    server.me = { ...(server.me as object), seesResources: true };
    const gate = {
      id: "r1",
      name: "Weld a gate",
      description: "",
      kind: "link",
    };
    server.answers = {
      "resources:list": {
        canManage: false,
        rows: [{ ...gate, topic: "Jobs and quotes", sharedWith: null }],
      },
      "resources:get": { ...gate, url: "https://example.com", manage: null },
    };
    window.history.replaceState(null, "", "/admin?screen=resources&q=weld");
    const before = render(<AdminConsole />);
    fireEvent.click(screen.getByRole("link", { name: /Weld a gate/ }));
    before.unmount();
    render(<AdminConsole />);
    const back = within(screen.getByRole("main")).getByRole("link", {
      name: "Resources",
    });
    fireEvent.click(back);
    expect(address()).toEqual({ screen: "resources", q: "weld" });

    // A held key would ask for more changes than Safari allows.
    const written = vi.spyOn(window.history, "replaceState");
    const box = screen.getByLabelText("Search resources");
    for (let i = 0; i < 150; i++) {
      fireEvent.change(box, { target: { value: "gate".repeat((i % 2) + 1) } });
    }
    expect(written.mock.calls.length).toBeLessThan(100);
  });

  test("a filter goes in the address, without another step for Back", async () => {
    window.history.replaceState(null, "", "/admin?key=abc&screen=quotes");
    render(<AdminConsole />);
    const steps = window.history.length;
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.change(screen.getByLabelText("Search quotes"), {
      target: { value: "q-2" },
    });
    expect(address()).toEqual({
      key: "abc",
      screen: "quotes",
      q: "q-2",
      archived: "true",
    });
    expect(window.history.length).toBe(steps);
    fireEvent.click(screen.getAllByRole("button", { name: "Clear all" })[0]!);
    expect(address()).toEqual({
      key: "abc",
      screen: "quotes",
      archived: "true",
    });
  });

  test("going back from a person opens the list as it was filtered", async () => {
    server.answers["people:list"] = [ELI];
    window.history.replaceState(
      null,
      "",
      "/admin?screen=people&q=park&status=invited",
    );
    render(<AdminConsole />);
    const asked = address();
    fireEvent.click(screen.getByRole("link", { name: /Eli Park/ }));
    expect(address()).toEqual({ screen: "people", id: "eli" });
    fireEvent.click(screen.getByRole("link", { name: "All people" }));
    expect(address()).toEqual(asked);
  });

  test.each([
    ["job", "jobs:get", "All jobs", "jobs"],
    ["request", "adminQuotes:get", "All quote requests", "requests"],
    ["quote", "shopQuotes:get", "All quotes", "quotes"],
    ["invoice", "invoices:get", "All invoices", "invoices"],
    ["slip", "packingSlips:get", "All packing slips", "slips"],
    ["customer", "customers:get", "All customers", "customers"],
    ["people", "people:list", "All people", "people"],
    ["resource", "resources:get", "Resources", "resources"],
  ])(
    "the link back from a %s has the list's filters, for a new tab",
    (screenName, query, label, list) => {
      server.me = {
        id: "me",
        role: "owner",
        permissions: PERMISSIONS,
        seesResources: true,
      };
      // Only a person needs to be there for the link to be drawn.
      server.answers[query] = screenName === "people" ? [ELI] : null;
      window.history.replaceState(
        {
          adminViewer: "me",
          adminAt: 1,
          adminLists: { [list]: { name: list, q: "park" } },
        },
        "",
        `/admin?screen=${screenName}&id=eli`,
      );
      render(<AdminConsole />);
      const link = within(
        screen.getByRole("main"),
      ).getByRole<HTMLAnchorElement>("link", { name: label });
      expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({
        screen: list,
        q: "park",
      });
      fireEvent.click(link);
      expect(address()).toEqual({ screen: list, q: "park" });
    },
  );

  test("a click with a key held is left to the browser, for a new tab", () => {
    window.history.replaceState(null, "", "/admin?screen=quotes");
    render(<AdminConsole />);
    const link = screen.getByRole("link", { name: "People" });
    const click = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      metaKey: true,
    });
    // jsdom cannot open the tab itself; this only stops it from trying.
    window.addEventListener("click", (e) => e.preventDefault(), { once: true });
    act(() => void link.dispatchEvent(click));
    expect(address()).toEqual({ screen: "quotes" });
  });
});

test("a change still on its way after two seconds says so on any screen", async () => {
  server.sending = 1;
  render(<AdminConsole />);
  expect(screen.queryByText(/^Not saved yet/)).toBeNull();
  expect(
    await screen.findByText(/^Not saved yet/, undefined, { timeout: 3_000 }),
  ).toBeTruthy();
});

test("a waiting punch does not hide that notice away from the time clock", async () => {
  server.sending = 1;
  void trackPunch(() => new Promise(() => {}));
  render(<AdminConsole />);
  expect(
    await screen.findByText(/^Not saved yet/, undefined, { timeout: 3_000 }),
  ).toBeTruthy();
});

test("says so once nothing waits any more, and stops at the next change", async () => {
  server.sending = 1;
  const { rerender } = render(<AdminConsole />);
  await screen.findByText(/^Not saved yet/, undefined, { timeout: 3_000 });
  server.sending = 0;
  rerender(<AdminConsole />);
  expect(await screen.findByText(/^Nothing is waiting/)).toBeTruthy();
  server.sending = 1;
  rerender(<AdminConsole />);
  expect(screen.queryByText(/^Nothing is waiting/)).toBeNull();
});

test("Escape on a question over the phone menu leaves the menu open", async () => {
  // Never saves, so Sign out has something to ask about.
  server.never = true;
  render(<AdminConsole />);
  const menu = screen.getByRole("button", { name: "Menu" });
  fireEvent.click(menu);
  void trackPunch(() => new Promise(() => {}));
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  const question = await screen.findByRole<HTMLDialogElement>("alertdialog");

  // A browser sends the page the key, then closes the dialog.
  fireEvent.keyDown(question, { key: "Escape" });
  act(() => question.close());
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(menu).toHaveAttribute("aria-expanded", "true");
  await userEvent.keyboard("{Escape}");
  expect(menu).toHaveAttribute("aria-expanded", "false");
});

describe("signing out", () => {
  test("ends the session on the server, not only in this tab", async () => {
    render(<AdminConsole />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(server.calls).toEqual([
      { name: "auth:logout", args: { token: "the-token" } },
    ]);
    // The button that had the focus is gone.
    expect(screen.getByRole("heading", { name: "Shop admin" })).toHaveFocus();
    expect(window.sessionStorage.length).toBe(0);
  });

  test("leaves no search in the address or the history", async () => {
    render(<AdminConsole />);
    const lists = { customers: { name: "customers", q: "555-0120" } };
    window.history.replaceState(
      { ...window.history.state, adminLists: lists },
      "",
      "/admin?key=abc&screen=customers&q=555-0120&sort=highest",
    );
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(window.location.search).toBe(
      "?key=abc&screen=customers&sort=highest",
    );
    expect(window.history.state).not.toHaveProperty("adminLists");
  });

  describe("without anyone asking", () => {
    const searched = (page: number) =>
      window.history.pushState(
        {
          adminViewer: "eli",
          adminLists: { customers: { name: "customers", q: "555-0120" } },
          page,
        },
        "",
        `/admin?screen=customers&q=555-0120&page=${page}`,
      );
    const shown = () => ({
      address: window.location.search,
      lists: window.history.state.adminLists,
    });
    const clean = (page: number) => ({
      address: `?screen=customers&page=${page}`,
      lists: undefined,
    });
    const back = async (page: number) => {
      window.history.back();
      await waitFor(() => expect(window.history.state.page).toBe(page));
    };

    test("leaves no search until the next person's console opens", async () => {
      for (const page of [1, 2, 3]) searched(page);
      // After a reload, before the server says who is signed in.
      server.me = undefined;
      const { rerender } = render(<AdminConsole />);
      expect(shown().address).toBe("?screen=customers&q=555-0120&page=3");

      server.me = null;
      rerender(<AdminConsole />);
      expect(screen.getByRole("heading", { name: "Shop admin" })).toBeTruthy();
      expect(shown()).toEqual(clean(3));
      await back(2);
      expect(shown()).toEqual(clean(2));

      // Signed in, but who it is has not arrived yet.
      server.me = undefined;
      server.result = { ok: true, token: "another-token" };
      await userEvent.type(screen.getByLabelText("Email"), "ana@example.com");
      await userEvent.type(screen.getByLabelText("Password"), "a password");
      await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
      expect(screen.queryByLabelText("Email")).toBeNull();
      await back(1);
      expect(shown()).toEqual(clean(1));
    });

    /** What Next.js does to an entry on Back, and once more, without what was
     * in it, when it had to fetch the page anew. */
    const nextRewrites = (address: string, kept = {}) =>
      window.history.replaceState(
        { ...kept, __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: {} },
        "",
        address,
      );

    test.each([
      ["its owner gets it back", "eli", "?screen=customers&page=1&q=555-0120"],
      ["someone else does not", "ana", "?screen=customers&page=1"],
    ])(
      "Back before the server says who it is hides it: %s",
      async (_, id, then) => {
        for (const page of [1, 2]) searched(page);
        server.me = undefined;
        const { rerender } = render(<AdminConsole />);
        await back(1);
        const waiting = { ...clean(1), lists: expect.anything() };
        expect(shown()).toEqual(waiting);
        const trees = [1, 2].map(() => {
          nextRewrites(shown().address);
          expect(shown()).toEqual(waiting);
          expect(window.history.state.adminSearch).toBe("555-0120");
          return window.history.state.__PRIVATE_NEXTJS_INTERNALS_TREE;
        });
        expect(trees[0]).not.toBe(trees[1]);

        server.me = { id, role: "manager", permissions: ["businesses.read"] };
        server.answers = {
          "customers:list": [{ _id: "c1", name: "A", status: "active" }],
        };
        rerender(<AdminConsole />);
        expect(shown().address).toBe(then);
        expect(screen.getByLabelText("Search customers")).toHaveProperty(
          "value",
          id === "eli" ? "555-0120" : "",
        );
        nextRewrites("/contact");
        expect(window.location.pathname).toBe("/contact");
        expect(window.history.state.adminViewer).toBeUndefined();
      },
    );

    test("takes it off an entry that Next.js rewrote, but not off a link", () => {
      server.me = null;
      searched(1);
      nextRewrites(shown().address);
      render(<AdminConsole />);
      expect(shown().address).toBe("?screen=customers&page=1");
      cleanup();

      window.history.pushState({}, "", "/admin");
      nextRewrites("/admin?screen=customers&q=555-0120");
      render(<AdminConsole />);
      expect(shown().address).toBe("?screen=customers&q=555-0120");
    });

    test.each([
      ["someone else", { id: "ana", role: "employee", permissions: [] }],
      ["nobody", null],
      ["an account that still loads", undefined],
    ])("the last write that Safari allows takes it out: %s", async (_, me) => {
      const failed = (event: ErrorEvent) => event.preventDefault();
      window.addEventListener("error", failed);
      for (const left of [2, 1, 0]) {
        signedInAs("the-token");
        server.me = me;
        // Page 1 is from before a reload, so Next.js would fetch it.
        for (const page of [1, 2]) searched(page);
        nextRewrites(shown().address, window.history.state);
        const tree = window.history.state.__PRIVATE_NEXTJS_INTERNALS_TREE;
        render(<AdminConsole />);
        const next = vi.fn();
        window.addEventListener("popstate", next);
        writes.left = left;
        await back(1);
        writes.left = Number.POSITIVE_INFINITY;
        window.removeEventListener("popstate", next);

        // With no write left nothing can take it out.
        const { address } = shown();
        expect(address.includes("555-0120")).toBe(left === 0);
        if (left > 0 && me !== undefined) expect(shown()).toEqual(clean(1));
        // Next.js still has nothing to fetch.
        expect(next).toHaveBeenCalledOnce();
        expect(
          next.mock.calls[0]?.[0].state.__PRIVATE_NEXTJS_INTERNALS_TREE,
        ).toEqual(tree);
        cleanup();
      }
      window.removeEventListener("error", failed);
    });

    describe("a waiting search in an entry without an owner", () => {
      const orphan = () =>
        window.history.pushState(
          { adminSearch: "555-0120", page: 1 },
          "",
          "/admin?screen=customers",
        );

      test("goes when the sign-in form opens", () => {
        orphan();
        server.me = null;
        render(<AdminConsole />);
        expect(window.history.state).toEqual({ page: 1 });
      });

      test("is nobody's search, and a link keeps its own", async () => {
        orphan();
        window.history.pushState({ page: 2 }, "", "/admin?screen=customers");
        server.me = {
          id: "ana",
          role: "manager",
          permissions: ["businesses.read"],
        };
        server.answers = {
          "customers:list": [{ _id: "c1", name: "A", status: "active" }],
        };
        const { unmount } = render(<AdminConsole />);
        const box = () =>
          screen.getByLabelText<HTMLInputElement>("Search customers").value;
        await back(1);
        expect(box()).toBe("");
        expect(JSON.stringify(window.history.state)).not.toContain("555-0120");
        unmount();
        orphan();
        render(<AdminConsole />);
        expect(box()).toBe("");
        expect(JSON.stringify(window.history.state)).not.toContain("555-0120");
        cleanup();
        window.history.pushState({}, "", "/admin?screen=customers&q=steel");
        render(<AdminConsole />);
        expect(box()).toBe("steel");
        expect(shown().address).toContain("q=steel");
      });
    });

    test("a late answer to Next.js does not bring it back", () => {
      searched(1);
      const { address } = shown();
      server.me = null;
      render(<AdminConsole />);
      for (const kept of [window.history.state, {}]) {
        nextRewrites(address, kept);
        expect(shown()).toEqual({
          address: "?screen=customers&page=1",
          lists: undefined,
        });
      }
    });

    /** What Next.js hears of Back or Forward: the address, the entry, and
     * whether it is the browser's own event. */
    const nextHears = async (page: number, first = vi.fn()) => {
      const heard: unknown[] = [];
      const next = ({ state, isTrusted }: PopStateEvent) =>
        heard.push(window.location.search, state, isTrusted);
      window.addEventListener("popstate", next);
      const stop = listenFirst(first);
      window.history.go(page - window.history.state.page);
      await waitFor(() => expect(window.history.state.page).toBe(page));
      stop();
      window.removeEventListener("popstate", next);
      expect(first).toHaveBeenCalledOnce();
      return heard;
    };

    test("Back tells Next.js that it shows the page already, so it fetches nothing", async () => {
      window.history.pushState({ page: 0 }, "", "/admin?screen=jobs");
      for (const page of [1, 2]) searched(page);
      nextRewrites(shown().address, window.history.state);
      const tree = window.history.state.__PRIVATE_NEXTJS_INTERNALS_TREE;
      const [address, state] = await nextHears(1);
      expect(address).toBe("?screen=customers&q=555-0120&page=1");
      expect(state).toEqual({
        adminViewer: "eli",
        adminLists: shown().lists,
        page: 1,
        __NA: true,
        __PRIVATE_NEXTJS_INTERNALS_TREE: tree,
      });
      expect(window.history.state).toEqual(state);
      expect(shown()).toEqual({ address, lists: expect.anything() });
      // Nothing to put right: Safari allows few writes in a row.
      expect((await nextHears(2))[2]).toBe(true);
      // The console's own write can be refused, by Safari too.
      window.history.replaceState(
        {
          ...window.history.state,
          __NA: true,
          __PRIVATE_NEXTJS_INTERNALS_TREE: "another",
        },
        "",
      );
      const failed = vi.fn((event: ErrorEvent) => event.preventDefault());
      window.addEventListener("error", failed);
      const refused = vi.fn(() => {
        throw new DOMException("too many", "SecurityError");
      });
      const [, told] = await nextHears(1, refused);
      window.removeEventListener("error", failed);
      expect(failed).toHaveBeenCalledOnce();
      expect(told).toEqual(window.history.state);
      // Nobody's.
      const link = ["?screen=jobs", { page: 0 }, true];
      expect(await nextHears(0)).toEqual(link);
    });

    describe("Back to it while Next.js shows something else", () => {
      const refuse = () => {
        throw new DOMException("too many", "SecurityError");
      };
      const waits = {
        adminViewer: "eli",
        adminLists: { customers: { name: "customers", q: "555-0120" } },
        page: 1,
        adminSearch: "555-0120",
      };
      const NA = { __NA: true };
      const searchedInNext = () => {
        searched(1);
        window.history.replaceState({ ...window.history.state, ...NA }, "");
      };
      /** The browser's page load, by the entry it was for. */
      const loadedFor = (url: string, key = "before") =>
        vi.stubGlobal("navigation", {
          activation: { entry: { key, url: new URL(url, location.href).href } },
          currentEntry: { key: "here" },
        });
      const elsewhere = () => {
        window.history.pushState({}, "", "/contact");
        nextRewrites("/contact", { page: 2 });
      };
      const fromAnotherPage = async () => {
        loadedFor("/admin");
        searchedInNext();
        elsewhere();
        const [address] = await nextHears(1);
        expect(address).toBe("?screen=customers&page=1");
        expect(window.history.state).toEqual({ ...waits, ...NA });
      };
      /** Loads the code anew, on an entry that Back went to before it ran. */
      const loadsOn = async (...load: Parameters<typeof loadedFor>) => {
        loadedFor(...load);
        vi.resetModules();
        await import("@/lib/first-popstate");
      };

      test("Next.js fetches it without the search, and its owner gets it back", async () => {
        await fromAnotherPage();
        server.me = {
          id: "eli",
          role: "manager",
          permissions: ["businesses.read"],
        };
        server.answers = {
          "customers:list": [
            { _id: "c1", name: "Example Mill", status: "active" },
          ],
        };
        render(<AdminConsole />);
        expect(shown().address).toContain("q=555-0120");
        expect(screen.getByLabelText("Search customers")).toHaveProperty(
          "value",
          "555-0120",
        );
        expect(window.history.state.adminSearch).toBeUndefined();
      });

      test.each([
        ["nobody", null],
        ["someone else", { id: "ana", role: "employee", permissions: [] }],
      ])("%s does not get it", async (_, me) => {
        await fromAnotherPage();
        server.me = me;
        render(<AdminConsole />);
        expect(window.location.href).not.toContain("555-0120");
        expect(JSON.stringify(window.history.state)).not.toContain("555-0120");
      });

      test("but leaves a link alone, and an entry without a search", async () => {
        const link = "/admin?screen=customers&q=steel";
        window.history.pushState({ page: -1 }, "", link);
        const state = { adminViewer: "eli", page: 0 };
        window.history.pushState(state, "", "/admin?screen=jobs");
        await fromAnotherPage();
        expect(await nextHears(0)).toEqual(["?screen=jobs", state, true]);
        expect(window.history.state).toEqual(state);
        expect((await nextHears(-1))[0]).toBe("?screen=customers&q=steel");
        expect(window.history.state).toEqual({ page: -1 });
      });

      test("but not once Next.js has opened the console", async () => {
        await fromAnotherPage();
        const write = { ...NA, __PRIVATE_NEXTJS_INTERNALS_TREE: {} };
        window.history.pushState(write, "", "/admin");
        for (const page of [2, 3]) searched(page);
        expect((await nextHears(2))[0]).toContain("q=555-0120");
      });

      test("and still says whose it is when Safari refuses the write", async () => {
        searched(0);
        await fromAnotherPage();
        vi.spyOn(window.history, "replaceState").mockImplementation(refuse);
        await nextHears(0);
        expect(window.history.state.adminViewer).toBe("eli");
      });

      test("Next.js has nothing to fetch when Safari refuses to describe it", async () => {
        searched(1);
        searched(2);
        vi.spyOn(window.history, "replaceState").mockImplementation(refuse);
        vi.resetModules();
        await import("@/lib/first-popstate");
        const tree = { __PRIVATE_NEXTJS_INTERNALS_TREE: "another" };
        const write = { __NA: true, ...tree };
        expect(() => window.history.replaceState(write, "")).toThrow();
        expect((await nextHears(1)).at(-2)).toMatchObject(tree);
      });

      test("a Back from before this code ran, to another page", async () => {
        searchedInNext();
        const before = window.history.state;
        await loadsOn("/contact", "here");
        expect(window.history.state).toEqual(before);
        await loadsOn("/contact");
        expect(shown().address).toBe("?screen=customers&page=1");
        expect(window.history.state).toEqual({ ...waits, ...NA });
      });

      test("a Back while the console loads has Next.js describe it, not fetch it", async () => {
        searchedInNext();
        await loadsOn("/admin?screen=time");
        expect(window.history.state).toEqual(waits);

        nextRewrites("/admin?screen=time");
        expect(shown().address).toBe("?screen=customers&page=1");
        expect(window.history.state).toMatchObject({ ...waits, ...NA });
      });
    });
  });

  test("still leaves the console when the server cannot be reached", async () => {
    server.failure = new Error("offline");
    render(<AdminConsole />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(server.calls).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Shop admin" })).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  });

  test("does not wait for a server that never answers", async () => {
    server.never = true;
    render(<AdminConsole />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(server.calls).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Shop admin" })).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  });

  describe("with a clock out on its way", () => {
    let locationFails = () => {};
    beforeEach(() => {
      server.me = {
        id: "eli",
        role: "employee",
        permissions: ["time.own", "jobs.read.assigned"],
      };
      const since = Date.now() - 3_600_000;
      server.answers = {
        "jobs:list": [],
        "timeClock:myJobs": [],
        "timeClock:myDay": {
          open: { kind: "shop", job: null, since, shiftStartedAt: since },
          resume: null,
          longOpenShift: false,
          todayWorkedMinutes: 60,
          todayBreakMinutes: 0,
          weekWorkedMinutes: 60,
        },
      };
      vi.stubGlobal("navigator", {
        ...window.navigator,
        geolocation: {
          getCurrentPosition: (_ok: unknown, failed: (e: object) => void) => {
            locationFails = () => failed({ code: 3, TIMEOUT: 3 });
          },
        },
      });
    });

    const press = (name: string) =>
      fireEvent.click(
        screen.queryByRole("link", { name }) ??
          screen.getByRole("button", { name }),
      );
    const clockOutButton = () =>
      screen.getByRole("button", { name: "Clock out" });
    /** A button keeps the focus while its punch is saved, so it is not off. */
    const waits = (button: HTMLElement) =>
      button.getAttribute("aria-busy") === "true";
    const closingTheTabAsks = () =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const called = () => server.calls.map((call) => call.name);

    test("sends it at once and adds the location when it comes", async () => {
      server.result = "shift-1";
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      expect(server.calls).toEqual([
        { name: "timeClock:clockOut", args: { token: "the-token" } },
      ]);

      await waitFor(() => expect(waits(clockOutButton())).toBe(false));
      locationFails();
      await waitFor(() => expect(server.calls).toHaveLength(2));
      expect(server.calls[1]).toEqual({
        name: "timeClock:addPunchLocation",
        args: {
          token: "the-token",
          shiftId: "shift-1",
          punch: "out",
          location: { ok: false, reason: "Location timed out" },
        },
      });
    });

    const question = () => screen.queryByRole("alertdialog");
    /** Leaves with the punch or location still on its way. */
    const leaveAnyway = () => {
      press("Sign out");
      press("Sign out anyway");
      expect(question()).toBeNull();
    };
    const nextSignsIn = async () => {
      const before = server.result;
      server.result = { ok: true, token: "next-token" };
      fireEvent.change(screen.getByLabelText("Email"), {
        target: { value: "ana@example.com" },
      });
      fireEvent.change(screen.getByLabelText("Password"), {
        target: { value: "a long password" },
      });
      press("Sign in");
      await waitFor(() =>
        expect(screen.getByRole("link", { name: "Time" })).toBeTruthy(),
      );
      server.result = before;
    };
    /** Holds the next changes back until what it returns is called. */
    const holdChanges = () => {
      const settle = { ok: () => {}, fail: (_: Error) => {} };
      server.wait = new Promise<void>((resolve, reject) => {
        settle.ok = resolve;
        settle.fail = reject;
      });
      return settle;
    };
    /** Lets a change that just settled be counted off. */
    const settled = () => act(() => new Promise((r) => setTimeout(r)));

    test("clocking in sends its location as the clock in's", async () => {
      server.result = "shift-1";
      server.answers["timeClock:myDay"] = {
        ...(server.answers["timeClock:myDay"] as object),
        open: null,
      };
      render(<AdminConsole />);
      press("Time");
      press("Clock in");
      await waitFor(() =>
        expect(waits(screen.getByRole("button", { name: "Clock in" }))).toBe(
          false,
        ),
      );
      locationFails();
      await waitFor(() => expect(server.calls).toHaveLength(2));
      expect(server.calls[1]).toMatchObject({
        name: "timeClock:addPunchLocation",
        args: { shiftId: "shift-1", punch: "in" },
      });
    });

    test("the next person on the tab does not wait for the last one's punch", async () => {
      server.never = true;
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      leaveAnyway();

      server.never = false;
      await nextSignsIn();
      press("Time");
      expect(waits(clockOutButton())).toBe(false);
      expect(closingTheTabAsks()).toBe(false);
      press("Sign out");
      expect(question()).toBeNull();
    });

    test("Sign out asks before leaving a location behind, closing the tab doesn't", async () => {
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      await waitFor(() => expect(waits(clockOutButton())).toBe(false));
      expect(closingTheTabAsks()).toBe(false);
      press("Sign out");
      expect(question()).toHaveAccessibleName(/^Your time is saved/);
      press("Stay signed in");
      expect(called()).not.toContain("auth:logout");

      locationFails();
      await waitFor(() =>
        expect(called()).toContain("timeClock:addPunchLocation"),
      );
      // Lets the finished call be counted off.
      await new Promise((resolve) => setTimeout(resolve));
      press("Sign out");
      expect(question()).toBeNull();
      expect(called()).toContain("auth:logout");
    });

    test("asks from any screen until it is saved, and can't be tapped again", async () => {
      let arrive = () => {};
      server.wait = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      press("Jobs");
      expect(question()).toBeNull();
      expect(closingTheTabAsks()).toBe(true);
      press("Sign out");
      expect(question()).toHaveAccessibleName(/still being saved/);
      press("Stay signed in");
      expect(called()).toEqual(["timeClock:clockOut"]);

      press("Time");
      expect(waits(clockOutButton())).toBe(true);
      press("Clock out");
      expect(called()).toEqual(["timeClock:clockOut"]);
      expect(
        await screen.findByText(/^Not saved yet/, undefined, {
          timeout: 3_000,
        }),
      ).toBeTruthy();

      arrive();
      await waitFor(() => expect(waits(clockOutButton())).toBe(false));
      expect(screen.queryByText(/^Not saved yet/)).toBeNull();
      expect(closingTheTabAsks()).toBe(false);
      locationFails();
    });

    test("another change that waits is not hidden on the time clock", async () => {
      server.result = "shift-1";
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      await waitFor(() => expect(waits(clockOutButton())).toBe(false));
      // The phone is still finding itself, so the one on its way is not that.
      server.sending = 1;
      press("Jobs");
      press("Time");
      expect(
        await screen.findByText(/^Not saved yet/, undefined, {
          timeout: 3_000,
        }),
      ).toBeTruthy();

      // Now the location waits, and nothing else.
      server.never = true;
      locationFails();
      await waitFor(() =>
        expect(screen.queryByText(/^Not saved yet/)).toBeNull(),
      );
    });

    test("says so when it fails after its screen has closed", async () => {
      server.failure = new Error("offline");
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      press("Jobs");
      expect(await screen.findByRole("alertdialog")).toHaveAccessibleName(
        /not saved/,
      );
      press("OK");
      expect(question()).toBeNull();
      expect(called()).toEqual(["timeClock:clockOut"]);
    });

    test("a punch that fails while Sign out asks about it says so instead", async () => {
      render(<AdminConsole />);
      const punch = holdChanges();
      press("Time");
      press("Clock out");
      press("Jobs");
      press("Sign out");
      expect(question()).toHaveAccessibleName(/still being saved/);
      punch.fail(new Error("offline"));
      await settled();
      expect(question()).toHaveAccessibleName(
        "Your time clock change was not saved. Open Time and try again.",
      );
      expect(screen.queryByRole("button", { name: /Sign out anyway/ })).toBe(
        null,
      );
      press("OK");
      expect(called()).not.toContain("auth:logout");
    });

    test("a punch that fails with Sign out asked about on Time says to try again", async () => {
      render(<AdminConsole />);
      const punch = holdChanges();
      press("Time");
      press("Clock out");
      press("Sign out");
      punch.fail(new Error("offline"));
      await settled();
      expect(question()).toHaveAccessibleName(
        "Your time clock change was not saved. Try again.",
      );
      press("OK");
    });

    test("a session that ends by itself drops the question it left open", async () => {
      const { rerender } = render(<AdminConsole />);
      holdChanges();
      press("Time");
      press("Clock out");
      press("Sign out");
      expect(question()).toHaveAccessibleName(/still being saved/);
      server.me = null;
      rerender(<AdminConsole />);
      await waitFor(() =>
        expect(
          screen.getByRole("heading", { name: "Shop admin" }),
        ).toHaveFocus(),
      );
      expect(question()).toBeNull();
    });

    test("a second press while a punch is saved says to wait", async () => {
      render(<AdminConsole />);
      holdChanges();
      press("Time");
      press("Clock out");
      expect(screen.queryByText(/Your last change is still/)).toBeNull();
      press("Clock out");
      expect(
        screen.getByText(
          "Your last change is still being saved. Try again after that.",
        ),
      ).toBeTruthy();
    });

    test("picking a job switches nothing until Switch is pressed", async () => {
      server.answers["timeClock:myJobs"] = [
        { _id: "gate", number: "TSWS-J-1", title: "Gate" },
      ];
      render(<AdminConsole />);
      press("Time");
      press("Switch");
      const pick = screen.getByLabelText("Switch to");
      expect(pick).toHaveAccessibleDescription(
        "You are on that now. Pick another one to switch.",
      );
      fireEvent.change(pick, { target: { value: "gate" } });
      expect(called()).toEqual([]);
      press("Switch");
      expect(server.calls).toEqual([
        {
          name: "timeClock:switchTo",
          args: { token: "the-token", kind: "job", jobId: "gate" },
        },
      ]);
      await settled();
    });

    test("a punch takes away the word that you are on that already", async () => {
      server.answers["timeClock:myJobs"] = [
        { _id: "gate", number: "TSWS-J-1", title: "Gate" },
      ];
      render(<AdminConsole />);
      press("Time");
      press("Switch");
      press("Start break");
      await settled();
      expect(
        screen.getByLabelText("Switch to"),
      ).not.toHaveAccessibleDescription(/You are on that now/);
    });

    test("a shift that began on another day says which day", () => {
      const since = Date.now() - 86_400_000;
      server.answers["timeClock:myDay"] = {
        ...(server.answers["timeClock:myDay"] as object),
        open: { kind: "shop", job: null, since, shiftStartedAt: since },
      };
      render(<AdminConsole />);
      press("Time");
      const day = new Intl.DateTimeFormat("en-US", {
        weekday: "short",
        timeZone: "America/Chicago",
      }).format(since);
      expect(screen.getByText(/^Clocked in since/)).toHaveTextContent(day);
    });

    test("a job picked while a punch is being saved stays picked", async () => {
      server.answers["timeClock:myJobs"] = [
        { _id: "gate", number: "TSWS-J-1", title: "Gate" },
      ];
      const punch = holdChanges();
      render(<AdminConsole />);
      press("Time");
      press("Start break");
      fireEvent.change(screen.getByLabelText("Switch to"), {
        target: { value: "gate" },
      });
      punch.ok();
      await settled();
      expect(screen.getByLabelText("Switch to")).toHaveValue("gate");
    });

    test("no location is sent for a punch that is saved after signing out", async () => {
      const punch = holdChanges();
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      leaveAnyway();
      punch.ok();
      locationFails();
      await settled();
      expect(called()).toContain("timeClock:clockOut");
      expect(called()).not.toContain("timeClock:addPunchLocation");
    });

    test("a punch that changes the buttons moves the focus to what it did", async () => {
      const { rerender } = render(<AdminConsole />);
      press("Time");
      const day = server.answers["timeClock:myDay"] as { open: object };
      clockOutButton().focus();
      press("Clock out");
      server.answers["timeClock:myDay"] = { ...day, open: null };
      await settled();
      rerender(<AdminConsole />);
      await waitFor(() =>
        expect(screen.getByText(/not clocked in/i)).toHaveFocus(),
      );
    });

    test("a location that takes a while says so", async () => {
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      expect(
        await screen.findByText("Adding your location.", undefined, {
          timeout: 3_000,
        }),
      ).toBeTruthy();
      locationFails();
      await settled();
      expect(screen.queryByText("Adding your location.")).toBeNull();
    });

    test("the last one's punch ending does not stop Sign out asking about the next one's", async () => {
      render(<AdminConsole />);
      const first = holdChanges();
      press("Time");
      press("Clock out");
      server.wait = null;
      leaveAnyway();
      await nextSignsIn();
      holdChanges();
      press("Time");
      press("Clock out");

      first.ok();
      await settled();
      press("Sign out");
      expect(question()).toHaveAccessibleName(/still being saved/);
    });

    test("the last one's failed punch is not told to the next one", async () => {
      render(<AdminConsole />);
      const first = holdChanges();
      press("Time");
      press("Clock out");
      server.wait = null;
      leaveAnyway();
      await nextSignsIn();

      first.fail(new Error("offline"));
      await settled();
      expect(question()).toBeNull();
    });

    test("the last one's punch saved after they left does not hold up the next one", async () => {
      render(<AdminConsole />);
      const first = holdChanges();
      press("Time");
      press("Clock out");
      server.wait = null;
      leaveAnyway();
      await nextSignsIn();

      // Its location is still on its way when the next one leaves.
      first.ok();
      await settled();
      press("Sign out");
      expect(question()).toBeNull();
    });

    test("a punch saved long after the tap reads the location again", async () => {
      render(<AdminConsole />);
      const punch = holdChanges();
      press("Time");
      press("Clock out");
      const atTap = locationFails;
      const later = Date.now() + 5 * 60_000;
      vi.spyOn(Date, "now").mockReturnValue(later);
      punch.ok();
      await settled();
      expect(locationFails).not.toBe(atTap);

      // Where the phone was at the tap is not sent, only where it is now.
      atTap();
      await settled();
      expect(called()).not.toContain("timeClock:addPunchLocation");
      locationFails();
      await settled();
      expect(called()).toContain("timeClock:addPunchLocation");
    });

    test("the next one is not asked about the last one's location", async () => {
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      await settled();
      const lastOnes = locationFails;
      leaveAnyway();
      await nextSignsIn();
      press("Time");
      press("Clock out");
      await settled();

      // The last one's ending must not count the next one's off either.
      lastOnes();
      await settled();
      press("Sign out");
      expect(question()).toHaveAccessibleName(/^Your time is saved/);
      press("Stay signed in");
      locationFails();
      await settled();
      press("Sign out");
      expect(question()).toBeNull();
    });
  });
});
