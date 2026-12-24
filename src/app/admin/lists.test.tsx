import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { ReactElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CustomerList } from "./customers";
import { InvoiceList } from "./invoices";
import { JobList } from "./jobs";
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
const ROW = {
  _creationTime: DAY,
  createdAt: DAY,
  updatedAt: DAY,
  customerName: "Example Mill",
  issuedAt: DAY,
  validUntil: DAY,
  dueAt: DAY,
  shipToName: "Example Mill",
  lineItems: [],
  files: [],
  totals: { totalCents: 50_000, balanceCents: 50_000, paidCents: 0 },
  crew: [],
};

type Shown = {
  show: string;
  onShow: (show: string) => void;
  onOpen: () => void;
  token: string;
};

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
  const open = (
    show: string,
    put = ["PUT-AWAY"],
    onShow: (show: string) => void = () => {},
  ) => {
    const row = (name: string, archived: boolean) => ({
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
    h.rows = [row("KEPT", false), ...put.map((name) => row(name, true))];
    render(list({ token: "t", show, onShow, onOpen: () => {} }));
  };
  const row = (name: string) =>
    screen.queryByRole("link", { name: new RegExp(name) });

  test("leaves an archived one out, and out of the count", () => {
    open("");
    expect(row("KEPT")).toBeTruthy();
    expect(row("PUT-AWAY")).toBeNull();
    expect(screen.getByRole("button", { name: /^All/ })).toHaveTextContent("1");
  });

  test("shows it under Archived, and nothing else there", () => {
    open("archived");
    expect(row("PUT-AWAY")).toBeTruthy();
    expect(row("KEPT")).toBeNull();
  });

  test("a filter that leaves nothing says so and leads back to the rest", async () => {
    const onShow = vi.fn();
    open("archived", [], onShow);
    expect(
      screen.getByText("Nothing archived").closest("[role=status]"),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Show all/ }));
    expect(onShow).toHaveBeenCalledWith("");
  });
});

test("a void invoice shows only when asked for", () => {
  h.query = "invoices:list";
  h.rows = [
    { ...ROW, _id: "v", number: "VOIDED", status: "void", archived: false },
  ];
  const props = { token: "t", onShow: () => {}, onOpen: () => {} };
  const { rerender } = render(<InvoiceList {...props} show="" />);
  expect(screen.queryByRole("link", { name: /VOIDED/ })).toBeNull();
  rerender(<InvoiceList {...props} show="void" />);
  expect(screen.getByRole("link", { name: /VOIDED/ })).toBeTruthy();
});

test("a request status that no request has is dropped, once they are loaded", () => {
  const onShow = vi.fn();
  h.query = "adminQuotes:list";
  h.rows = [{ ...ROW, _id: "r1", name: "KEPT", status: "new" }];
  const list = (show: string) => (
    <RequestList token="t" show={show} onShow={onShow} onOpen={() => {}} />
  );
  const { rerender } = render(list("nonsense"));
  expect(screen.getByRole("link", { name: /KEPT/ })).toBeTruthy();
  expect(onShow).toHaveBeenCalledWith("");

  // None new is an answer, not a mistake in the address.
  onShow.mockClear();
  h.rows = [];
  rerender(list("new"));
  expect(onShow).not.toHaveBeenCalled();
});
