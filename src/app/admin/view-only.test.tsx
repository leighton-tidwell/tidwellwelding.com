import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { Questions } from "./ask";
import { InvoiceEditor } from "./invoices";
import { QuoteEditor } from "./shop-quotes";
import { hasUnsaved } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  doc: {} as object,
  /** Every change sent and PDF made, by function name. */
  sent: [] as string[],
  args: [] as object[],
}));

vi.mock("convex/react", () => {
  const send =
    (fn: Parameters<typeof getFunctionName>[0]) => async (args: object) => {
      h.sent.push(getFunctionName(fn));
      h.args.push(args);
      return new ArrayBuffer(0);
    };
  return {
    useQuery: (fn: Parameters<typeof getFunctionName>[0]) =>
      ["shopQuotes:get", "invoices:get"].includes(getFunctionName(fn))
        ? h.doc
        : undefined,
    useMutation: send,
    useAction: send,
  };
});

const DAY = Date.UTC(2027, 0, 8, 18);
const DOC = {
  _id: "d1",
  _creationTime: DAY,
  number: "TSWS-010827",
  canEdit: true,
  status: "draft",
  standing: "draft",
  customerId: "c1",
  customerPo: "EXAMPLE-1",
  notes: "Primed",
  issuedAt: DAY,
  validUntil: DAY,
  dueAt: DAY,
  lineItems: [
    {
      id: "l1",
      qty: 1,
      unit: "ea",
      description: "Frame",
      rateCents: 100_000,
      taxable: false,
    },
  ],
  discountCents: 0,
  taxRateBasisPoints: 0,
  amountPaidCents: 0,
  sendTo: { name: "Example Mill" },
  job: null,
  request: null,
  invoice: null,
  invoices: [],
  packingSlips: [],
  totals: { totalCents: 100_000, paidCents: 0, balanceCents: 100_000 },
};
const milestone = {
  id: "a",
  name: "Deposit",
  share: 10_000,
  due: "On acceptance",
  daysToPay: 7,
};
const PROPOSAL = {
  ...DOC,
  proposal: {
    splitBy: "percent",
    milestones: [milestone],
    terms: {
      progress: "Billed in steps.",
      suspend: "Work stops when a bill is late.",
      changes: "Changes are priced in writing.",
      acceptance: "You accept by email.",
      exclusions: "",
      other: "",
    },
  },
  billing: null,
};
const ACCEPTED = {
  ...PROPOSAL,
  status: "accepted",
  standing: "accepted",
  billing: {
    milestones: [{ id: "a", cents: 100_000, invoice: null }],
    billedCents: 0,
    paidCents: 0,
    leftCents: 100_000,
    drafts: { count: 0, cents: 0 },
  },
};
/** Two that can't be saved or sent as they are, though they were. */
const UNNAMED_MILESTONE = {
  ...PROPOSAL,
  status: "sent",
  standing: "sent",
  proposal: {
    ...PROPOSAL.proposal,
    milestones: [{ ...milestone, name: "" }],
  },
};
const UNNAMED_LINE = {
  ...DOC,
  lineItems: [
    ...DOC.lineItems,
    { ...DOC.lineItems[0], id: "l2", description: "" },
  ],
};

const nothing = () => {};
const opened = vi.fn();
const page = (kind: string, doc: object) => {
  h.doc = doc;
  const shared = { token: "t", onOpenRoot: nothing };
  return (
    <>
      {kind === "invoice" ? (
        <InvoiceEditor
          {...shared}
          id={"d1" as Id<"invoices">}
          canMakeSlip={false}
          back={{ label: "All", to: { name: "invoices" }, onOpen: nothing }}
          onOpenQuote={nothing}
          onOpenProposal={nothing}
          onOpenSlip={nothing}
        />
      ) : (
        <QuoteEditor
          {...shared}
          kind={kind === "proposal" ? "proposal" : "quote"}
          id={"d1" as Id<"shopQuotes">}
          back={(name) => ({ label: "All", to: { name }, onOpen: nothing })}
          onOpenInvoice={opened}
          onOpenRequest={nothing}
        />
      )}
      <Questions />
    </>
  );
};
const buttons = () =>
  screen
    .queryAllByRole("button")
    .filter((button) => !button.matches(":disabled"))
    .map((button) => button.textContent.trim());
