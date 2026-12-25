import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { type ReactElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CustomerList } from "./customers";
import type { FilterProps } from "./filter-bar";
import { InvoiceList } from "./invoices";
import { JobList } from "./jobs";
import {
  configOf,
  type Filters,
  type ListName,
  quickRanges,
} from "./list-filters";
import { PackingSlipList } from "./packing-slips";
import { RequestList } from "./quote-requests";
import { QuoteList } from "./shop-quotes";

const h = vi.hoisted(() => ({ rows: [] as object[], query: "" }));

vi.mock("convex/react", () => ({
  // The other queries of a list are for its "new" form.
  useQuery: (fn: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(fn) === h.query ? h.rows : [],
  useMutation: () => async () => {},
}));

afterEach(cleanup);

const DAY = Date.UTC(2027, 0, 8, 18);
const DAY_MS = 24 * 60 * 60 * 1000;
const ROW = {
  _creationTime: DAY,
  createdAt: DAY,
  updatedAt: DAY,
  customerName: "Example Mill",
  issuedAt: DAY,
  validUntil: DAY,
  shippedAt: DAY,
  dueAt: DAY,
  shipToName: "Example Mill",
  lineItems: [],
  files: [],
  totals: { totalCents: 50_000, balanceCents: 50_000, paidCents: 0 },
  crew: [],
  owed: null,
};

const AWAY = {
  at: DAY,
  by: "Hana Reyes",
  reason: { kind: "duplicate", note: "Made twice" },
};

type Shown = FilterProps & { onOpen: () => void; token: string };

/** A list with its filters kept the way the console keeps them. */
function Kept({
  name,
  list,
  start = {},
  may = true,
}: {
  name: ListName;
  list: (props: Shown) => ReactElement;
  start?: Filters;
  may?: boolean;
}) {
  const [filters, onFilters] = useState(start);
  return (
    <div className="adm">
      {list({
        token: "t",
        onOpen: () => {},
        filters,
        onFilters,
        config: configOf(name, () => may),
      })}
    </div>
  );
}

const row = (name: string) =>
  screen.queryByRole("link", { name: new RegExp(name) });
/** The count over the list, which a screen reader hears change. */
const count = () => screen.getByRole("status").textContent;

describe.each<[ListName, string, (p: Shown) => ReactElement, object]>([
  [
    "jobs",
    "jobs:list",
    (p) => <JobList {...p} permissions={[]} />,
    { status: "lead" },
  ],
  [
    "requests",
    "adminQuotes:list",
    (p) => <RequestList {...p} />,
    { status: "new" },
  ],
  [
    "quotes",
    "shopQuotes:list",
    (p) => <QuoteList kind="quote" {...p} />,
    { status: "sent", standing: "sent" },
  ],
  [
    "proposals",
    "shopQuotes:listProposals",
    (p) => <QuoteList kind="proposal" {...p} />,
    { status: "sent", standing: "sent" },
  ],
  [
    "invoices",
    "invoices:list",
    (p) => <InvoiceList {...p} readsCustomers />,
    { status: "sent" },
  ],
  [
    "slips",
    "packingSlips:list",
    (p) => <PackingSlipList {...p} readsCustomers />,
    {},
  ],
  [
    "customers",
    "customers:list",
    (p) => <CustomerList {...p} canAdd={false} />,
    { status: "active" },
  ],
])("the list of %s", (name, query, list, fields) => {
  const open = (start: Filters = {}, put = ["PUT-AWAY"], may = true) => {
    const one = (name: string, archived: boolean) => ({
      ...ROW,
      ...fields,
      _id: name,
      number: name,
      title: name,
      name,
      company: name,
      archived,
      ...(archived ? { putAway: AWAY } : {}),
      ...(query === "customers:list" && archived ? { status: "archived" } : {}),
    });
    h.query = query;
    h.rows = [
      one("KEPT", false),
      one("OTHER", false),
      ...put.map((name) => one(name, true)),
    ];
    render(<Kept name={name} list={list} start={start} may={may} />);
  };

  test("leaves an archived one out, and out of the count", () => {
    open();
    expect(row("KEPT")).toBeTruthy();
    expect(row("PUT-AWAY")).toBeNull();
    expect(count()).toMatch(/^2 /);
  });

  test("the search narrows it, and says to how many", async () => {
    open();
    await userEvent.type(screen.getByLabelText(/^Search/), "  kept ");
    expect(row("KEPT")).toBeTruthy();
    expect(row("OTHER")).toBeNull();
    expect(count()).toMatch(/^1 of 2 /);
  });

  test("the switch shows the archived ones alone, says so, and leads back", () => {
    open();
    const archived = () => screen.getByRole("switch", { name: "Archived 1" });
    fireEvent.click(archived());
    expect(archived()).toBeChecked();
    expect(row("PUT-AWAY")).toBeTruthy();
    expect(row("KEPT")).toBeNull();
    expect(count()).toMatch(/^1 archived /);
    expect(row("PUT-AWAY")).toHaveTextContent(
      /Archived Jan 8, 2027 by Hana Reyes ?Reason: Duplicate. Made twice/,
    );
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent(/^Archived /);
    fireEvent.click(screen.getByRole("button", { name: /^Back to / }));
    expect(row("KEPT")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  test("the switch is not there for someone who may not archive these", () => {
    open({ archived: true }, [], false);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(row("KEPT")).toBeTruthy();
  });

  test("one that is left empty says why, and has the way out", () => {
    open({ q: "nothing like it" }, []);
    const empty = screen.getByText("Nothing for “nothing like it”.");
    // The one over the list would be a second.
    expect(screen.getAllByRole("button", { name: "Clear all" })).toHaveLength(
      1,
    );
    fireEvent.click(
      within(empty.parentElement as HTMLElement).getByRole("button", {
        name: "Clear all",
      }),
    );
    expect(row("KEPT")).toBeTruthy();

    fireEvent.click(screen.getByRole("switch", { name: "Archived 0" }));
    expect(screen.getByText(/^No archived /)).toBeTruthy();
  });

  test("a search that only an archived one answers says so", () => {
    open({ q: "put-away" });
    fireEvent.click(
      screen.getByRole("button", { name: "Show 1 archived match" }),
    );
    expect(row("PUT-AWAY")).toBeTruthy();
  });
});

test("a packing slip names whom it goes to only when that is not the customer", () => {
  h.query = "packingSlips:list";
  h.rows = [
    { ...ROW, _id: "1", number: "SAME" },
    { ...ROW, _id: "2", number: "OTHER", shipToName: "Example Yard" },
  ];
  render(
    <Kept
      name="slips"
      list={(p) => <PackingSlipList {...p} readsCustomers />}
    />,
  );
  expect(row("SAME")).not.toHaveTextContent("To ");
  expect(row("OTHER")).toHaveTextContent("To Example Yard · 0 lines");
});

describe("the invoices", () => {
  const invoice = (number: string, fields: object = {}) => ({
    ...ROW,
    _id: number,
    number,
    status: "sent",
    archived: false,
    customerId: "c1",
    dueAt: DAY + 1000 * DAY_MS,
    ...fields,
  });
  const open = (start: Filters = {}) => {
    h.query = "invoices:list";
    h.rows = [
      invoice("LATE", { dueAt: DAY - 365 * DAY_MS }),
      invoice("DRAFT-1", {
        status: "draft",
        customerId: "c2",
        customerName: "Sample Yard",
        issuedAt: DAY - 60 * DAY_MS,
      }),
      invoice("VOIDED", { status: "void" }),
    ];
    render(
      <Kept
        name="invoices"
        list={(props) => <InvoiceList {...props} readsCustomers />}
        start={start}
      />,
    );
    return userEvent.setup();
  };

  const menu = (name: RegExp) => screen.getByRole("button", { name });

  test("a void one shows only when asked for, and the list says it is there", async () => {
    const user = open();
    expect(row("VOIDED")).toBeNull();
    expect(count()).toBe("2 invoices, $500.00 billed · 1 void not shown");
    await user.click(
      screen.getByRole("button", { name: "Show void invoices" }),
    );
    expect(row("VOIDED")).toBeTruthy();
    expect(row("LATE")).toBeNull();
    expect(count()).toBe("1 of 3 invoices");
    expect(menu(/^Status: Void$/)).toBeTruthy();
  });

  test("statuses add up, and each can be taken off again", async () => {
    const user = open();
    const button = menu(/^Status/);
    await user.click(button);
    await user.click(screen.getByLabelText("Overdue 1"));
    expect(row("DRAFT-1")).toBeNull();
    await user.click(screen.getByLabelText("Draft 1"));
    expect(row("DRAFT-1")).toBeTruthy();
    expect(row("LATE")).toBeTruthy();
    expect(button).toHaveTextContent("Status: 2 picked");

    await user.keyboard("{Escape}");
    expect(button).toHaveFocus();
    expect(screen.queryByLabelText("Draft 1")).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Remove filter: Overdue" }),
    );
    expect(row("LATE")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Remove filter: Draft" }),
    ).toHaveFocus();
  });

  test("overdue ones can be narrowed by how late they are", async () => {
    const user = open();
    await user.click(menu(/^Status/));
    expect(screen.queryByLabelText("1 to 30 days")).toBeNull();
    await user.click(screen.getByLabelText("Overdue 1"));
    await user.click(screen.getByLabelText("1 to 30 days"));
    expect(row("LATE")).toBeNull();
    await user.click(screen.getByLabelText("61 days or more"));
    expect(row("LATE")).toBeTruthy();
  });

  test("a customer, a date and an order can be picked together", async () => {
    const user = open();
    const numbers = () =>
      screen
        .getAllByRole("link")
        .map((link) => /LATE|DRAFT-1/.exec(link.textContent ?? "")?.[0]);
    await user.click(menu(/^Sort/));
    await user.click(screen.getByLabelText("Oldest first"));
    expect(numbers()).toEqual(["DRAFT-1", "LATE"]);

    await user.click(menu(/^Customer/));
    await user.click(screen.getByLabelText("Sample Yard 1"));
    expect(numbers()).toEqual(["DRAFT-1"]);

    await user.click(menu(/^Invoice date/));
    await user.click(screen.getByLabelText("Pick dates"));
    fireEvent.change(screen.getByLabelText("From"), {
      target: { value: "2027-01-01" },
    });
    expect(row("DRAFT-1")).toBeNull();
    expect(
      screen.getByText("These filters hide everything."),
    ).toBeInTheDocument();
    // The order is no filter, so it is kept.
    await user.click(screen.getByRole("button", { name: "Clear all" }));
    expect(numbers()).toEqual(["DRAFT-1", "LATE"]);
  });

  test("a pasted page of text is searched and repeated in part", async () => {
    const user = open();
    const box = screen.getByLabelText("Search invoices");
    await user.click(box);
    await user.paste("made up ".repeat(100));
    expect((box as HTMLInputElement).value).toHaveLength(200);
    expect(screen.getByText(/^Nothing for/).textContent).toHaveLength(76);
  });

  test("the way to clear all follows what it clears, and is left out of a phone when there is one", async () => {
    const user = open({ status: ["overdue"] });
    const clear = () => {
      const list = screen.getByRole("list", { name: "Filters on" });
      return within(list).getAllByRole("listitem").at(-1) as HTMLElement;
    };
    expect(clear()).toHaveTextContent("Clear all");
    expect(clear()).toHaveClass("adm-filters__one");
    await user.type(screen.getByLabelText("Search invoices"), "late");
    expect(clear()).not.toHaveClass("adm-filters__one");

    // It is no filter to go on to, so the focus leaves the list.
    await user.click(
      screen.getByRole("button", { name: "Remove filter: Overdue" }),
    );
    expect(screen.getByRole("button", { name: "Filters" })).toHaveFocus();
  });

  test.each([
    [700, 420, false],
    [400, 384, false],
    [200, 240, true],
  ])(
    "a menu in a window with %i px under its button ends inside it",
    async (room, height, scrolls) => {
      const user = open();
      const scroll = vi.fn();
      Element.prototype.scrollIntoView = scroll;
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
        top: 100,
        right: 0,
      } as DOMRect);
      vi.stubGlobal("innerHeight", 100 + room);
      await user.click(menu(/^Status/));
      const panel = document.getElementById(
        menu(/^Status/).getAttribute("aria-controls") ?? "",
      );
      expect(panel?.style.maxHeight).toBe(`${height}px`);
      expect(scroll).toHaveBeenCalledTimes(scrolls ? 1 : 0);
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    },
  );

  test("a date that can't be used changes nothing", async () => {
    const user = open({ to: "2027-01-31" });
    await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
    fireEvent.change(screen.getByLabelText("To"), {
      target: { value: "0002-01-31" },
    });
    expect(row("LATE")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Remove filter: Invoice date: up to Jan 31, 2027",
      }),
    ).toBeTruthy();
  });

  describe("the date boxes of a link with dates of its own", () => {
    const type = (box: string, value: string) =>
      fireEvent.change(screen.getByLabelText(box), { target: { value } });
    /** Like 11/31: the browser empties the box's value and flags it. */
    const typeNoSuchDay = (label: string) => {
      const box = screen.getByLabelText(label);
      Object.defineProperty(box, "validity", {
        configurable: true,
        value: { badInput: true },
      });
      fireEvent.change(box, { target: { value: "" } });
      fireEvent.keyUp(box);
      Object.defineProperty(box, "validity", {
        configurable: true,
        value: { badInput: false },
      });
    };

    test("stay while its only date is typed again, until the filter is taken off", async () => {
      const user = open({ from: "2027-01-02" });
      await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
      type("From", "");
      expect(screen.getByLabelText("Pick dates")).toBeChecked();
      type("From", "2027-01-03");
      await user.click(
        screen.getByRole("button", { name: /^Remove filter: Invoice date/ }),
      );
      await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
      expect(screen.queryByLabelText("From")).toBeNull();
      expect(screen.getByLabelText("Any time")).toBeChecked();
    });

    test("keep both days when they are not in order, and say what to pick", async () => {
      const user = open({ from: "2027-01-02", to: "2027-01-31" });
      await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
      const before = count();
      const from = screen.getByLabelText("From");
      type("From", "2027-02-01");
      fireEvent.blur(from);
      expect(screen.getByLabelText("To")).toHaveValue("2027-01-31");
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Pick Jan 31, 2027 or an earlier day.",
      );
      expect(from).toBeInvalid();
      expect(from).toHaveAccessibleDescription(
        "Pick Jan 31, 2027 or an earlier day.",
      );
      expect(count()).toBe(before);
      expect(
        screen.getByRole("button", {
          name: "Remove filter: Invoice date: Jan 2, 2027 to Jan 31, 2027",
        }),
      ).toBeTruthy();

      // Either box puts it right.
      type("To", "2027-01-20");
      fireEvent.blur(screen.getByLabelText("To"));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Pick Feb 1, 2027 or a later day.",
      );
      type("To", "2027-02-10");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(
        screen.getByRole("button", {
          name: "Remove filter: Invoice date: Feb 1, 2027 to Feb 10, 2027",
        }),
      ).toBeTruthy();
    });

    test("put the list back when the day being typed ends up out of order", async () => {
      const user = open({ from: "2026-11-01", to: "2026-12-15" });
      await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
      await user.click(screen.getByLabelText("From"));
      // "20" is typed as a 2 and then a 0.
      type("From", "2026-12-02");
      expect(
        screen.getByRole("button", {
          name: "Remove filter: Invoice date: Dec 2, 2026 to Dec 15, 2026",
        }),
      ).toBeTruthy();
      type("From", "2026-12-20");
      expect(
        screen.getByRole("button", {
          name: "Remove filter: Invoice date: Nov 1, 2026 to Dec 15, 2026",
        }),
      ).toBeTruthy();
      expect(screen.getByLabelText("From")).toHaveValue("2026-12-20");
    });

    test.each([
      { box: "From", half: "2026-11-10", typed: "1800-11-10" },
      { box: "To", half: "2026-12-20", typed: "2150-12-20" },
    ])(
      "put the list back when $box ends up on $typed",
      async ({ box, half, typed }) => {
        const user = open({ from: "2026-11-01", to: "2026-12-15" });
        const chip = () =>
          screen.getByRole("button", { name: /^Remove filter: Invoice date/ })
            .textContent;
        await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
        const before = chip();
        await user.click(screen.getByLabelText(box));
        type(box, half);
        expect(chip()).not.toBe(before);
        type(box, typed);
        expect(chip()).toBe(before);
      },
    );

    // Each step is what the box holds after a key: a year starts as "0002".
    test.each([
      {
        what: "a whole day typed just before",
        start: { from: "2026-11-01" },
        box: "To",
        good: ["0202-12-15", "2026-12-15"],
        refused: ["2026-11-15", "2150-11-15"],
      },
      {
        what: "a second whole day in the same year",
        start: { from: "2026-11-01", to: "2026-12-15" },
        box: "To",
        good: ["0202-12-10", "2026-12-10"],
        refused: ["2026-11-10", "no such day"],
      },
      {
        what: "the day before two refused ones",
        start: { to: "2026-12-15" },
        box: "From",
        good: [],
        refused: ["0202-12-20", "2026-12-20", "2026-01-20", "2026-12-20"],
      },
      {
        what: "the day before one that does not exist, typed twice",
        start: { from: "2026-11-01" },
        box: "To",
        good: [],
        refused: ["no such day", "2026-11-03", "no such day"],
      },
    ])(
      "go back to $what when a day is refused",
      async ({ start, box, good, refused }) => {
        const user = open(start);
        const chip = () =>
          screen.getByRole("button", { name: /^Remove filter: Invoice date/ })
            .textContent;
        await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
        await user.click(screen.getByLabelText(box));
        for (const day of good) type(box, day);
        const before = chip();
        // A press on the month or the day, part way, changes nothing.
        for (const day of refused) {
          if (day === "no such day") typeNoSuchDay(box);
          else type(box, day);
          await user.click(screen.getByLabelText(box));
        }
        expect(chip()).toBe(before);
      },
    );

    test("forget a refused day when the same range is picked again", async () => {
      const user = open();
      await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
      await user.click(screen.getByLabelText("This month"));
      await user.click(screen.getByLabelText("Pick dates"));
      const to = screen.getByLabelText<HTMLInputElement>("To").value;
      await user.click(screen.getByLabelText("To"));
      type("To", "2020-01-01");
      await user.click(screen.getByLabelText("This month"));
      await user.click(screen.getByLabelText("Pick dates"));
      expect(screen.getByLabelText("To")).toHaveValue(to);
    });

    test("say at once that a link's days are not in order, and hide nothing", async () => {
      const user = open({ from: "2027-02-01", to: "2027-01-01" });
      expect(row("LATE")).toBeTruthy();
      await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
      expect(screen.getByLabelText("To")).toHaveValue("2027-01-01");
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Pick Jan 1, 2027 or an earlier day.",
      );
    });

    test("come into view when they open, without taking the focus", async () => {
      const user = open();
      await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
      const seen = vi.spyOn(Element.prototype, "scrollIntoView");
      await user.click(screen.getByLabelText("Pick dates"));
      expect(seen.mock.contexts[0]).toContainElement(
        screen.getByLabelText("To"),
      );
      expect(screen.getByLabelText("Pick dates")).toHaveFocus();
    });

    test("stay when the dates typed are a quick range, until another is picked", async () => {
      const year = quickRanges(configOf("invoices"), Date.now()).find(
        (r) => r.label === "This year",
      );
      if (!year?.to) throw new Error("no such range");
      const user = open({ from: year.from });
      await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
      type("To", year.to);
      expect(screen.getByLabelText("To")).toHaveValue(year.to);
      await user.click(screen.getByLabelText("This year"));
      expect(screen.queryByLabelText("To")).toBeNull();
    });
  });
});

