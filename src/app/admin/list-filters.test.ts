import { describe, expect, test } from "vitest";
import {
  activeFilters,
  choicesOf,
  cleared,
  configOf,
  daysLabel,
  type Facts,
  type Filters,
  heldBack,
  type ListConfig,
  matcher,
  type PickKey,
  phoneText,
  pickedLabel,
  quickRanges,
  resultsLine,
  settled,
  shownRows,
  textOf,
  tidy,
} from "./list-filters";

const NOW = Date.UTC(2026, 11, 15, 18);

const row = (
  id: string,
  facts: Partial<Facts<string>> = {},
): Facts<string> => ({ row: id, text: textOf([id]), ...facts });

const CARVELL = { customer: "c1", name: "Carvell Grocers" };
const ABBOT = { customer: "c2", name: "Abbot Steel" };
const INVOICES = [
  row("INV-6", { status: "draft", ...ABBOT, cents: 900 }),
  row("INV-5", {
    status: "overdue",
    late: 30,
    ...CARVELL,
    day: "2026-12-01",
    due: 30,
    cents: 5000,
  }),
  row("INV-4", {
    status: "overdue",
    late: 61,
    ...ABBOT,
    day: "2026-10-05",
    due: 10,
    cents: 700,
  }),
  row("INV-3", {
    status: "sent",
    ...ABBOT,
    day: "2026-11-30",
    due: 40,
    cents: 100,
  }),
  row("INV-2", { status: "void", ...CARVELL, cents: 9999 }),
  row("INV-1", { status: "paid", ...CARVELL, archived: true, cents: 300 }),
];
const invoices = configOf("invoices");
const shown = (filters: Filters) =>
  shownRows(invoices, INVOICES, filters).map((r) => r.row);
const pickOf = (config: ListConfig, key: PickKey) => {
  const pick = config.picks.find((one) => one.key === key);
  if (!pick) throw new Error(`No ${key} in this list`);
  return pick;
};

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
    expect(shown({})).toEqual(["INV-6", "INV-5", "INV-4", "INV-3"]);
  });

  test("a void one once it is picked, and until then how many there are", () => {
    expect(shown({ status: ["void"] })).toEqual(["INV-2"]);
    const missing = (filters: Filters) => heldBack(invoices, INVOICES, filters);
    expect(missing({})).toBe(1);
    expect(missing({ q: "inv-2" })).toBe(1);
    expect(missing({ customer: ["c2"] })).toBe(0);
    expect(missing({ status: ["paid"] })).toBe(0);
    expect(missing({ archived: true })).toBe(0);
  });

  test("only archived ones with the switch on, under the same filters", () => {
    expect(shown({ archived: true })).toEqual(["INV-1"]);
    expect(shown({ archived: true, q: "inv-4" })).toEqual([]);
    expect(shown({ archived: true, customer: ["c2"] })).toEqual([]);
  });

  test("any of what is picked in one filter, and all of the filters", () => {
    expect(shown({ status: ["draft", "sent"] })).toEqual(["INV-6", "INV-3"]);
    expect(shown({ customer: ["c1", "c2"] })).toHaveLength(4);
    expect(shown({ status: ["overdue"], customer: ["c1"] })).toEqual(["INV-5"]);
  });

  test("overdue ones by how late, and the other statuses beside them", () => {
    const late = (late: Filters["late"], ...more: string[]) =>
      shown({ status: ["overdue", ...more], late });
    expect(late("1-30")).toEqual(["INV-5"]);
    expect(late("31-60")).toEqual([]);
    expect(late("61-", "sent")).toEqual(["INV-4", "INV-3"]);
  });

  test("both ends of a date range, and nothing without a date", () => {
    expect(shown({ from: "2026-11-30", to: "2026-11-30" })).toEqual(["INV-3"]);
    expect(shown({ from: "2026-12-01" })).toEqual(["INV-5"]);
    expect(shown({ to: "2026-11-30" })).toEqual(["INV-4", "INV-3"]);
  });

  test("a range that ends before it starts hides nothing", () => {
    expect(shown({ from: "2026-12-01", to: "2026-11-30" })).toEqual(shown({}));
  });

  test("only the late jobs, once Past due is picked", () => {
    const jobs = [
      row("late", { late: 1 }),
      row("today", { late: 0 }),
      row("done"),
    ];
    expect(
      shownRows(configOf("jobs"), jobs, { past: true }).map((r) => r.row),
    ).toEqual(["late"]);
  });

  test.each([
    ["oldest", ["INV-3", "INV-4", "INV-5", "INV-6"]],
    ["due", ["INV-4", "INV-5", "INV-3", "INV-6"]],
    ["highest", ["INV-5", "INV-6", "INV-4", "INV-3"]],
  ] as const)("sorted by %s, with what has no figure last", (sort, order) => {
    expect(shown({ sort })).toEqual(order);
  });

  test("names stand with numbers in counting order, people by role too", () => {
    const people = [
      row("Unit 10", { role: "no_role" }),
      row("abbot", { role: "no_role" }),
      row("Unit 9", { role: "owner" }),
    ].map((one) => ({ ...one, name: one.row }));
    const names = (filters: Filters) =>
      shownRows(configOf("people"), people, filters).map((r) => r.row);
    expect(names({})).toEqual(["abbot", "Unit 9", "Unit 10"]);
    expect(names({ sort: "role" })).toEqual(["Unit 9", "abbot", "Unit 10"]);
  });
});