const download = () =>
  fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));

beforeEach(() => {
  h.sent = [];
  h.args = [];
  opened.mockClear();
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = nothing;
});
afterEach(cleanup);

describe.each([
  { what: "a quote", kind: "quote", doc: DOC },
  { what: "an invoice", kind: "invoice", doc: DOC },
  { what: "a proposal", kind: "proposal", doc: PROPOSAL },
  { what: "an accepted proposal", kind: "proposal", doc: ACCEPTED },
  {
    what: "a proposal with an unnamed milestone",
    kind: "proposal",
    doc: UNNAMED_MILESTONE,
  },
  { what: "a quote with an unnamed line", kind: "quote", doc: UNNAMED_LINE },
])("$what, for someone who can't change it", ({ kind, doc }) => {
  test("can be read and printed, and offers nothing else", async () => {
    const { unmount } = render(page(kind, doc));
    expect(buttons().length).toBeGreaterThan(1);
    expect(screen.getByLabelText("Status")).toBeEnabled();
    unmount();

    render(page(kind, { ...doc, canEdit: false }));
    expect(buttons()).toEqual(["Download PDF"]);
    // Nothing was taken away, so neither the sentence nor its empty box.
    expect(document.body).not.toHaveTextContent(/any more/);
    expect(document.querySelector(".adm-archived")).toBeNull();
    for (const box of document.querySelectorAll("input, select, textarea")) {
      expect(box).toBeDisabled();
    }
    for (const text of ["EXAMPLE-1", "Primed", "Frame"]) {
      expect(document.body).toHaveTextContent(text);
    }

    download();
    await waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toMatch(/pdf/i);
  });
});

test.each([
  ["quote", { canEdit: false }],
  ["invoice", { canEdit: false }],
  ["proposal", { canEdit: false }],
  ["quote", { archivedAt: DAY }],
])(
  "a saved line that breaks a later rule counts on a %s nobody can change (%o), as in its PDF",
  (kind, over) => {
    const [line] = DOC.lineItems;
    const doc = {
      ...(kind === "proposal" ? ACCEPTED : DOC),
      lineItems: [{ ...line, qty: 2_000_000, rateCents: 1 }],
      totals: { totalCents: 2_000_000 },
    };
    const { rerender } = render(page(kind, doc));
    const shown = () => document.body.textContent.split("20,000.00").length - 1;
    expect(shown()).toBe(0);
    expect(screen.getByText(/^Line 1 is not in the total/)).toBeVisible();

    rerender(page(kind, { ...doc, ...over }));
    expect(screen.queryByText(/not in the total/)).toBeNull();
    expect(
      screen.getByRole("group", { name: "Line item 1" }),
    ).toHaveTextContent("$20,000.00");
    // The line, the subtotal and what it comes to.
    expect(shown()).toBeGreaterThanOrEqual(3);
  },
);

/** Two that a later rule refuses: too many, and with no description. */
const OLD_LINES = [
  { ...DOC.lineItems[0], qty: 2_000_000, rateCents: 1 },
  { ...DOC.lineItems[0], id: "l2", description: "" },
];
const OLD = { lineItems: OLD_LINES, totals: { totalCents: 2_100_000 } };
const HALF = 1_050_000;
const halfBilled = (invoice: object | null) => ({
  ...PROPOSAL,
  ...OLD,
  status: "accepted",
  standing: "accepted",
  proposal: {
    ...PROPOSAL.proposal,
    splitBy: "amount",
    milestones: [
      { ...milestone, share: HALF },
      { ...milestone, id: "b", name: "Finish", share: HALF },
    ],
  },
  billing: {
    ...ACCEPTED.billing,
    milestones: [
      { id: "a", cents: HALF, invoice },
      { id: "b", cents: HALF, invoice: null },
    ],
  },
});
const BILLED = halfBilled({ _id: "i1", number: "TSWS-010927", status: "sent" });
const MILESTONE_INVOICE = {
  ...DOC,
  ...OLD,
  milestone: { id: "a", taxCents: 0 },
};

const VOID = { ...DOC, ...OLD, status: "void", standing: "void" };