test("a request status that no request has is dropped, once they are loaded", () => {
  const onFilters = vi.fn();
  h.query = "adminQuotes:list";
  h.rows = [{ ...ROW, _id: "r1", name: "KEPT", status: "new" }];
  const list = (status: string) => (
    <RequestList
      token="t"
      filters={{ status: [status] }}
      onFilters={onFilters}
      config={configOf("requests")}
      onOpen={() => {}}
    />
  );
  const { rerender } = render(list("nonsense"));
  expect(row("KEPT")).toBeTruthy();
  expect(onFilters).toHaveBeenCalledWith({});

  // None new is an answer, not a mistake in the address.
  onFilters.mockClear();
  h.rows = [{ ...ROW, _id: "r1", name: "KEPT", status: "quoted" }];
  rerender(list("new"));
  expect(row("KEPT")).toBeNull();
  expect(onFilters).not.toHaveBeenCalled();
});

describe("soonest first puts what is over and done with last", () => {
  const order = () =>
    screen
      .getAllByRole("link")
      .map((link) => /[A-Z]+-ONE/.exec(link.textContent ?? "")?.[0]);
  const one = (name: string, status: string, days: number) => ({
    ...ROW,
    _id: name,
    number: name,
    title: "Gate",
    status,
    archived: false,
    dueAt: Date.now() + days * DAY_MS,
    validUntil: Date.now() + days * DAY_MS,
  });

  test("a finished job", () => {
    h.query = "jobs:list";
    h.rows = [
      one("COMPLETE-ONE", "complete", -9),
      one("INVOICED-ONE", "invoiced", -8),
      one("CLOSED-ONE", "closed", -7),
      one("LOST-ONE", "lost", -6),
      one("LEAD-ONE", "lead", 5),
      one("LATE-ONE", "in_progress", -2),
    ];
    render(
      <Kept
        name="jobs"
        list={(p) => <JobList {...p} permissions={[]} />}
        start={{ sort: "due" }}
      />,
    );
    expect(order()).toEqual([
      "LATE-ONE",
      "LEAD-ONE",
      "COMPLETE-ONE",
      "INVOICED-ONE",
      "CLOSED-ONE",
      "LOST-ONE",
    ]);
  });

  test("a job that is past due, picked on its own", () => {
    h.query = "jobs:list";
    h.rows = [
      one("COMPLETE-ONE", "complete", -9),
      one("LOST-ONE", "lost", -6),
      one("TODAY-ONE", "lead", 0),
      one("LATE-ONE", "in_progress", -2),
      { ...one("UNDATED-ONE", "lead", 0), dueAt: null },
    ];
    render(
      <Kept
        name="jobs"
        list={(p) => <JobList {...p} permissions={[]} />}
        start={{ past: true }}
      />,
    );
    expect(order()).toEqual(["LATE-ONE"]);
  });

  test("picking dates lets go of past due, since the boxes are empty", async () => {
    const user = userEvent.setup();
    h.query = "jobs:list";
    h.rows = [one("TODAY-ONE", "lead", 0), one("LATE-ONE", "in_progress", -2)];
    render(
      <Kept
        name="jobs"
        list={(p) => <JobList {...p} permissions={[]} />}
        start={{ past: true }}
      />,
    );
    await user.click(screen.getByRole("button", { name: /^Due date/ }));
    await user.click(screen.getByLabelText("Pick dates"));
    expect(screen.getByLabelText("From")).toHaveValue("");
    expect(order()).toEqual(expect.arrayContaining(["TODAY-ONE", "LATE-ONE"]));
  });

  test("a quote that is answered or past its last day", () => {
    h.query = "shopQuotes:list";
    h.rows = [
      one("ACCEPTED-ONE", "accepted", 1),
      one("DECLINED-ONE", "declined", 1),
      one("EXPIRED-ONE", "sent", -3),
      one("STALE-ONE", "draft", -4),
      one("SENT-ONE", "sent", 5),
      one("TODAY-ONE", "draft", 0),
    ];
    render(
      <Kept
        name="quotes"
        list={(p) => <QuoteList kind="quote" {...p} />}
        start={{ sort: "due" }}
      />,
    );
    expect(order()).toEqual([
      "TODAY-ONE",
      "SENT-ONE",
      "ACCEPTED-ONE",
      "DECLINED-ONE",
      "EXPIRED-ONE",
      "STALE-ONE",
    ]);
  });
});

