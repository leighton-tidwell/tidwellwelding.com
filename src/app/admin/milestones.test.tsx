import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import type { Schedule } from "../../../convex/proposalMath";
import { Questions } from "./ask";
import { QuoteEditor } from "./shop-quotes";
import { hasUnsaved } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  quote: {} as Record<string, unknown>,
  /** Every change sent, by function name. */
  sent: [] as [string, Record<string, unknown>][],
  answer: async (_name: string) => {},
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(fn) === "shopQuotes:get" ? h.quote : undefined,
  useMutation:
    (fn: Parameters<typeof getFunctionName>[0]) =>
    (args: Record<string, unknown>) => {
      h.sent.push([getFunctionName(fn), args]);
      return h.answer(getFunctionName(fn));
    },
  useAction: () => async () => {},
}));

const DAY = Date.UTC(2027, 0, 8, 18);
const half = (id: string, name: string) => ({
  id,
  name,
  share: 5000,
  due: "On acceptance",
  daysToPay: 7,
});
const HALVES: Schedule = {
  splitBy: "percent",
  milestones: [half("a", "Deposit"), half("b", "Finish")],
};
const proposal = (schedule: Schedule, over: object = {}) => ({
  _id: "p1",
  _creationTime: DAY,
  number: "TSWS-P-010827",
  status: "draft",
  customerId: "c1",
  issuedAt: DAY,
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
  sendTo: { name: "Example Mill" },
  job: null,
  request: null,
  invoice: null,
  proposal: schedule,
  ...over,
});

const nothing = () => {};
const editor = () => (
  <QuoteEditor
    // An old link names it a quote. It is a proposal all the same.
    kind="quote"
    token="t"
    id={"p1" as Id<"shopQuotes">}
    canArchive
    onOpenRoot={nothing}
    back={(name) => ({ label: `All ${name}`, to: { name }, onOpen: nothing })}
    onOpenInvoice={nothing}
    onOpenRequest={nothing}
  />
);
const open = (schedule: Schedule, over?: object) => {
  h.quote = proposal(schedule, over);
  return render(editor());
};
const card = () => within(screen.getByRole("region", { name: "Milestones" }));
const row = (at: number) =>
  within(card().getByRole("group", { name: `Milestone ${at}` }));
const names = () =>
  card()
    .getAllByLabelText<HTMLInputElement>("Name")
    .map(({ value }) => value);
const type = (box: HTMLElement, value: string) =>
  fireEvent.change(box, { target: { value } });
const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const updates = () =>
  h.sent.flatMap(([name, args]) => (name === "shopQuotes:update" ? args : []));

beforeEach(() => {
  h.sent = [];
  h.answer = async () => {};
});
afterEach(cleanup);

