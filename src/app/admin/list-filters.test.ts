import { describe, expect, test } from "vitest";
import {
  activeFilters,
  customerChoices,
  type Facts,
  type Filters,
  matcher,
  phoneText,
  quickRanges,
  settled,
  shownRows,
  statusChoices,
  textOf,
  tidy,
} from "./list-filters";

const row = (
  id: string,
  facts: Partial<Facts<string>> = {},
): Facts<string> => ({
  row: id,
  text: textOf([id]),
  statuses: [],
  ...facts,
});

const CARVELL = { value: "c1", label: "Carvell Grocers" };
const ABBOT = { value: "c2", label: "Abbot Steel" };
const INVOICES = [
  row("INV-5", { statuses: ["draft"], customer: ABBOT, cents: 900 }),
  row("INV-4", {
    statuses: ["sent", "overdue", "late_30"],
    customer: CARVELL,
    day: "2026-12-01",
    due: 30,
    cents: 5000,
  }),
  row("INV-3", {
    statuses: ["sent", "not_due"],
    customer: ABBOT,
    day: "2026-11-30",
    due: 20,
    cents: 100,
  }),
  row("INV-2", { statuses: ["void"], customer: CARVELL, setAside: true }),
  row("INV-1", { statuses: ["draft"], customer: CARVELL, archived: true }),
];
const shown = (filters: Filters) =>
  shownRows("invoices", INVOICES, filters).map((r) => r.row);

describe("the search", () => {
  test.each([
    ["any word order, case and spacing", "  GROCERS   carvell "],
    ["without the accents", "jose"],
    ["part of a number", "26-10"],
    ["a phone number with its brackets", "(817) 555-0142"],
    ["a phone number with dashes", "817-555-0142"],
    ["a phone number with dots and the country", "+1 817.555.0142"],
  ])("finds %s", (_what, typed) => {
    const text = textOf([
      "INV-26-1001",
      "Carvell Grocers",
      "José Peña",
      null,
      phoneText("8175550142"),
      phoneText("(817) 555-0142"),
    ]);
    expect(matcher(typed)(text)).toBe(true);
  });

  test("needs every word, and a few digits alone are not a phone number", () => {
    const text = textOf(["Carvell Grocers", phoneText("(817) 555-0142")]);
    expect(matcher("carvell steel")(text)).toBe(false);
    expect(matcher("5-5")(text)).toBe(false);
  });
});

describe("what a list shows", () => {
  test("live records, without the archived and the void", () => {
    expect(shown({})).toEqual(["INV-5", "INV-4", "INV-3"]);
  });

  test("a void one when it is asked for by status or searched for", () => {
    expect(shown({ status: ["void"] })).toEqual(["INV-2"]);
    expect(shown({ q: "inv-2" })).toEqual(["INV-2"]);
  });

  test("only archived ones with the switch on, under the same filters", () => {
    expect(shown({ archived: true })).toEqual(["INV-1"]);
    expect(shown({ archived: true, q: "inv-4" })).toEqual([]);
    expect(shown({ archived: true, customer: "c2" })).toEqual([]);
  });

  test("any of the statuses picked, and all of the other filters", () => {
    expect(shown({ status: ["draft", "overdue"] })).toEqual(["INV-5", "INV-4"]);
    expect(shown({ status: ["draft", "overdue"], customer: "c1" })).toEqual([
      "INV-4",
    ]);
  });

  test("both ends of a date range, and nothing without a date", () => {
    expect(shown({ from: "2026-11-30", to: "2026-11-30" })).toEqual(["INV-3"]);
    expect(shown({ from: "2026-12-01" })).toEqual(["INV-4"]);
    expect(shown({ to: "2026-12-01" })).toEqual(["INV-4", "INV-3"]);
  });

  test.each([
    ["oldest", ["INV-3", "INV-4", "INV-5"]],
    ["due", ["INV-3", "INV-4", "INV-5"]],
    ["highest", ["INV-4", "INV-5", "INV-3"]],
    ["lowest", ["INV-3", "INV-5", "INV-4"]],
  ] as const)("sorted by %s, with what has no figure last", (sort, order) => {
    expect(shown({ sort })).toEqual(order);
  });

  test("customers stand by name, numbers in counting order", () => {
    const rows = ["Unit 10", "abbot", "Unit 9"].map((name) =>
      row(name, { name }),
    );
    const names = (filters: Filters) =>
      shownRows("customers", rows, filters).map((r) => r.row);
    expect(names({})).toEqual(["abbot", "Unit 9", "Unit 10"]);
    expect(names({ sort: "name_desc" })).toEqual([
      "Unit 10",
      "Unit 9",
      "abbot",
    ]);
  });
});

