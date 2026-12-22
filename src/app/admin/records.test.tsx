import { cleanup, render, screen, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { CustomerList } from "./customers";
import { InvoiceEditor, InvoiceList } from "./invoices";
import { JobDetail } from "./jobs";
import { QuoteEditor, QuoteList } from "./shop-quotes";

/** What each query answers, by function name; anything else stays loading. */
const h = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));

vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0]) =>
    h.data[getFunctionName(fn)],
  useMutation: () => async () => {},
  useAction: () => async () => {},
}));

afterEach(cleanup);

const nothing = () => {};
const DAY = Date.UTC(2027, 0, 8, 18);
const DOC = {
  _id: "d1",
  _creationTime: DAY,
  number: "TSWS-010827",
  status: "draft",
  standing: "draft",
  customerId: "c1",
  customerName: "Example Mill",
  issuedAt: DAY,
  validUntil: DAY,
  dueAt: DAY,
  lineItems: [],
  discountCents: 0,
  taxRateBasisPoints: 0,
  amountPaidCents: 0,
  sendTo: { name: "Example Mill", phone: "8175550142" },
  job: null,
  invoices: [],
  packingSlips: [],
  totals: {
    subtotalCents: 0,
    taxCents: 0,
    totalCents: 0,
    paidCents: 0,
    balanceCents: 0,
  },
};

test("a quote's line in the list gives its last day first, then the job", () => {
  h.data = {
    "shopQuotes:list": [
      { ...DOC, _id: "q1", number: "TSWS-Q-1", jobTitle: "Gate" },
      { ...DOC, _id: "q2", number: "TSWS-Q-2", jobTitle: null },
    ],
  };
  render(<QuoteList token="t" show="" onShow={nothing} onOpen={nothing} />);
  const line = (number: string) =>
    screen.getByRole("link", { name: new RegExp(number) }).textContent;
  expect(line("TSWS-Q-1")).toMatch(/Valid until Jan 8, 2027.*Gate/);
  expect(line("TSWS-Q-2")).not.toMatch(/null|No job/);
});

test("an invoice's line in the list says which job it is for, or that it has none", () => {
  h.data = {
    "invoices:list": [
      { ...DOC, _id: "i1", number: "TSWS-1", jobTitle: "Gate" },
      { ...DOC, _id: "i2", number: "TSWS-2", jobTitle: null },
    ],
    "customers:list": [],
  };
  render(<InvoiceList token="t" show="" onShow={nothing} onOpen={nothing} />);
  const line = (number: string) =>
    within(screen.getByRole("link", { name: new RegExp(number) }));
  expect(line("TSWS-1").getByText("Gate")).toBeInTheDocument();
  expect(line("TSWS-2").getByText("No job")).toBeInTheDocument();
});

test("an invoice mentions the job's point of contact only when it has a job", () => {
  const open = (job: object | null) => {
    h.data = { "invoices:get": { ...DOC, job } };
    render(
      <InvoiceEditor
        token="t"
        id={"d1" as Id<"invoices">}
        canArchive
        onBack={nothing}
        onOpenQuote={nothing}
        onOpenSlip={nothing}
      />,
    );
  };
  open({ _id: "j1", number: "TSWS-J-1", title: "Gate" });
  expect(screen.getByText(/job's point of contact/)).toBeInTheDocument();
  cleanup();

  open(null);
  expect(screen.getByText(/Send invoices to this person/)).toBeInTheDocument();
  expect(screen.queryByText(/job's point of contact/)).toBeNull();
});

test("a quote's notes are not called work performed, and its phone reads as printed", () => {
  h.data = { "shopQuotes:get": DOC };
  render(
    <QuoteEditor
      token="t"
      id={"d1" as Id<"shopQuotes">}
      canArchive
      onBack={nothing}
      onOpenInvoice={nothing}
      onOpenRequest={nothing}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Notes" })).toBeInTheDocument();
  expect(screen.getByText("(817) 555-0142")).toBeInTheDocument();
});

test("Edit job sits in the page header beside the status", () => {
  h.data = {
    "jobs:get": {
      job: { _id: "j1", number: "TSWS-J-1", title: "Gate", status: "lead" },
      can: { edit: true },
      contact: { name: "Jo Reyes", phone: "8175550142" },
      crew: [],
      pastCrew: [],
      contactHistory: [],
      packingSlips: [],
    },
  };
  render(
    <JobDetail
      token="t"
      id={"j1" as Id<"jobs">}
      canArchive
      onBack={nothing}
      onOpenInvoice={nothing}
      onOpenSlip={nothing}
      onOpenRequest={nothing}
      onOpenQuote={nothing}
      onOpenCustomer={nothing}
    />,
  );
  const header = screen
    .getByRole("heading", { level: 1, name: "Gate" })
    .closest(".adm-head");
  expect(
    within(header as HTMLElement).getByRole("button", { name: "Edit job" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "(817) 555-0142" })).toHaveAttribute(
    "href",
    "tel:8175550142",
  );
});

test("a customer's phone reads as printed in the list", () => {
  h.data = {
    "customers:list": [
      {
        _id: "c1",
        kind: "company",
        name: "Example Mill",
        contactName: "Jo Reyes",
        phone: "8175550142",
        status: "active",
      },
    ],
  };
  render(
    <CustomerList
      token="t"
      canAdd={false}
      show=""
      onShow={nothing}
      onOpen={nothing}
    />,
  );
  expect(screen.getByText(/\(817\) 555-0142/)).toBeInTheDocument();
});