test("a proposal has its milestones, a PDF, and no invoice to make yet", () => {
  open(HALVES);
  expect(names()).toEqual(["Deposit", "Finish"]);
  expect(row(1).getByText("$500.00")).toBeInTheDocument();
  expect(card().getByText("Adds up to 100%.")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Download PDF" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /invoice/i })).toBeNull();
  expect(screen.getByRole("link", { name: /All proposals/ })).toHaveAttribute(
    "href",
    expect.stringContaining("screen=proposals"),
  );
});

test("the shares are of the total with tax", () => {
  open(
    {
      splitBy: "amount",
      milestones: [{ ...half("a", "All"), share: 108_250 }],
    },
    {
      lineItems: [
        {
          id: "l1",
          qty: 1,
          unit: "ea",
          description: "Frame",
          rateCents: 100_000,
          taxable: true,
        },
      ],
      taxRateBasisPoints: 825,
    },
  );
  expect(card().getByText(/^Adds up to \$1,082\.50/)).toBeInTheDocument();
});

test("what is typed while a save runs is kept, and is not saved yet", async () => {
  const { rerender } = open(HALVES);
  type(row(1).getByLabelText("Name"), "Start");
  let finish = () => {};
  h.answer = () =>
    new Promise((done) => {
      finish = done;
    });
  press("Save changes");
  await waitFor(() => expect(updates()).toHaveLength(1));
  type(row(1).getByLabelText("Name"), "Start of work");
  h.quote = proposal({
    ...HALVES,
    milestones: [half("a", "Start"), half("b", "Finish")],
  });
  rerender(editor());
  await act(async () => finish());
  expect(names()[0]).toBe("Start of work");
  expect(card().queryByText(/Someone else/)).toBeNull();
  expect(hasUnsaved()).toBe(true);
});

test("one Save sends the milestones with what they were", async () => {
  open(HALVES);
  type(row(2).getByLabelText("Share (%)"), "33.34");
  type(row(2).getByLabelText("Days to pay"), "30");
  expect(row(2).getByText("$333.40")).toBeInTheDocument();
  expect(card().getByText(/add up to 83\.34%/)).toBeInTheDocument();
  expect(hasUnsaved()).toBe(true);
  press("Save changes");
  await waitFor(() => expect(updates()).toHaveLength(1));
  expect(updates()[0]).toMatchObject({
    proposal: {
      splitBy: "percent",
      milestones: [
        HALVES.milestones[0],
        { ...HALVES.milestones[1], share: 3334, daysToPay: 30 },
      ],
    },
    proposalWas: HALVES,
  });
});

test("the split changes to dollars before anything is saved", () => {
  open(HALVES);
  type(row(1).getByLabelText("Share (%)"), "70");
  type(row(2).getByLabelText("Share (%)"), "30");
  type(card().getByLabelText("Split the price by"), "amount");
  expect(row(1).getByLabelText("Share ($)")).toHaveValue("700.00");
  expect(row(2).getByLabelText("Share ($)")).toHaveValue("300.00");
  // On the page, and read out.
  expect(card().getAllByText(/^Adds up to \$1,000\.00/)).toHaveLength(2);
  expect(updates()).toHaveLength(0);
});

test("the split does not change while that would lose a share", () => {
  open(HALVES, { lineItems: [] });
  const split = () => card().getByLabelText("Split the price by");
  expect(split()).toBeDisabled();
  cleanup();

  open(HALVES);
  type(row(1).getByLabelText("Share (%)"), "5o");
  expect(split()).toBeDisabled();
  type(row(1).getByLabelText("Share (%)"), "50");
  type(split(), "amount");
  expect(split()).toBeEnabled();
  // The price is $1,000.00 so far.
  type(row(1).getByLabelText("Share ($)"), "5000");
  expect(split()).toBeDisabled();
});

test("a split that waits for a price says so", () => {
  open(HALVES, { lineItems: [] });
  expect(
    card().getByLabelText("Split the price by"),
  ).toHaveAccessibleDescription("To change this, add a price first.");
});

test("characters the PDF can't print are not taken", () => {
  open(HALVES);
  for (const label of ["Name", "When it is due"]) {
    type(row(1).getByLabelText(label), "Weld 🔥 only");
    expect(row(1).getByLabelText(label)).toHaveValue("Weld  only");
  }
});

test("a share or day that can't be used is not saved, and its box takes the focus", () => {
  open(HALVES);
  for (const [label, wrong, says] of [
    ["Share (%)", "33.333", /from 0 to 100/],
    ["Share (%)", "101", /from 0 to 100/],
    ["Days to pay", "1.5", /whole days/],
  ] as const) {
    const box = row(1).getByLabelText<HTMLInputElement>(label);
    const right = box.value;
    type(box, wrong);
    press("Save changes");
    expect(box).toHaveFocus();
    expect(row(1).getByText(says)).toBeInTheDocument();
    type(box, right);
  }
  expect(updates()).toHaveLength(0);
});

test("a milestone moves by keyboard and keeps the focus on its button", () => {
  open(HALVES);
  const down = screen.getByRole("button", { name: "Move milestone 1 down" });
  down.focus();
  fireEvent.click(down);
  expect(names()).toEqual(["Finish", "Deposit"]);
  expect(
    screen.getByRole("button", { name: "Move milestone 2 down" }),
  ).toHaveFocus();
  expect(card().getByText("Moved Deposit to 2 of 2.")).toBeInTheDocument();
  // It is the last one now, so there is nowhere to go.
  press("Move milestone 2 down");
  expect(names()).toEqual(["Finish", "Deposit"]);
});

test("a removed milestone comes back", () => {
  open(HALVES);
  press("Remove milestone 1");
  expect(names()).toEqual(["Finish"]);
  expect(card().getByText("Removed milestone 1: Deposit.")).toBeInTheDocument();
  press("Undo remove");
  expect(names()).toEqual(["Deposit", "Finish"]);
  expect(hasUnsaved()).toBe(false);
});

test("a new milestone starts at seven days", () => {
  open({ splitBy: "percent", milestones: [] });
  press("Add milestone");
  expect(row(1).getByLabelText("Days to pay")).toHaveValue("7");
  expect(row(1).getByLabelText("Name")).toHaveFocus();
  // The last one gone, what is left to press is the way back.
  press("Remove milestone 1");
  expect(screen.getByRole("button", { name: "Undo remove" })).toHaveFocus();
});

test("Sent saves the form first, and says so when that is refused", async () => {
  open(HALVES);
  type(row(1).getByLabelText("Name"), "Start");
  type(screen.getByLabelText("Status"), "sent");
  press("Update status");
  await waitFor(() =>
    expect(h.sent.map(([name]) => name)).toEqual([
      "shopQuotes:update",
      "shopQuotes:setStatus",
    ]),
  );
  cleanup();

  h.sent = [];
  h.answer = async () => {
    throw new ConvexError("Not saved. No.");
  };
  open(HALVES);
  type(row(1).getByLabelText("Name"), "Start");
  type(screen.getByLabelText("Status"), "sent");
  press("Update status");
  expect(await screen.findByText("Not updated. No.")).toBeInTheDocument();
  expect(h.sent.map(([name]) => name)).toEqual(["shopQuotes:update"]);
});

test("going back to Sent asks why first, then saves the form and sends the reason", async () => {
  render(<Questions />);
  open(HALVES, { status: "accepted" });
  type(row(1).getByLabelText("Name"), "Start");
  type(screen.getByLabelText("Status"), "sent");
  press("Update status");
  const why = within(await screen.findByRole("dialog"));
  expect(
    why.getByText("Why is this proposal going from Accepted to Sent?"),
  ).toBeInTheDocument();
  expect(
    why.getByText("Your other changes on this page will be saved first."),
  ).toBeInTheDocument();
  expect(h.sent).toEqual([]);

  h.answer = async () => {
    throw new ConvexError("Not saved. No.");
  };
  type(why.getByLabelText(/^Reason/), "Picked the wrong one");
  fireEvent.click(why.getByRole("button", { name: "Set to Sent" }));
  expect(await why.findByText("Not updated. No.")).toBeInTheDocument();
  expect(h.sent.map(([name]) => name)).toEqual(["shopQuotes:update"]);

  h.sent = [];
  h.answer = async () => {};
  fireEvent.click(why.getByRole("button", { name: "Set to Sent" }));
  await waitFor(() =>
    expect(h.sent.map(([name]) => name)).toEqual([
      "shopQuotes:update",
      "shopQuotes:setStatus",
    ]),
  );
  expect(h.sent[1]?.[1]).toMatchObject({
    status: "sent",
    was: "accepted",
    reason: "Picked the wrong one",
  });
});

test("an expired proposal saves its milestones before a status", async () => {
  render(<Questions />);
  open(HALVES, { status: "expired" });
  type(row(1).getByLabelText("Name"), "Start");
  type(screen.getByLabelText("Status"), "accepted");
  press("Update status");
  const why = within(await screen.findByRole("dialog"));
  expect(why.getByText(/will be saved first/)).toBeInTheDocument();
  type(why.getByLabelText(/^Reason/), "They said yes after all");
  fireEvent.click(why.getByRole("button", { name: "Set to Accepted" }));
  await waitFor(() =>
    expect(h.sent.map(([name]) => name)).toEqual([
      "shopQuotes:update",
      "shopQuotes:setStatus",
    ]),
  );
});

test("an expired proposal with a new date does not save its form before a status", async () => {
  // A date saved first would set it to Sent, and then the pick is refused.
  render(<Questions />);
  open(HALVES, { status: "expired" });
  type(row(1).getByLabelText("Name"), "Start");
  type(screen.getByLabelText("Valid until"), "2027-02-08");
  type(screen.getByLabelText("Status"), "accepted");
  press("Update status");
  const why = within(await screen.findByRole("dialog"));
  expect(why.queryByText(/will be saved first/)).toBeNull();
  type(why.getByLabelText(/^Reason/), "They said yes after all");
  fireEvent.click(why.getByRole("button", { name: "Set to Accepted" }));
  await waitFor(() =>
    expect(h.sent).toEqual([
      [
        "shopQuotes:setStatus",
        expect.objectContaining({ status: "accepted", was: "expired" }),
      ],
    ]),
  );
  expect(names()[0]).toBe("Start");
  expect(hasUnsaved()).toBe(true);
});

test("a date that makes an expired proposal Sent again says so", async () => {
  const { rerender } = open(HALVES, { status: "expired" });
  type(screen.getByLabelText("Valid until"), "2099-02-08");
  press("Save changes");
  await waitFor(() => expect(updates()).toMatchObject([{ was: "expired" }]));
  h.quote = proposal(HALVES, { status: "sent" });
  rerender(editor());
  expect(
    await screen.findByText("Saved. This proposal is Sent again."),
  ).toBeInTheDocument();
});

test("somebody else's change is told, and can be taken instead", async () => {
  const { rerender } = open(HALVES);
  type(row(1).getByLabelText("Name"), "Mine");
  const theirs = {
    ...HALVES,
    milestones: [half("a", "Theirs"), half("b", "Finish")],
  };
  h.quote = proposal(theirs);
  rerender(editor());
  expect(
    card().getByText(/Someone else has changed the milestones/),
  ).toBeInTheDocument();
  expect(names()[0]).toBe("Mine");
  press("Drop mine and show theirs");
  expect(names()[0]).toBe("Theirs");
  expect(hasUnsaved()).toBe(false);
});

test("a milestone typed back to what it was does not undo a later change", () => {
  const { rerender } = open(HALVES);
  type(row(1).getByLabelText("Name"), "Mine");
  type(row(1).getByLabelText("Name"), "Deposit");
  h.quote = proposal({
    ...HALVES,
    milestones: [half("a", "Theirs"), half("b", "Finish")],
  });
  rerender(editor());
  expect(names()[0]).toBe("Theirs");
});

test("an archived proposal reads as text", () => {
  open(HALVES, { archivedAt: DAY });
  expect(card().queryByRole("textbox")).toBeNull();
  expect(card().queryByRole("button")).toBeNull();
  expect(card().getByText("Deposit")).toBeInTheDocument();
});
