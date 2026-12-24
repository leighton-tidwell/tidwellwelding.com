import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { type ReactElement, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CustomerList } from "./customers";
import type { FilterProps } from "./filter-bar";
import { InvoiceList } from "./invoices";
import { JobList } from "./jobs";
import type { Filters } from "./list-filters";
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
};

type Shown = FilterProps & { onOpen: () => void; token: string };

/** A list with its filters kept the way the console keeps them. */
function Kept({
  list,
  start = {},
  canArchive = true,
}: {
  list: (props: Shown) => ReactElement;
  start?: Filters;
  canArchive?: boolean;
}) {
  const [filters, onFilters] = useState(start);
  return list({
    token: "t",
    onOpen: () => {},
    filters,
    onFilters,
    canArchive,
  });
}

const row = (name: string) =>
  screen.queryByRole("link", { name: new RegExp(name) });
/** The count over the list, which a screen reader hears change. */
const count = () => screen.getByRole("status").textContent;

describe.each<[string, string, (p: Shown) => ReactElement, object]>([
  [
    "jobs",
    "jobs:list",
    (p) => <JobList {...p} permissions={[]} />,
    { status: "lead" },
  ],
  [
    "quote requests",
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
    (p) => <InvoiceList {...p} />,
    { status: "sent" },
  ],
  ["packing slips", "packingSlips:list", (p) => <PackingSlipList {...p} />, {}],
  [
    "customers",
    "customers:list",
    (p) => <CustomerList {...p} canAdd={false} />,
    { status: "active" },
  ],
])("the list of %s", (_, query, list, fields) => {
  const open = (start: Filters = {}, put = ["PUT-AWAY"], canArchive = true) => {
    const one = (name: string, archived: boolean) => ({
      ...ROW,
      ...fields,
      _id: name,
      number: name,
      title: name,
      name,
      company: name,
      archived,
      ...(query === "customers:list" && archived ? { status: "archived" } : {}),
    });
    h.query = query;
    h.rows = [
      one("KEPT", false),
      one("OTHER", false),
      ...put.map((name) => one(name, true)),
    ];
    render(<Kept list={list} start={start} canArchive={canArchive} />);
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
    fireEvent.click(screen.getByLabelText("Archived only"));
    expect(row("PUT-AWAY")).toBeTruthy();
    expect(row("KEPT")).toBeNull();
    expect(count()).toMatch(/^1 archived /);
    fireEvent.click(
      screen.getByRole("button", { name: /^Back to .* in use$/ }),
    );
    expect(row("KEPT")).toBeTruthy();
    expect(screen.getByRole("status")).toHaveFocus();
  });

  test("the switch is not there for someone who may not archive these", () => {
    open({}, [], false);
    expect(screen.queryByLabelText("Archived only")).toBeNull();
  });

  test("one that is left empty says why, and has the way out", () => {
    open({ q: "nothing like it" }, []);
    expect(screen.getByText(/nothing like it/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Clear search/ }));
    expect(row("KEPT")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Archived only"));
    expect(screen.getByText("Nothing archived")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Show the/ }));
    expect(row("KEPT")).toBeTruthy();
  });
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
    render(<Kept list={(props) => <InvoiceList {...props} />} start={start} />);
    return userEvent.setup();
  };

  test("a void one shows only when asked for", async () => {
    const user = open();
    expect(row("VOIDED")).toBeNull();
    expect(count()).toBe("2 invoices");
    await user.click(screen.getByRole("button", { name: /^Status/ }));
    await user.click(screen.getByLabelText("Void 1"));
    expect(row("VOIDED")).toBeTruthy();
    expect(row("LATE")).toBeNull();
  });

  test("statuses add up, and each can be taken off again", async () => {
    const user = open();
    const button = screen.getByRole("button", { name: /^Status/ });
    await user.click(button);
    await user.click(screen.getByLabelText("Overdue 1"));
    expect(row("DRAFT-1")).toBeNull();
    await user.click(screen.getByLabelText("Draft 1"));
    expect(row("DRAFT-1")).toBeTruthy();
    expect(row("LATE")).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(button).toHaveFocus();
    expect(screen.queryByLabelText("Draft 1")).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Remove filter: Overdue" }),
    );
    expect(row("LATE")).toBeNull();
    expect(screen.getByRole("status")).toHaveFocus();
  });

  test("a customer, a date and an order can be picked together", async () => {
    const user = open();
    const numbers = () =>
      screen
        .getAllByRole("link")
        .map((link) => /LATE|DRAFT-1/.exec(link.textContent ?? "")?.[0]);
    await user.selectOptions(screen.getByLabelText("Sort"), "Oldest first");
    expect(numbers()).toEqual(["DRAFT-1", "LATE"]);

    const bar = within(screen.getByLabelText("Find invoices"));
    await user.selectOptions(bar.getByLabelText("Customer"), "Sample Yard");
    expect(numbers()).toEqual(["DRAFT-1"]);

    await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
    fireEvent.change(screen.getByLabelText("From"), {
      target: { value: "2027-01-01" },
    });
    expect(row("DRAFT-1")).toBeNull();
    expect(screen.getByText(/^You are looking for/)).toHaveTextContent(
      "Sample Yard, Invoice date from Jan 1, 2027",
    );
  });

  test("a date that can't be used changes nothing", async () => {
    const user = open({ to: "2027-01-31" });
    await user.click(screen.getByRole("button", { name: /^Invoice date/ }));
    fireEvent.change(screen.getByLabelText("To"), {
      target: { value: "0002-01-31" },
    });
    expect(row("LATE")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Remove filter: Invoice date up to Jan 31, 2027",
      }),
    ).toBeTruthy();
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
      canArchive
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
