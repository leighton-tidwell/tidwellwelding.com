import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { CustomerDetail, CustomerList } from "./customers";
import { configOf } from "./list-filters";

const h = vi.hoisted(() => ({
  sent: [] as string[],
  data: [] as unknown,
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) =>
    getFunctionName(fn) === "history:list" ? undefined : h.data,
  useMutation: (fn: FunctionReference<"mutation">) => async () => {
    h.sent.push(getFunctionName(fn));
    return "c1";
  },
}));

afterEach(cleanup);

test("a new company without its names is not sent, and each box says what it needs", async () => {
  const user = userEvent.setup();
  const onOpen = vi.fn();
  render(
    <CustomerList
      token="t"
      canAdd
      filters={{}}
      onFilters={() => {}}
      config={configOf("customers")}
      onOpen={onOpen}
    />,
  );
  const save = screen.getByRole("button", { name: "Save customer" });
  const company = screen.getByLabelText(/^Company name/);
  await user.type(screen.getByLabelText(/^Phone/), "8175550140");
  await user.click(save);
  const contact = screen.getByLabelText(/^Contact name/);
  expect(h.sent).toEqual([]);
  expect(company).toHaveFocus();
  expect(company).toHaveAccessibleDescription("Add the company name.");
  expect(contact.getAttribute("aria-invalid")).toBe("true");

  await user.type(company, "Example Mill");
  await user.type(contact, "Dana Whitfield");
  await user.click(save);
  expect(h.sent).toEqual(["customers:create"]);
  expect(onOpen).toHaveBeenCalledWith("c1");
});

test("the history says who got the invoices before and after, apart from the primary contact", () => {
  const row = {
    subjectType: "customer",
    purpose: "invoice",
    jobNumber: null,
    changedAt: Date.UTC(2027, 0, 8, 18),
    changedBy: "Rae Holt",
  };
  h.data = {
    customer: {
      _id: "c1",
      kind: "company",
      name: "Example Mill",
      status: "active",
    },
    contacts: [],
    history: [
      { ...row, _id: "h3", from: "Sam Ortiz", to: null },
      { ...row, _id: "h2", from: null, to: "Sam Ortiz" },
      { ...row, _id: "h1", purpose: null, from: null, to: "Jo Reyes" },
      {
        ...row,
        _id: "h0",
        subjectType: "job",
        jobNumber: "TSWS-J-010827",
        purpose: null,
        from: "Jo Reyes",
        to: "Sam Ortiz",
      },
    ],
    jobs: [],
    quotes: [],
    invoices: [],
    packingSlips: [],
  };
  const nothing = () => {};
  const BACK = {
    label: "All customers",
    to: { name: "customers" },
    onOpen: () => {},
  } as const;
  render(
    <CustomerDetail
      onArchive={() => {}}
      onOpenRoot={() => {}}
      token="t"
      id={"c1" as Id<"customers">}
      canEdit
      back={BACK}
      onOpenJob={nothing}
      onOpenQuote={nothing}
      onOpenProposal={nothing}
      onOpenInvoice={nothing}
      onOpenSlip={nothing}
      onOpenInvoices={nothing}
    />,
  );
  const history = screen.getByRole("region", { name: "Contact history" });
  expect(
    within(history)
      .getAllByRole("listitem")
      .map((item) => [...item.children].map((part) => part.textContent)),
  ).toEqual([
    [
      "Sam Ortiz →to each job's contact",
      expect.stringMatching(/^Gets the invoices · .* · Rae Holt$/),
    ],
    [
      "Each job's contact →to Sam Ortiz",
      expect.stringMatching(/^Gets the invoices · /),
    ],
    ["Set to Jo Reyes", expect.stringMatching(/^Primary contact · /)],
    [
      "Jo Reyes →to Sam Ortiz",
      expect.stringMatching(/^Contact on TSWS-J-010827 · /),
    ],
  ]);
  // The arrow is a picture, and "to" is what is read out.
  for (const arrow of within(history).getAllByText("→"))
    expect(arrow).toHaveAttribute("aria-hidden", "true");
});

describe("what a customer owes", () => {
  const DAY = 86_400_000;
  const invoice = (
    status: string,
    totalCents: number,
    balanceCents: number,
    dueAt?: number,
  ) => ({
    _id: `${status}${totalCents}`,
    number: `TSWS-I-${totalCents}`,
    status,
    issuedAt: Date.now() - 40 * DAY,
    dueAt,
    amounts: { totalCents, balanceCents },
  });
  const open = (invoices: unknown[] | null, billedCents: number | null) => {
    h.data = {
      customer: {
        _id: "c1",
        kind: "company",
        name: "Example Mill",
        status: "active",
      },
      contacts: [],
      history: [],
      jobs: [],
      quotes: [],
      proposals: [],
      invoices,
      billedCents,
      packingSlips: [],
    };
    const nothing = () => {};
    const onOpenInvoices = vi.fn();
    render(
      <CustomerDetail
        token="t"
        id={"c1" as Id<"customers">}
        canEdit
        back={{
          label: "All customers",
          to: { name: "customers" },
          onOpen: nothing,
        }}
        onOpenJob={nothing}
        onOpenQuote={nothing}
        onOpenProposal={nothing}
        onOpenInvoice={nothing}
        onOpenSlip={nothing}
        onOpenInvoices={onOpenInvoices}
        onArchive={nothing}
        onOpenRoot={nothing}
      />,
    );
    return onOpenInvoices;
  };
  const figure = (label: string) =>
    screen.getByText(label, { selector: "dt" }).parentElement as HTMLElement;

  test("each figure opens this customer's invoices that add up to it", async () => {
    const user = userEvent.setup();
    const onOpenInvoices = open(
      [
        invoice("draft", 9_00, 9_00),
        invoice("sent", 100_00, 60_00, Date.now() - 5 * DAY),
        invoice("sent", 20_00, 20_00, Date.now() + 5 * DAY),
        invoice("paid", 3_00, 0),
      ],
      123_00,
    );
    expect(figure("Owes")).toHaveTextContent("$80.00 2 invoices");
    expect(figure("Overdue")).toHaveTextContent("$60.00 1 invoice");
    expect(figure("Billed so far")).toHaveTextContent("$123.00 3 invoices");
    for (const [label, status] of [
      ["Owes", ["sent", "overdue"]],
      ["Overdue", ["overdue"]],
      ["Billed so far", ["sent", "overdue", "paid"]],
    ] as const) {
      await user.click(
        within(figure(label)).getByRole("link", {
          name: new RegExp(`^${label}: `),
        }),
      );
      expect(onOpenInvoices).toHaveBeenLastCalledWith({
        name: "invoices",
        customer: ["c1"],
        status,
      });
    }
  });

  test("nothing late is plain, and opens nothing", () => {
    open([invoice("paid", 3_00, 0)], 3_00);
    expect(figure("Overdue")).toHaveTextContent("$0.00");
    expect(within(figure("Overdue")).queryByRole("link")).toBeNull();
  });

  test("only someone who may see money sees it", () => {
    open([], 0);
    expect(figure("Owes")).toHaveTextContent("$0.00");
    cleanup();
    open(null, null);
    expect(screen.queryByText("Owes", { selector: "dt" })).toBeNull();
  });
});