describe.each([
  { what: "a billed proposal", kind: "proposal", doc: BILLED },
  { what: "a milestone's invoice", kind: "invoice", doc: MILESTONE_INVOICE },
])("saved lines that break later rules, on $what", ({ kind, doc }) => {
  test("are in the total, for who can't change it either", () => {
    const { rerender } = render(page(kind, doc));
    for (const canEdit of [true, false]) {
      rerender(page(kind, { ...doc, canEdit }));
      expect(screen.queryByText(/not in the total/)).toBeNull();
      expect(
        screen.getByRole("group", { name: "Line item 1" }),
      ).toHaveTextContent("$20,000.00");
      expect(document.body).toHaveTextContent("$21,000.00");
      expect(document.body).not.toHaveTextContent(/incomplete/);
    }
  });

  test("don't stop its notes, and are not sent with them", async () => {
    render(page(kind, doc));
    fireEvent.change(screen.getByDisplayValue("Primed"), {
      target: { value: "Two coats" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toMatch(/:update$/);
    expect(h.args[0]).toMatchObject({ notes: "Two coats" });
    expect(h.args[0]).not.toHaveProperty("lineItems");
    expect(h.args[0]).not.toHaveProperty("proposal");
  });
});

test.each([
  ["billed proposal", "proposal", BILLED],
  ["milestone's invoice", "invoice", MILESTONE_INVOICE],
  ["void invoice", "invoice", VOID],
])(
  "saved lines that break later rules don't stop the PDF of a %s, and are not saved again by it",
  async (_, kind, doc) => {
    render(page(kind, doc));
    download();
    await waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toMatch(/pdf/i);
  },
);

test("saved lines that break later rules don't stop the next milestone's invoice while the price is locked, and do while they can be corrected", async () => {
  const { rerender } = render(page("proposal", BILLED));
  const bill = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Invoice this: Finish" }),
    );
  bill();
  await waitFor(() => expect(opened).toHaveBeenCalled());
  expect(h.sent).toEqual(["invoices:createFromMilestone"]);
  expect(h.args[0]).toMatchObject({ milestoneId: "b", cents: HALF });

  // Its invoice was voided, so the lines can be corrected.
  rerender(page("proposal", halfBilled(null)));
  expect(screen.getByText(/^Line 1 is not in the total/)).toBeVisible();
  fireEvent.change(screen.getByDisplayValue("Primed"), {
    target: { value: "Two coats" },
  });
  h.sent = [];
  for (const press of [
    bill,
    download,
    () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })),
  ]) {
    press();
    await act(async () => {});
    expect(h.sent).toEqual([]);
    expect(screen.getAllByLabelText("Qty")[0]).toBeInvalid();
    expect(screen.getAllByLabelText(/^Description/)[1]).toBeInvalid();
  }
});

test("an accepted quote's invoice opens, and can't be made, for someone who can't change the quote", async () => {
  const quote = { ...DOC, status: "accepted", canEdit: false };
  const { rerender } = render(page("quote", quote));
  expect(screen.queryByRole("button", { name: /invoice/i })).toBeNull();

  const invoice = { _id: "i1", number: "TSWS-010927" };
  rerender(page("quote", { ...quote, invoice }));
  fireEvent.click(screen.getByRole("button", { name: /Open invoice/ }));
  await waitFor(() => expect(opened).toHaveBeenCalled());
  expect(h.sent).toEqual([]);
});

