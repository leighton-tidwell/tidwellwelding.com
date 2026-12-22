import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { PackingSlipEditor } from "./packing-slips";

const h = vi.hoisted(() => ({ slip: {} as object }));

vi.mock("convex/react", () => ({
  useQuery: () => h.slip,
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
}));

afterEach(cleanup);

const SLIP = {
  _id: "s1",
  number: "TSWS-PS-010127",
  customerName: "Example Mill",
  shippedAt: Date.UTC(2027, 0, 1, 18),
  lineItems: [],
};

function open(
  invoice: { _id: string; number: string } | null,
  mayRead: boolean,
) {
  h.slip = { ...SLIP, invoice };
  render(
    <PackingSlipEditor
      token="t"
      id={"s1" as Id<"packingSlips">}
      onBack={() => {}}
      onOpenInvoice={mayRead ? () => {} : undefined}
    />,
  );
}

test("the invoice behind a slip is a link only for someone who may read it", () => {
  const invoice = { _id: "i1", number: "TSWS-010127" };
  open(invoice, true);
  expect(screen.getByRole("button", { name: "TSWS-010127" })).toBeTruthy();
  cleanup();

  open(invoice, false);
  expect(screen.getByText(/TSWS-010127/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "TSWS-010127" })).toBeNull();
});

test("making an invoice from a slip is offered only with invoice access", () => {
  open(null, true);
  expect(screen.getByRole("button", { name: /Make invoice/ })).toBeTruthy();
  cleanup();

  open(null, false);
  expect(screen.queryByRole("button", { name: /Make invoice/ })).toBeNull();
});