describe("the choices", () => {
  test("a status counts what picking it would show, whatever else is picked", () => {
    const counts = (filters: Filters) =>
      Object.fromEntries(
        statusChoices("invoices", INVOICES, filters).map((s) => [
          s.value,
          s.count,
        ]),
      );
    const none = {
      draft: 0,
      sent: 0,
      not_due: 0,
      overdue: 0,
      late_30: 0,
      late_60: 0,
      late_61: 0,
      paid: 0,
      void: 0,
    };
    const all = {
      ...none,
      draft: 1,
      sent: 2,
      not_due: 1,
      overdue: 1,
      late_30: 1,
      void: 1,
    };
    expect(counts({})).toEqual(all);
    expect(counts({ status: ["paid"] })).toEqual(all);
    expect(counts({ customer: "c2" })).toEqual({
      ...none,
      draft: 1,
      sent: 1,
      not_due: 1,
    });
    expect(counts({ archived: true }).draft).toBe(1);
  });

  test("a website request can have a status nobody foresaw", () => {
    const rows = [row("a", { statuses: ["scheduled"] })];
    expect(statusChoices("requests", rows, {})).toEqual([
      { value: "new", label: "New", count: 0 },
      { value: "scheduled", label: "Scheduled", count: 1 },
    ]);
  });

  test("each customer once, A to Z", () => {
    expect(customerChoices(INVOICES)).toEqual([ABBOT, CARVELL]);
  });

  test("whole months, over a year's end and in a short month", () => {
    const at = (day: string) => quickRanges(Date.parse(`${day}T18:00:00Z`));
    expect(at("2027-01-31")).toEqual([
      { label: "This month", from: "2027-01-01", to: "2027-01-31" },
      { label: "Last month", from: "2026-12-01", to: "2026-12-31" },
      { label: "This year", from: "2027-01-01", to: "2027-12-31" },
    ]);
    expect(at("2028-02-10")[0]).toMatchObject({ to: "2028-02-29" });
    // Still December in Granbury.
    expect(quickRanges(Date.parse("2027-01-01T03:00:00Z"))[0]).toMatchObject({
      from: "2026-12-01",
    });
  });
});

describe("putting filters in order", () => {
  test("drops what the list cannot do, what is empty and what is already so", () => {
    expect(
      tidy("invoices", {
        q: "  ",
        status: ["overdue", "nope", "overdue", ""],
        from: "2026-02-31",
        to: "2026-12-31",
        sort: "newest",
      }),
    ).toEqual({ status: ["overdue"], to: "2026-12-31" });
    expect(
      tidy("customers", {
        status: ["draft"],
        customer: "c1",
        from: "2026-01-01",
        sort: "highest",
        archived: true,
      }),
    ).toEqual({ archived: true });
    expect(tidy("people", { archived: true })).toEqual({});
  });

  test("a range that ends before it starts loses its end", () => {
    expect(tidy("quotes", { from: "2026-12-02", to: "2026-12-01" })).toEqual({
      from: "2026-12-02",
    });
  });

  test("a customer or free-text status that no record has goes", () => {
    const rows = [row("a", { statuses: ["quoted"] })];
    expect(settled("requests", rows, { status: ["new", "gone"] })).toEqual({
      status: ["new"],
    });
    expect(settled("invoices", INVOICES, { customer: "gone", q: "x" })).toEqual(
      { q: "x" },
    );
    expect(settled("invoices", INVOICES, { customer: "c1" })).toEqual({
      customer: "c1",
    });
  });
});

test("each active filter in words, and the rest kept when it is taken off", () => {
  const filters: Filters = {
    q: "rail",
    status: ["draft", "overdue"],
    customer: "c1",
    from: "2026-12-01",
    to: "2026-12-31",
    archived: true,
  };
  const active = activeFilters("invoices", INVOICES, filters);
  expect(active.map((a) => a.label)).toEqual([
    "Draft",
    "Overdue",
    "Carvell Grocers",
    "Invoice date Dec 1, 2026 to Dec 31, 2026",
  ]);
  expect(active[0]?.without).toEqual({ ...filters, status: ["overdue"] });
  const { from: _from, to: _to, ...undated } = filters;
  expect(active[3]?.without).toEqual(undated);
});