describe("the line over the list", () => {
  const line = (filters: Filters) =>
    resultsLine(
      invoices,
      INVOICES,
      shownRows(invoices, INVOICES, filters),
      filters,
    );

  test("counts what shows, and adds up what was billed", () => {
    expect(line({})).toBe("4 invoices, $58.00 billed");
    expect(line({ customer: ["c1"] })).toBe("1 of 4 invoices, $50.00 billed");
  });

  test("has no money when only drafts, void or archived ones show", () => {
    expect(line({ status: ["draft"] })).toBe("1 of 4 invoices");
    expect(line({ status: ["void"] })).toBe("1 of 5 invoices");
    expect(line({ archived: true })).toBe("1 archived invoice");
  });
});

describe("the choices", () => {
  test("a status counts what picking it would show, whatever else is picked in it", () => {
    const counts = (filters: Filters) =>
      choicesOf(invoices, pickOf(invoices, "status"), INVOICES, filters).map(
        ({ label, count }) => `${label} ${count}`,
      );
    const all = ["Draft 1", "Sent 1", "Overdue 2", "Paid 0", "Void 1"];
    expect(counts({})).toEqual(all);
    expect(counts({ status: ["paid"] })).toEqual(all);
    expect(counts({ customer: ["c1"] })).toEqual([
      "Draft 0",
      "Sent 0",
      "Overdue 1",
      "Paid 0",
      "Void 1",
    ]);
    expect(counts({ archived: true })).toContain("Paid 1");
  });

  test("a website request can have a status nobody foresaw", () => {
    const requests = configOf("requests");
    const rows = [row("a", { status: "scheduled" })];
    expect(choicesOf(requests, pickOf(requests, "status"), rows, {})).toEqual([
      { value: "new", label: "New", count: 0 },
      { value: "scheduled", label: "Scheduled", count: 1 },
    ]);
  });

  test("each customer once, A to Z", () => {
    expect(
      choicesOf(invoices, pickOf(invoices, "customer"), INVOICES, {}),
    ).toEqual([
      { value: "c2", label: "Abbot Steel", count: 3 },
      { value: "c1", label: "Carvell Grocers", count: 1 },
    ]);
  });
});

test("whole months, over a year's end and in a short month", () => {
  const at = (day: string) =>
    quickRanges(invoices, Date.parse(`${day}T18:00:00Z`));
  expect(at("2027-01-31")).toEqual([
    { label: "This month", from: "2027-01-01", to: "2027-01-31" },
    { label: "Last month", from: "2026-12-01", to: "2026-12-31" },
    { label: "This year", from: "2027-01-01", to: "2027-12-31" },
  ]);
  expect(at("2028-02-10")[0]).toMatchObject({ to: "2028-02-29" });
  // Still December in Granbury.
  expect(
    quickRanges(invoices, Date.parse("2027-01-01T03:00:00Z"))[0],
  ).toMatchObject({ from: "2026-12-01" });
});

test("due dates look ahead, over a year's end and past a short month", () => {
  const at = (day: string) =>
    quickRanges(configOf("jobs"), Date.parse(`${day}T18:00:00Z`));
  expect(at("2026-12-28")).toEqual([
    { label: "Past due", past: true },
    { label: "Next 7 days", from: "2026-12-28", to: "2027-01-03" },
    { label: "This month", from: "2026-12-01", to: "2026-12-31" },
    { label: "Next month", from: "2027-01-01", to: "2027-01-31" },
  ]);
  expect(at("2027-01-31")[3]).toMatchObject({
    from: "2027-02-01",
    to: "2027-02-28",
  });
});