describe("the customers", () => {
  const open = (may: boolean, sends = true) => {
    const one = (name: string, owed: object) => ({
      ...ROW,
      _id: name,
      name,
      status: "active",
      // The server sends none to someone who may not see money.
      owed: sends ? (may ? owed : null) : undefined,
    });
    h.query = "customers:list";
    h.rows = [
      one("CLEAR", { cents: 0, firstDueAt: null }),
      one("SMALL", { cents: 1_000, firstDueAt: DAY + 1000 * DAY_MS }),
      one("LARGE", { cents: 90_000, firstDueAt: DAY - 1000 * DAY_MS }),
    ];
    render(
      <Kept
        name="customers"
        list={(p) => <CustomerList {...p} canAdd={false} />}
        may={may}
      />,
    );
  };

  test("can be picked by what they owe", async () => {
    const user = userEvent.setup();
    open(true);
    await user.click(screen.getByRole("button", { name: /^Balance/ }));
    await user.click(screen.getByLabelText("Owes but not late 1"));
    expect(row("SMALL")).toHaveTextContent("Owes $10.00");
    expect(row("LARGE")).toBeNull();
  });

  test("open without amounts from a server that does not send them yet", () => {
    open(true, false);
    expect(row("LARGE")).toBeTruthy();
    expect(screen.queryByText(/Owes/)).toBeNull();
  });

  test("show no money to someone who may not see it", () => {
    open(false);
    expect(row("LARGE")).not.toHaveTextContent(/owe|\$/i);
    expect(screen.queryByRole("button", { name: /^Balance|^Sort/ })).toBeNull();
  });
});