describe.each(["quote", "invoice", "proposal"])(
  "losing the right to change an open %s",
  (kind) => {
    const doc = kind === "proposal" ? PROPOSAL : DOC;
    const lose = (over: object = {}) => ({ ...doc, ...over, canEdit: false });

    test("says that the typing was not saved, sends none of it, and keeps it for when the right is back", async () => {
      const { rerender } = render(page(kind, doc));
      const notes = () => screen.getByDisplayValue(/^Pr|^Two/);
      fireEvent.change(notes(), { target: { value: "Two coats" } });
      expect(hasUnsaved()).toBe(true);

      rerender(page(kind, lose()));
      expect(
        screen.getByText(new RegExp(`^You can't change this ${kind} any more`)),
      ).toHaveTextContent(/not saved/);
      expect(document.body).toHaveTextContent("Primed");
      expect(document.body).not.toHaveTextContent("Two coats");
      download();
      await waitFor(() => expect(h.sent).toHaveLength(1));
      expect(h.sent[0]).toMatch(/pdf/i);

      rerender(page(kind, doc));
      expect(
        screen.getByText(`You can change this ${kind} now.`),
      ).toBeVisible();
      expect(notes()).toHaveValue("Two coats");
      expect(
        screen.getByRole("button", { name: "Save changes" }),
      ).toBeEnabled();
    });

    test("says that the status picked was not updated", () => {
      const { rerender } = render(page(kind, doc));
      fireEvent.change(screen.getByLabelText("Status"), {
        target: { value: "sent" },
      });
      rerender(page(kind, lose()));
      expect(
        screen.getByText(/The status you picked was not updated\./),
      ).toBeVisible();
      expect(hasUnsaved()).toBe(false);
      expect(h.sent).toEqual([]);
    });
  },
);

test.each([
  ["quote", "archived and restored", { archivedAt: DAY }],
  ["proposal", "archived and restored", { archivedAt: DAY }],
  ["invoice", "archived and restored", { archivedAt: DAY }],
  ["invoice", "voided and set back", { status: "void", standing: "void" }],
])(
  "that an open %s can be changed now is old news once it is %s",
  (kind, _, over) => {
    const doc = kind === "proposal" ? PROPOSAL : DOC;
    const { rerender } = render(page(kind, { ...doc, canEdit: false }));
    const note = () => screen.queryByText(`You can change this ${kind} now.`);
    expect(note()).toBeNull();
    rerender(page(kind, doc));
    expect(note()).toBeVisible();

    rerender(page(kind, { ...doc, ...over }));
    expect(note()).toBeNull();
    rerender(page(kind, doc));
    expect(note()).toBeNull();
    expect(screen.getByLabelText("Status")).toBeEnabled();
  },
);

test.each([
  ["milestone", "Deposit"],
  ["terms", "Billed in steps."],
])(
  "losing the right puts a proposal's typed %s out of sight, and the PDF does not save it",
  async (_, saved) => {
    const { rerender } = render(page("proposal", PROPOSAL));
    const box = screen.getByDisplayValue(saved);
    fireEvent.change(box, { target: { value: "Typed, not saved" } });
    expect(box).toHaveValue("Typed, not saved");

    rerender(page("proposal", { ...PROPOSAL, canEdit: false }));
    expect(document.body).toHaveTextContent(saved);
    expect(document.body).not.toHaveTextContent("Typed, not saved");
    expect(screen.queryByDisplayValue("Typed, not saved")).toBeNull();

    download();
    await waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toMatch(/pdf/i);
  },
);

test.each([
  ["line", "Add line", /^Description/],
  ["milestone", "Add milestone", "Name"],
])(
  "losing the right hides what was typed in a removed %s until it is back",
  (noun, add, label) => {
    const { rerender } = render(page("proposal", PROPOSAL));
    fireEvent.click(screen.getByRole("button", { name: add }));
    const boxes = () => screen.getAllByLabelText(label);
    fireEvent.change(boxes()[1] as HTMLElement, { target: { value: "Oops" } });
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`^Remove ${noun} 2`) }),
    );
    const removed = () => screen.queryByText(`Removed ${noun} 2: Oops.`);
    expect(removed()).toBeVisible();

    rerender(page("proposal", { ...PROPOSAL, canEdit: false }));
    expect(document.body).not.toHaveTextContent("Oops");
    expect(buttons()).toEqual(["Download PDF"]);

    rerender(page("proposal", PROPOSAL));
    expect(removed()).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Undo remove" }));
    expect(boxes()[1]).toHaveValue("Oops");
  },
);

test("losing the right while asked why closes the question and sends nothing", async () => {
  const paid = { ...DOC, status: "paid", standing: "paid" };
  const { rerender } = render(page("invoice", paid));
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: "void" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Update status" }));
  expect(await screen.findByRole("dialog")).toBeVisible();
  await act(async () => rerender(page("invoice", { ...paid, canEdit: false })));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.getByText(/The status you picked was not updated\./),
  ).toBeVisible();
  expect(h.sent).toEqual([]);
});