test("money and archived records are for those who hold the permission", () => {
  const without = configOf("customers", () => false);
  expect(without.picks).toEqual([]);
  expect(without.archive).toBeUndefined();
  expect(
    tidy(without, { status: ["overdue"], sort: "highest", archived: true }),
  ).toEqual({});
  const reader = configOf("customers", (needs) => needs === "financials.read");
  expect(
    tidy(reader, { status: ["overdue"], sort: "highest", archived: true }),
  ).toEqual({ status: ["overdue"], sort: "highest" });
});

describe("putting filters in order", () => {
  test("drops what the list cannot do, what is empty and what is already so", () => {
    expect(
      tidy(invoices, {
        q: "  ",
        status: ["overdue", "nope", "overdue", ""],
        role: ["owner"],
        from: "2026-02-31",
        to: "2026-12-31",
        sort: "newest",
      }),
    ).toEqual({ status: ["overdue"], to: "2026-12-31" });
    expect(tidy(configOf("people"), { archived: true })).toEqual({});
  });

  test("how late goes with Overdue", () => {
    expect(tidy(invoices, { status: ["sent"], late: "61-" })).toEqual({
      status: ["sent"],
    });
  });

  test("a range that ends before it starts is kept, to be put right", () => {
    const range = { from: "2026-12-02", to: "2026-12-01" };
    expect(tidy(configOf("quotes"), range)).toEqual(range);
  });

  test("Past due is for jobs, in place of the days", () => {
    const filters: Filters = { past: true, from: "2026-12-02" };
    expect(tidy(configOf("jobs"), filters)).toEqual({ past: true });
    expect(tidy(invoices, filters)).toEqual({ from: "2026-12-02" });
  });

  test("a customer or free-text status that no record has goes", () => {
    const rows = [row("a", { status: "quoted" })];
    expect(
      settled(configOf("requests"), rows, { status: ["new", "gone"] }),
    ).toEqual({ status: ["new"] });
    expect(
      settled(invoices, INVOICES, { customer: ["gone", "c1"], q: "x" }),
    ).toEqual({ customer: ["c1"], q: "x" });
  });
});

describe("what is picked, in words", () => {
  const filters: Filters = {
    q: "rail",
    status: ["draft", "overdue"],
    late: "31-60",
    customer: ["c1"],
    from: "2026-12-01",
    to: "2026-12-31",
    sort: "due",
    archived: true,
  };

  test("a button names one choice and counts more", () => {
    const label = (key: PickKey, picked: Filters) =>
      pickedLabel(pickOf(invoices, key), INVOICES, picked);
    expect(label("status", filters)).toBe("2 picked");
    expect(label("customer", filters)).toBe("Carvell Grocers");
    expect(label("status", {})).toBeUndefined();
  });

  test("days go by the name of their range, or by date", () => {
    const { from, to } = filters;
    expect(daysLabel(invoices, { from, to }, NOW)).toBe("This month");
    expect(daysLabel(invoices, { from }, NOW)).toBe("from Dec 1, 2026");
    expect(daysLabel(invoices, { to }, NOW)).toBe("up to Dec 31, 2026");
    expect(daysLabel(invoices, { from, to: from }, NOW)).toBe("Dec 1, 2026");
    expect(daysLabel(invoices, {}, NOW)).toBeUndefined();
    expect(daysLabel(invoices, { from: to, to: from }, NOW)).toBe(
      "Dec 31, 2026 to Dec 1, 2026, not in order",
    );
    expect(daysLabel(configOf("jobs"), { past: true }, NOW)).toBe("Past due");
  });

  test("each can be taken off with the rest kept", () => {
    const active = activeFilters(invoices, INVOICES, filters, NOW);
    expect(active.map((a) => a.label)).toEqual([
      "Draft",
      "Overdue, 31 to 60 days",
      "Carvell Grocers",
      "Invoice date: This month",
    ]);
    expect(active[0]?.without).toEqual({ ...filters, status: ["overdue"] });
    const { late: _late, ...anyLate } = filters;
    expect(active[1]?.without).toEqual({ ...anyLate, status: ["draft"] });
    const { from: _from, to: _to, ...undated } = filters;
    expect(active[3]?.without).toEqual(undated);
  });

  test("clearing them all keeps the order and the archived switch", () => {
    expect(cleared(filters)).toEqual({ sort: "due", archived: true });
  });
});
