import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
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