describe("on a phone", () => {
  // jsdom has no modal dialogs and no widths.
  const { showModal, close } = HTMLDialogElement.prototype;
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
    vi.stubGlobal("matchMedia", () => new EventTarget());
  });
  afterEach(() => {
    Object.assign(HTMLDialogElement.prototype, { showModal, close });
    vi.unstubAllGlobals();
  });

  test("one sheet holds every filter, open where something is picked", async () => {
    const user = userEvent.setup();
    h.query = "jobs:list";
    h.rows = ["lead", "won"].map((status) => ({
      ...ROW,
      _id: status,
      number: status.toUpperCase(),
      title: "Gate",
      status,
      archived: false,
    }));
    render(
      <Kept
        name="jobs"
        list={(p) => <JobList {...p} permissions={[]} />}
        start={{ status: ["won"] }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Filters 1 on" }));
    const sheet = within(screen.getByRole("dialog", { name: "Filter jobs" }));
    const section = (name: RegExp) => sheet.getByRole("button", { name });
    expect(section(/^Status: Won/)).toHaveAttribute("aria-expanded", "true");
    expect(section(/^Customer/)).toHaveAttribute("aria-expanded", "false");
    expect(section(/^Due date/)).toHaveAttribute("aria-expanded", "false");

    await user.click(section(/^Clear all/));
    expect(
      sheet.getAllByRole("status").map(({ textContent }) => textContent),
    ).toContain("2 jobs");
    await user.click(section(/^Show 2 jobs/));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(row("LEAD")).toBeTruthy();
  });

  test("the sheet's last button is short, and no claim when nothing matches", async () => {
    const user = userEvent.setup();
    h.query = "adminQuotes:list";
    h.rows = ["new", "spam"].map((status) => ({
      ...ROW,
      _id: status,
      name: status,
      status,
      fileCount: 0,
      archived: false,
    }));
    render(<Kept name="requests" list={(p) => <RequestList {...p} />} />);
    await user.click(screen.getByRole("button", { name: "Filters" }));
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.getByRole("button", { name: "Show 2 requests" })).toBeTruthy();
    await user.click(sheet.getByRole("switch"));
    expect(
      sheet.getByRole("button", { name: "None match, close" }),
    ).toBeTruthy();
  });

  test("a window that gets wide closes the sheet, and the focus goes to its first menu", async () => {
    const user = userEvent.setup();
    const wide = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => wide);
    h.query = "jobs:list";
    h.rows = [{ ...ROW, _id: "j1", number: "J1", title: "Gate" }];
    render(
      <Kept name="jobs" list={(p) => <JobList {...p} permissions={[]} />} />,
    );
    await user.click(screen.getByRole("button", { name: "Filters" }));
    wide.matches = true;
    act(() => void wide.dispatchEvent(new Event("change")));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Status" })).toHaveFocus();
  });

  test("Clear all in the sheet also puts away date boxes with nothing in them", async () => {
    const user = userEvent.setup();
    h.query = "jobs:list";
    h.rows = [{ ...ROW, _id: "j1", number: "J1", title: "Gate" }];
    render(
      <Kept name="jobs" list={(p) => <JobList {...p} permissions={[]} />} />,
    );
    await user.click(screen.getByRole("button", { name: "Filters" }));
    const sheet = within(screen.getByRole("dialog"));
    await user.click(sheet.getByRole("button", { name: /^Due date/ }));
    await user.click(sheet.getByLabelText("Pick dates"));
    expect(sheet.getByLabelText("From")).toBeTruthy();
    await user.click(sheet.getByRole("button", { name: "Clear all" }));
    expect(sheet.queryByLabelText("From")).toBeNull();
  });
});
