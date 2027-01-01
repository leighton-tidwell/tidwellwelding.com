import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PERMISSIONS } from "../../../convex/lib/permissions";
import AdminConsole from "./admin-console";
import {
  startSession,
  trackPunch,
  trackUpload,
  useUnsavedChanges,
} from "./unsaved-changes";
import { useWork } from "./use-work";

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

vi.mock("convex/react", () => ({
  // Null is an answer: a record that is not there.
  useQuery: (fn: FunctionReference<"query">, args: unknown) => {
    const name = getFunctionName(fn);
    const answer = name in server.answers ? server.answers[name] : server.me;
    return typeof answer === "function" ? answer(args) : answer;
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

/** The dialog's own word that it closed, however that was done. */
const closed = () => {
  screen.getByRole<HTMLDialogElement>("alertdialog").removeAttribute("open");
  return new Event("close");
};

const signedInAs = (token: string) =>
  window.sessionStorage.setItem("tsws_admin_session", token);

beforeEach(() => {
  window.history.replaceState(null, "", "/admin");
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

  test("has no box for someone who may read the money and the customers but not change money", () => {
    open(["financials.read", "businesses.read"]);
    expect(screen.getByRole("link", { name: /TSWS-1/ })).toBeVisible();
    expect(box()).toBeNull();
  });

  test("says how to make one when it is empty only to someone who can", () => {
    const text = (permissions: string[]) => {
      allow(permissions);
      server.answers = { ...server.answers, "invoices:list": [] };
      window.history.replaceState(null, "", "/admin?screen=invoices");
      const { unmount } = render(<AdminConsole />);
      const words = screen.getByText(
        /^Make one from an accepted quote|^Invoices show up here/,
      ).textContent;
      unmount();
      return words;
    };
    const reads = ["financials.read", "businesses.read"];
    expect(text(reads)).toBe("Invoices show up here once one is made.");
    expect(text([...reads, "financials.write"])).toMatch(/start a blank one/);
  });

  test("stays, without the box, when the customers are denied to someone who has it open", () => {
    const { rerender } = open([
      "financials.read",
      "financials.write",
      "businesses.read",
    ]);
    expect(box()).toBeVisible();

    allow(["financials.read", "financials.write"]);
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
    empty: "Jobs show up here once one is started.",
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

test("someone who can't start a job gets no form for it, and an empty list fits the jobs they see", () => {
  server.answers = {
    "jobs:list": [],
    "customers:list": [{ _id: "c1", name: "Example Mill", status: "active" }],
  };
  for (const [reads, empty] of [
    ["jobs.read.all", "Jobs show up here once one is started."],
    ["jobs.read.assigned", "Jobs this account is put on show up here."],
  ] as const) {
    server.me = {
      id: "me",
      role: "employee",
      permissions: [reads, "businesses.read"],
    };
    window.history.replaceState(null, "", "/admin?screen=jobs");
    const { unmount } = render(<AdminConsole />);
    expect(screen.getByText(empty)).toBeVisible();
    expect(screen.queryByRole("form", { name: "Start a job" })).toBeNull();
    unmount();
  }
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

  test.each([
    ["no section", []],
    ["sections of their own", ["users.read", "time.own"]],
  ])(
    "to the profile opens it for someone with %s, outside the menu",
    (_, permissions) => {
      server.me = { id: "me", role: "employee", permissions };
      server.answers = {
        "people:myProfile": {
          name: "Sam Ortega",
          phone: null,
          email: "sam@example.test",
          role: "employee",
          title: null,
          supervisorName: null,
          hiredAt: null,
        },
      };
      window.history.replaceState(null, "", "/admin?screen=profile");
      render(<AdminConsole />);
      expect(
        screen.getByRole("heading", { level: 1, name: "Profile" }),
      ).toBeTruthy();
      expect(screen.getByLabelText(/^Full name/)).toHaveValue("Sam Ortega");
      expect(
        screen.getByRole("region", { name: "Work details" }),
      ).toHaveTextContent("Employee");
      expect(address()).toEqual({ screen: "profile" });
      expect(document.querySelector('nav [aria-current="page"]')).toBeNull();
      expect(screen.queryByText(/^Your account can't open that page/)).toBe(
        null,
      );
    },
  );

  test("Back from the profile puts the focus on the heading, also with no section", async () => {
    server.me = { id: "me", role: "employee", permissions: [] };
    server.answers = { "people:myProfile": null };
    window.history.replaceState(null, "", "/admin");
    render(<AdminConsole />);
    const heading = (name: string) =>
      screen.findByRole("heading", { level: 1, name });
    fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
    fireEvent.click(screen.getByRole("link", { name: "Profile" }));
    expect(await heading("Profile")).toHaveFocus();
    act(() => window.history.back());
    expect(await heading("Admin")).toHaveFocus();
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

describe("the week on Time", () => {
  // Monday 14 December 2026, 00:00 in the shop, which is on CST.
  const MONDAY = Date.parse("2026-12-14T06:00:00Z");
  const DAY = 86_400_000;
  const HOURS: Record<number, number> = {
    [MONDAY - 7 * DAY]: 60,
    [MONDAY]: 120,
    [MONDAY + 7 * DAY]: 180,
  };
  const totals = (minutes = 0) => ({
    workedMinutes: minutes,
    regularMinutes: minutes,
    breakMinutes: 0,
    overtimeMinutes: 0,
  });
  type Asked = { weekStart: number };

  const address = () =>
    Object.fromEntries(new URLSearchParams(location.search));
  const heading = () =>
    screen.getByRole("heading", { name: /^Week of/ }).textContent;
  const menu = (name: string) =>
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Sections" })).getByRole(
        "link",
        { name },
      ),
    );
  const step = (way: "back" | "forward") =>
    act(async () => {
      const moved = new Promise((done) =>
        window.addEventListener("popstate", done, { once: true }),
      );
      window.history[way]();
      await moved;
    });
  /** The clock moves on from Sunday to the Monday after it. */
  const newWeek = () => act(() => void vi.advanceTimersByTime(60_000));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    // Sunday, half a minute before the next week. In UTC it is Monday already.
    vi.setSystemTime(MONDAY + 7 * DAY - 30_000);
    server.me = {
      id: "me",
      role: "hr",
      permissions: ["time.own", "time.read.all", "wages.read", "users.read"],
    };
    server.answers = {
      "people:list": [],
      "timeClock:myJobs": [],
      "timeClock:myDay": {
        entries: [],
        open: null,
        workedMinutes: 0,
        breakMinutes: 0,
        weekWorkedMinutes: 45,
      },
      "timeClock:team": ({ weekStart }: Asked) => [
        {
          userId: "eli",
          name: "Eli Park",
          now: "out",
          longOpenShift: false,
          approval: null,
          days: [HOURS[weekStart] ?? 0, 0, 0, 0, 0, 0, 0],
          totals: totals(HOURS[weekStart]),
        },
      ],
      "timeClock:week": {
        shifts: [],
        entries: [],
        edits: [],
        approvalHistory: [],
        totals: totals(),
        approval: null,
      },
      "timeClock:jobsOf": [],
      "timeClock:payRates": [],
      "timeClock:payrollCsv": ({ weekStart }: Asked) => `week ${weekStart}`,
    };
  });
  afterEach(() => void vi.useRealTimers());

  test("a page left open into a new week stays on its week, and can then go on", async () => {
    const files: { name: string; blob: Blob }[] = [];
    let blob = new Blob();
    vi.stubGlobal(
      "URL",
      Object.assign(class extends URL {}, {
        createObjectURL: (made: Blob) => {
          blob = made;
          return "blob:csv";
        },
        revokeObjectURL: () => {},
      }),
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      files.push({ name: this.download, blob });
    });
    window.history.replaceState(null, "", "/admin?screen=time");
    const steps = window.history.length;
    render(<AdminConsole />);
    const week = heading();
    const punchCard = screen.getByText("This week").parentElement?.textContent;
    const next = screen.getByRole("button", { name: "Next week" });
    expect(address()).toEqual({ screen: "time", week: "2026-12-14" });
    expect(next).toHaveAttribute("aria-disabled", "true");

    newWeek();
    expect(address()).toEqual({ screen: "time", week: "2026-12-14" });
    expect(heading()).toBe(week);
    expect(screen.getByRole("button", { name: /^Eli Park/ })).toHaveTextContent(
      "2h 00m worked",
    );
    fireEvent.click(screen.getByRole("button", { name: /Payroll CSV/ }));
    expect(files[0]?.name).toBe("payroll-2026-12-14.csv");
    expect(await files[0]?.blob.text()).toBe(`week ${MONDAY}`);
    expect(window.history.length).toBe(steps);

    expect(next).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(next);
    expect(address()).toEqual({ screen: "time", week: "2026-12-21" });
    expect(heading()).not.toBe(week);
    // The punch card is about today, whichever week is below it.
    expect(screen.getByText("This week").parentElement?.textContent).toBe(
      punchCard,
    );
  });

  test("a copied link opens the week its sender saw, also after signing in first", async () => {
    window.history.replaceState(null, "", "/admin?screen=time");
    const sender = render(<AdminConsole />);
    const week = heading();
    const links = [window.location.href];
    fireEvent.click(screen.getByRole("button", { name: /^Eli Park/ }));
    links.push(window.location.href);
    sender.unmount();
    vi.setSystemTime(MONDAY + 9 * DAY);

    for (const [i, link] of links.entries()) {
      window.sessionStorage.clear();
      window.history.replaceState(null, "", link);
      server.result = { ok: true, token: "the-token" };
      const reader = render(<AdminConsole />);
      fireEvent.change(screen.getByLabelText("Email"), {
        target: { value: "ana@example.com" },
      });
      fireEvent.change(screen.getByLabelText("Password"), {
        target: { value: "a long password" },
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
      });
      expect(heading()).toBe(week);
      expect(window.location.href).toBe(link);
      expect(screen.getByRole("button", { name: /^Eli Park/ })).toHaveAttribute(
        "aria-expanded",
        String(i === 1),
      );
      reader.unmount();
    }
  });

  test("Time in the menu opens the current week, one step for Back, and none when it is open", async () => {
    window.history.replaceState(null, "", "/admin?screen=people");
    render(<AdminConsole />);
    const steps = window.history.length;
    menu("Time");
    const week = heading();
    expect(address()).toEqual({ screen: "time", week: "2026-12-14" });
    menu("Time");
    expect(window.history.length).toBe(steps + 1);

    await step("back");
    expect(address()).toEqual({ screen: "people" });
    newWeek();
    await step("forward");
    expect(heading()).toBe(week);
    expect(address()).toEqual({ screen: "time", week: "2026-12-14" });

    menu("Time");
    expect(address()).toEqual({ screen: "time", week: "2026-12-21" });
    expect(heading()).not.toBe(week);
    await step("back");
    expect(heading()).toBe(week);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("only an account that sees timesheets gets the week in its address", () => {
    const opened = (permissions: string[]) => {
      server.me = { id: "me", role: "employee", permissions };
      window.history.replaceState(null, "", "/admin?screen=time");
      const { unmount } = render(<AdminConsole />);
      menu("Time");
      const left = address();
      unmount();
      return left;
    };
    const dated = { screen: "time", week: "2026-12-14" };
    expect(opened(["time.own"])).toEqual({ screen: "time" });
    expect(opened(["time.own", "time.read.team"])).toEqual(dated);
    expect(opened(["time.read.all"])).toEqual(dated);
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

test.each([
  ["the phone menu leaves the menu", "Menu"],
  ["the account menu leaves it", "Account"],
])("Escape on a question over %s open", async (_, name) => {
  server.me = {
    id: "me",
    role: "owner",
    permissions: ["settings.shop", "users.read", "users.invite"],
  };
  server.answers = {
    "people:list": [],
    "settings:getProposalDefaults": undefined,
    "settings:proposalDefaultsHistory": undefined,
  };
  window.history.replaceState(null, "", "/admin?screen=settings");
  render(<AdminConsole />);
  fireEvent.click(screen.getByRole("link", { name: "People" }));
  fireEvent.change(screen.getByLabelText(/^Name/), {
    target: { value: "Eli Park" },
  });
  const menu = screen.getByRole("button", { name: new RegExp(`^${name}`) });
  fireEvent.click(menu);
  // The browser's Back asks without closing anything.
  window.history.back();
  const question = await screen.findByRole<HTMLDialogElement>("alertdialog");

  // A browser sends the page the key, then closes the dialog.
  fireEvent.keyDown(question, { key: "Escape" });
  act(() => question.close());
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(location.search).toBe("?screen=people"));
  expect(menu).toHaveAttribute("aria-expanded", "true");
  await userEvent.keyboard("{Escape}");
  expect(menu).toHaveAttribute("aria-expanded", "false");
});

/** It is in the account menu, which closes before anything is asked. */
const signOut = () => {
  fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
};

describe("signing out", () => {
  test("ends the session on the server, not only in this tab", async () => {
    render(<AdminConsole />);
    signOut();

    expect(server.calls).toEqual([
      { name: "auth:logout", args: { token: "the-token" } },
    ]);
    // The button that had the focus is gone.
    expect(screen.getByRole("heading", { name: "Shop admin" })).toHaveFocus();
    expect(window.sessionStorage.length).toBe(0);
  });

  test("closes the screen first, so what it still saves then is sent before", async () => {
    render(<AdminConsole />);
    const screens: unknown[] = [];
    vi.spyOn(server.calls, "push").mockImplementation((call) => {
      screens.push([call.name, !!screen.queryByText("Sign out")]);
      return 0;
    });
    signOut();
    expect(screens).toEqual([["auth:logout", false]]);
  });

  test("leaves no search in the address or the history", async () => {
    render(<AdminConsole />);
    const lists = { customers: { name: "customers", q: "555-0120" } };
    window.history.replaceState(
      { ...window.history.state, adminLists: lists },
      "",
      "/admin?key=abc&screen=customers&q=555-0120&sort=highest",
    );
    signOut();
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
  });

  test("still leaves the console when the server cannot be reached", async () => {
    server.failure = new Error("offline");
    render(<AdminConsole />);
    signOut();

    expect(server.calls).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Shop admin" })).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  });

  test("does not wait for a server that never answers", async () => {
    server.never = true;
    render(<AdminConsole />);
    signOut();

    expect(server.calls).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Shop admin" })).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  });

  describe.each([
    ["a form", (save: () => Promise<boolean>) => save()],
    ["an upload", (save: () => Promise<boolean>) => trackUpload(save)],
  ])("while %s is being saved", (_, send) => {
    const saveUnderSignOut = () => {
      render(<AdminConsole />);
      const form = renderHook(() => useUnsavedChanges());
      let end = (_: boolean) => {};
      act(() => form.result.current.markEdited());
      act(() => {
        void form.result.current.sendEdits(() =>
          send(
            () =>
              new Promise<boolean>((resolve) => {
                end = resolve;
              }),
          ),
        );
      });
      signOut();
      expect(screen.getByRole("alertdialog")).toHaveAccessibleName(/still/);
      return (saved: boolean) => act(async () => end(saved));
    };
    const loggedOut = [{ name: "auth:logout", args: { token: "the-token" } }];

    test("signs out by itself once it is saved", async () => {
      const end = saveUnderSignOut();
      expect(server.calls).toEqual([]);
      await end(true);
      expect(server.calls).toEqual(loggedOut);
      expect(window.sessionStorage.length).toBe(0);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(screen.getByRole("heading", { name: "Shop admin" })).toHaveFocus();
    });

    test("stays signed in and says so when it is not saved", async () => {
      const end = saveUnderSignOut();
      await end(false);
      expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
        "Your changes were not saved. Sign out anyway?",
      );
      expect(server.calls).toEqual([]);
      expect(window.sessionStorage.length).toBe(1);
      fireEvent.click(screen.getByRole("button", { name: "Sign out anyway" }));
      expect(server.calls).toEqual(loggedOut);
    });
  });

  describe("while one press saves a form and then does a second step", () => {
    const press = () => {
      const form = renderHook(() => useUnsavedChanges());
      const button = renderHook(() => useWork());
      const ends: ((err?: Error) => void)[] = [];
      const step = vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            ends.push((err) => (err ? reject(err) : resolve()));
          }),
      );
      act(() => form.result.current.markEdited());
      act(
        () =>
          void button.result.current.run(async () => {
            await form.result.current.sendEdits(step);
            await step();
          }, "Not done."),
      );
      return {
        step,
        end: (at: number, err?: Error) => act(async () => ends[at]?.(err)),
      };
    };
    const question = () => screen.queryByRole("alertdialog");
    const loggedOut = [{ name: "auth:logout", args: { token: "the-token" } }];

    test("signs out after the last step, not between them", async () => {
      render(<AdminConsole />);
      const { end } = press();
      signOut();
      await end(0);
      expect(question()).toHaveAccessibleName(/still being sent/);
      expect(server.calls).toEqual([]);
      await end(1);
      expect(server.calls).toEqual(loggedOut);
      expect(window.sessionStorage.length).toBe(0);
    });

    test("waits for the second step when that already runs", async () => {
      render(<AdminConsole />);
      const { end } = press();
      await end(0);
      signOut();
      expect(question()).toHaveAccessibleName(/still being sent/);
      await end(1);
      expect(server.calls).toEqual(loggedOut);
    });

    test("stays signed in when the second step fails", async () => {
      render(<AdminConsole />);
      const { end } = press();
      signOut();
      await end(0);
      await end(1, new Error("offline"));
      expect(question()).toHaveAccessibleName(
        "Your changes are saved, but the next step didn't finish. Sign out anyway?",
      );
      expect(
        screen.getByRole("button", { name: "Stay signed in" }),
      ).toHaveFocus();
      expect(server.calls).toEqual([]);
      expect(window.sessionStorage.length).toBe(1);
      fireEvent.click(screen.getByRole("button", { name: "Sign out anyway" }));
      expect(server.calls).toEqual(loggedOut);
    });

    test("never sends the second step when the first one fails", async () => {
      render(<AdminConsole />);
      const { step, end } = press();
      signOut();
      await end(0, new Error("offline"));
      expect(question()).toHaveAccessibleName(
        "Your changes were not saved. Sign out anyway?",
      );
      expect(step).toHaveBeenCalledTimes(1);
      expect(server.calls).toEqual([]);
    });

    const stay = () =>
      fireEvent.click(screen.getByRole("button", { name: /^Stay/ }));
    const pressEscape = () =>
      fireEvent(
        screen.getByRole("alertdialog"),
        new Event("cancel", { cancelable: true }),
      );
    test.each([
      ["Staying", "first", stay],
      ["Escape", "first", pressEscape],
      ["Staying", "second", stay],
      ["Escape", "second", pressEscape],
    ])("%s during the %s step cancels that Sign out", async (_, at, no) => {
      render(<AdminConsole />);
      const { end } = press();
      signOut();
      if (at === "first") no();
      await end(0);
      if (at === "second") no();
      await end(1);
      expect(question()).toBeNull();
      expect(server.calls).toEqual([]);

      // The next one is a new wait.
      const again = press();
      signOut();
      await again.end(0);
      await again.end(1);
      expect(server.calls).toEqual(loggedOut);
    });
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
      signOut();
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
      signOut();
      expect(question()).toBeNull();
    });

    test("Sign out asks before leaving a location behind, closing the tab doesn't", async () => {
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      await waitFor(() => expect(waits(clockOutButton())).toBe(false));
      expect(closingTheTabAsks()).toBe(false);
      signOut();
      expect(question()).toHaveAccessibleName(/^Your time is saved/);
      press("Stay signed in");
      expect(called()).not.toContain("auth:logout");

      locationFails();
      await waitFor(() =>
        expect(called()).toContain("timeClock:addPunchLocation"),
      );
      // Lets the finished call be counted off.
      await new Promise((resolve) => setTimeout(resolve));
      signOut();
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
      signOut();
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
      signOut();
      expect(question()).toHaveAccessibleName(/still being saved/);
      punch.fail(new Error("offline"));
      await settled();
      expect(question()).toHaveAccessibleName(
        "Your time clock change was not saved. Sign out anyway?",
      );
      // The new words are a new dialog, so a screen reader reads them.
      expect(
        screen.getByRole("button", { name: "Stay signed in" }),
      ).toHaveFocus();
      expect(called()).not.toContain("auth:logout");
      press("Sign out anyway");
      expect(question()).toBeNull();
      expect(logouts()).toEqual(["the-token"]);
    });

    test("a punch that fails with Sign out asked about on Time says so once", async () => {
      render(<AdminConsole />);
      const punch = holdChanges();
      press("Time");
      press("Clock out");
      signOut();
      punch.fail(new Error("offline"));
      await settled();
      expect(question()).toHaveAccessibleName(
        "Your time clock change was not saved. Sign out anyway?",
      );
      press("Stay signed in");
      // No notice on top: the card says it.
      expect(question()).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent(/offline|again/i);
      expect(called()).not.toContain("auth:logout");
    });

    /** The tokens that were signed out on the server. */
    const logouts = () =>
      server.calls
        .filter((call) => call.name === "auth:logout")
        .map((call) => (call.args as { token: string }).token);
    /** Presses Clock out and then Sign out, while the punch is held back. */
    const signOutDuringPunch = () => {
      const punch = holdChanges();
      press("Time");
      press("Clock out");
      signOut();
      expect(question()).toHaveAccessibleName(/still being saved/);
      return punch;
    };

    test("Sign out finishes by itself once the time and the location are saved", async () => {
      render(<AdminConsole />);
      const punch = signOutDuringPunch();
      // No answer yet, so nothing happens.
      await settled();
      expect(question()).toHaveAccessibleName(/still being saved/);

      punch.ok();
      await settled();
      expect(question()).toHaveAccessibleName(
        /^Your time is saved. Your location is still being added/,
      );
      expect(
        screen.getByRole("button", { name: "Stay signed in" }),
      ).toHaveFocus();
      expect(logouts()).toEqual([]);

      locationFails();
      await settled();
      expect(called()).toEqual([
        "timeClock:clockOut",
        "timeClock:addPunchLocation",
        "auth:logout",
      ]);
      expect(logouts()).toEqual(["the-token"]);
      expect(window.sessionStorage.length).toBe(0);
      expect(question()).toBeNull();
    });

    test("a location that gets no answer or is not stored keeps Sign out asking", async () => {
      render(<AdminConsole />);
      const punch = signOutDuringPunch();
      punch.ok();
      await settled();
      const location = holdChanges();
      locationFails();
      await settled();
      expect(question()).toHaveAccessibleName(/^Your time is saved. Your/);

      location.fail(new Error("offline"));
      await settled();
      expect(question()).toHaveAccessibleName(
        "Your time is saved, but your location was not added. Sign out anyway?",
      );
      expect(logouts()).toEqual([]);
      server.wait = null;
      press("Sign out anyway");
      expect(logouts()).toEqual(["the-token"]);
    });

    test.each([
      ["Stay signed in", () => press("Stay signed in")],
      [
        "Escape",
        // The browser sends this first, and says a moment later that it closed.
        () =>
          fireEvent(
            screen.getByRole("alertdialog"),
            new Event("cancel", { cancelable: true }),
          ),
      ],
      [
        "closing it",
        () => fireEvent(screen.getByRole("alertdialog"), closed()),
      ],
    ])("%s cancels that Sign out, and only that one", async (_, stay) => {
      render(<AdminConsole />);
      const punch = signOutDuringPunch();
      stay();
      punch.ok();
      await settled();
      locationFails();
      await settled();
      expect(question()).toBeNull();
      expect(logouts()).toEqual([]);

      signOutDuringPunch().ok();
      await settled();
      locationFails();
      await settled();
      expect(logouts()).toEqual(["the-token"]);
    });

    test("Sign out anyway as the save ends signs out once", async () => {
      render(<AdminConsole />);
      const first = signOutDuringPunch();
      first.ok();
      press("Sign out anyway");
      await settled();
      expect(logouts()).toEqual(["the-token"]);

      server.wait = null;
      await nextSignsIn();
      signOutDuringPunch().ok();
      await settled();
      const anyway = screen.getByRole("button", { name: "Sign out anyway" });
      locationFails();
      await settled();
      fireEvent.click(anyway);
      expect(logouts()).toEqual(["the-token", "next-token"]);
    });

    test("the last one's Sign out does not reach the next one", async () => {
      const { rerender } = render(<AdminConsole />);
      const form = renderHook(() => useUnsavedChanges());
      act(() => form.result.current.markEdited());
      let failForm = (_: Error) => {};
      const formSave = form.result.current
        .sendEdits(
          () =>
            new Promise((_, reject) => {
              failForm = reject;
            }),
        )
        .catch(() => {});
      const first = signOutDuringPunch();
      const { me } = server;
      server.me = null;
      rerender(<AdminConsole />);
      await screen.findByRole("heading", { name: "Shop admin" });
      form.unmount();
      server.me = me;
      server.wait = null;
      await nextSignsIn();

      const second = signOutDuringPunch();
      first.ok();
      failForm(new Error("offline"));
      await formSave;
      await settled();
      expect(question()).toHaveAccessibleName(/still being saved/);
      expect(logouts()).toEqual([]);

      second.ok();
      await settled();
      locationFails();
      await settled();
      expect(logouts()).toEqual(["next-token"]);
    });

    test("a session that ends by itself drops the question it left open", async () => {
      const { rerender } = render(<AdminConsole />);
      holdChanges();
      press("Time");
      press("Clock out");
      signOut();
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
      signOut();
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
      signOut();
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
      signOut();
      expect(question()).toHaveAccessibleName(/^Your time is saved/);
      press("Stay signed in");
      locationFails();
      await settled();
      signOut();
      expect(question()).toBeNull();
    });
  });
});
