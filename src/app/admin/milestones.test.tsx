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
import { acceptedMeanwhile } from "../../../convex/lib/documentStatus";
import type { Milestone, Schedule } from "../../../convex/proposalMath";
import { Questions } from "./ask";
import { QuoteEditor } from "./shop-quotes";
import { hasUnsaved, signOutSafely, startSession } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  quote: {} as Record<string, unknown>,
  /** Every change sent, by function name. */
  sent: [] as [string, Record<string, unknown>][],
  answer: async (_name: string): Promise<unknown> => undefined,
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
  canEdit: true,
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
  totals: { totalCents: 100_000 },
  sendTo: { name: "Example Mill" },
  job: null,
  request: null,
  invoice: null,
  proposal: schedule,
  billing: null,
  ...over,
});

/** An accepted one worth $1,000.00 in halves, with an invoice for some. */
const accepted = (
  billed: { [milestone: string]: { status: string; dueAt?: number } } = {},
) => {
  const all = Object.values(billed);
  const drafts = all.filter(({ status }) => status === "draft").length;
  const cents = 50_000 * (all.length - drafts);
  return {
    status: "accepted",
    billing: {
      milestones: HALVES.milestones.map(({ id }) => ({
        id,
        cents: 50_000,
        invoice: billed[id]
          ? { _id: `i-${id}`, number: `TSWS-${id}`, ...billed[id] }
          : null,
      })),
      billedCents: cents,
      paidCents: 0,
      leftCents: 100_000 - cents,
      drafts: { count: drafts, cents: 50_000 * drafts },
    },
  };
};

const nothing = () => {};
const opened = vi.fn();
const editor = () => (
  <QuoteEditor
    // An old link names it a quote. It is a proposal all the same.
    kind="quote"
    token="t"
    id={"p1" as Id<"shopQuotes">}
    onOpenRoot={nothing}
    back={(name) => ({ label: `All ${name}`, to: { name }, onOpen: nothing })}
    onOpenInvoice={opened}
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
  opened.mockClear();
});
afterEach(() => {
  cleanup();
  startSession();
});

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
    new Promise<void>((done) => {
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

test("characters the PDF can't print are not taken, and the milestone says so", () => {
  open(HALVES);
  const said = "Characters the PDF can't print were left out.";
  for (const label of ["Name", "When it is due"]) {
    const box = row(1).getByLabelText<HTMLInputElement>(label);
    fireEvent.change(box, {
      target: { value: "Weld 🔥 only", selectionStart: 7, selectionEnd: 7 },
    });
    expect(box).toHaveValue("Weld  only");
    expect(box.selectionStart).toBe(5);
    expect(row(1).getByText(said).closest("[role=status]")).not.toBeNull();
    expect(box).toHaveAccessibleDescription(said);
    expect(row(2).queryByText(said)).toBeNull();
    // A non-breaking space, as pasted from Word, prints as a space.
    type(box, "Net\u00a030\u202fdeposit");
    expect(box).toHaveValue("Net 30 deposit");
    expect(row(1).queryByText(said)).toBeNull();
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

test("a send that a milestone keeps back goes to its box, not to the server", () => {
  const [first, last] = HALVES.milestones as [Milestone, Milestone];
  for (const [change, label, says] of [
    [{ name: "" }, "Name", /can send this: Milestone 2 needs a name/],
    [
      { due: "" },
      "When it is due",
      /can send this: Milestone 2 needs when it is due/,
    ],
    [{ share: 0 }, "Share (%)", /can send this: Milestone 2 needs a share/],
    [{ share: 4000 }, "Share (%)", /can send this: Milestones add up to 90%/],
  ] as const) {
    open({ ...HALVES, milestones: [first, { ...last, ...change }] });
    const box = row(2).getByLabelText(label);
    expect(box).not.toHaveAccessibleDescription(says);
    type(screen.getByLabelText("Status"), "sent");
    press("Update status");
    expect(box).toHaveFocus();
    expect(box).toHaveAccessibleDescription(says);
    cleanup();
  }
  expect(h.sent).toEqual([]);
});

test("what kept a send back is said once, under its box, until that is right", () => {
  const [first, last] = HALVES.milestones as [Milestone, Milestone];
  open({ ...HALVES, milestones: [first, { ...last, name: "", due: "" }] });
  const refused = /^Before you can send this/;
  const inWay = () =>
    card()
      .getAllByText(/Before you can send this/)
      .filter((one) => !one.closest("[role=status]"));
  type(screen.getByLabelText("Status"), "sent");
  press("Update status");
  const name = row(2).getByLabelText("Name");
  expect(name).toHaveAccessibleDescription(refused);
  expect(inWay()).toHaveLength(1);
  // The next one is said below, not in red in the row, until the next press.
  type(name, "F");
  expect(name).not.toHaveAccessibleDescription(refused);
  const due = row(2).getByLabelText("When it is due");
  fireEvent.blur(name, { relatedTarget: due });
  expect(due).not.toHaveAccessibleDescription(refused);
  expect(inWay()).toHaveLength(1);
  press("Update status");
  expect(due).toHaveAccessibleDescription(refused);
  expect(inWay()).toHaveLength(1);
});

test("a wrong sum that kept a send back is said once", () => {
  const [first, last] = HALVES.milestones as [Milestone, Milestone];
  open({ ...HALVES, milestones: [first, { ...last, share: 4000 }] });
  expect(card().getAllByText(/add up to 90%/)).toHaveLength(1);
  type(screen.getByLabelText("Status"), "sent");
  press("Update status");
  expect(card().getAllByText(/add up to 90%/)).toHaveLength(1);
  expect(row(2).getByText(/add up to 90%/)).toBeInTheDocument();
});

test("a send that was refused is not held against a draft that stays one", () => {
  const [first, last] = HALVES.milestones as [Milestone, Milestone];
  open({ ...HALVES, milestones: [first, { ...last, name: "" }] });
  const status = screen.getByLabelText("Status");
  const name = row(2).getByLabelText("Name");
  type(status, "sent");
  press("Update status");
  expect(name).toBeInvalid();
  type(status, "draft");
  expect(name).not.toBeInvalid();
  // Nor is it red before the next press.
  type(status, "sent");
  expect(name).not.toBeInvalid();
});

test("a draft with a milestone that keeps it from being sent can be saved", async () => {
  open(HALVES);
  type(row(2).getByLabelText("Name"), "");
  expect(card().getByText(/Before you can send this:/)).toBeVisible();
  type(screen.getByLabelText("Status"), "accepted");
  expect(
    card().getByText(/Before you can set this to Accepted: Milestone 2/),
  ).toBeVisible();
  type(screen.getByLabelText("Status"), "draft");
  press("Save changes");
  await waitFor(() => expect(updates()).toHaveLength(1));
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

test("a sent proposal saves its form before going back to Draft, unless it can't be saved as Sent", async () => {
  render(<Questions />);
  const back = async (change: () => void) => {
    h.sent = [];
    const { unmount } = open(HALVES, { status: "sent" });
    change();
    type(screen.getByLabelText("Status"), "draft");
    press("Update status");
    const why = within(await screen.findByRole("dialog"));
    type(why.getByLabelText(/^Reason/), "Not ready yet");
    fireEvent.click(why.getByRole("button", { name: "Set to Draft" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    unmount();
    return h.sent.map(([sent]) => sent);
  };
  const rename = (to: string) => () => type(row(1).getByLabelText("Name"), to);
  expect(await back(rename("Start"))).toEqual([
    "shopQuotes:update",
    "shopQuotes:setStatus",
  ]);
  expect(await back(rename(""))).toEqual(["shopQuotes:setStatus"]);
  // No price, which is no one box's fault.
  const free = () => type(screen.getByLabelText(/^(Rate|Price)/), "0");
  expect(await back(free)).toEqual(["shopQuotes:setStatus"]);
  // To go out it has to be saved, and the server says why it can't be.
  open(HALVES, { status: "sent" });
  free();
  h.sent = [];
  type(screen.getByLabelText("Status"), "accepted");
  press("Update status");
  await waitFor(() => expect(h.sent.length).toBeGreaterThan(0));
  expect(h.sent[0]?.[0]).toBe("shopQuotes:update");
});

test("the status says how to mark it Expired by hand, or once billed, what to void", () => {
  const { rerender } = open(HALVES, { status: "sent", validUntil: DAY });
  const status = screen.getByLabelText("Status");
  expect(status).toHaveAccessibleDescription(/^To mark it Expired by hand/);
  const billed = accepted({ a: { status: "sent", dueAt: DAY } });
  h.quote = proposal(HALVES, { ...billed, validUntil: DAY });
  rerender(editor());
  expect(status).toHaveAccessibleDescription(/^To change the status, void/);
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

test("Invoice this saves what is typed, then bills the share on screen", async () => {
  h.answer = async (name) =>
    name === "invoices:createFromMilestone" ? "i1" : undefined;
  open(HALVES, accepted());
  type(row(1).getByLabelText("Share (%)"), "40");
  type(row(2).getByLabelText("Share (%)"), "60");
  press("Invoice this: Finish");
  await waitFor(() => expect(opened).toHaveBeenCalledWith("i1"));
  expect(h.sent.map(([name]) => name)).toEqual([
    "shopQuotes:update",
    "invoices:createFromMilestone",
  ]);
  expect(h.sent[1]?.[1]).toEqual({
    token: "t",
    id: "p1",
    milestoneId: "b",
    cents: 60_000,
  });
});

test("pressed twice, a milestone is billed once, and a refusal is told", async () => {
  let refuse: (err: Error) => void = () => {};
  h.answer = () =>
    new Promise((_, reject) => {
      refuse = reject;
    });
  open(HALVES, accepted());
  press("Invoice this: Deposit");
  press("Invoice this: Deposit");
  press("Invoice this: Finish");
  expect(h.sent).toHaveLength(1);
  refuse(new ConvexError("The milestones have changed."));
  expect(await row(1).findByRole("alert")).toHaveTextContent(
    "The milestones have changed.",
  );
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(opened).not.toHaveBeenCalled();
});

test("a refusal stays with its milestone when that moves, and is still told when it is gone", async () => {
  h.answer = async () => {
    throw new ConvexError("The milestones have changed.");
  };
  const { rerender } = open(HALVES, accepted());
  press("Invoice this: Finish");
  await row(2).findByRole("alert");
  const [deposit, finish] = HALVES.milestones;
  h.quote = proposal(
    { ...HALVES, milestones: [finish!, deposit!] },
    accepted(),
  );
  rerender(editor());
  expect(row(1).getByRole("alert")).toBeInTheDocument();
  h.quote = proposal({ ...HALVES, milestones: [deposit!] }, accepted());
  rerender(editor());
  expect(card().queryByRole("alert")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The milestones have changed.",
  );
});

test("a locked milestone split by dollars says its amount once", () => {
  const dollars: Schedule = {
    splitBy: "amount",
    milestones: HALVES.milestones.map((one) => ({ ...one, share: 50_000 })),
  };
  open(dollars, accepted({ a: { status: "sent", dueAt: DAY } }));
  expect(row(1).getAllByText(/500\.00/)).toHaveLength(1);
  expect(row(1).queryByText("Share ($)")).toBeNull();
});

test("a billed milestone links its invoice, and the price is locked while the rest is not", () => {
  open(HALVES, accepted({ a: { status: "sent", dueAt: DAY - 9e9 } }));
  expect(row(1).getByRole("link", { name: "TSWS-a" })).toHaveAttribute(
    "href",
    expect.stringContaining("i-a"),
  );
  expect(row(1).queryByRole("button")).toBeNull();
  // There is no other status to pick.
  expect(screen.queryByRole("button", { name: "Update status" })).toBeNull();
  // Everything but the way to bill the other one.
  expect(row(2).getAllByRole("button")).toEqual([
    row(2).getByRole("button", { name: "Invoice this: Finish" }),
  ]);
  expect(row(2).getByRole("button")).toBeEnabled();
  expect(card().queryByRole("textbox")).toBeNull();
  expect(card().queryByRole("combobox")).toBeNull();
  const terms = within(screen.getByRole("region", { name: "Terms" }));
  expect(terms.getByText(/Work is billed by/)).toBeVisible();
  expect(terms.queryByRole("textbox")).toBeNull();
  expect(terms.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Rate" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add line" })).toBeNull();
  expect(screen.getByText(/milestones and terms are locked/)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Notes" })).toBeEnabled();
  const status = screen.getByLabelText<HTMLSelectElement>("Status");
  expect(status).toHaveAccessibleDescription(
    /void or archive its invoices first/,
  );
  expect([...status.options].map(({ text }) => text)).toEqual(["Accepted"]);

  const billing = within(screen.getByRole("region", { name: "Billing" }));
  for (const [label, amount] of [
    ["Paid (0%)", "$0.00"],
    ["Billed, not paid (50%)", "$500.00"],
    ["Left to bill (50%)", "$500.00"],
  ] as const) {
    expect(billing.getByText(label).parentElement).toHaveTextContent(amount);
  }
  expect(billing.queryByText(/draft/)).toBeNull();
});

test("a draft locks the price and is a note under the money, not part of it", () => {
  open(HALVES, accepted({ a: { status: "draft" } }));
  expect(
    screen.getByText(/^A milestone has an invoice, so the price/),
  ).toBeVisible();
  const billing = within(screen.getByRole("region", { name: "Billing" }));
  expect(
    billing.getByText("Billed, not paid (0%)").parentElement,
  ).toHaveTextContent("$0.00");
  expect(
    billing.getByText("1 draft invoice for $500.00 not counted until sent."),
  ).toBeVisible();
});

test("a price typed while somebody else bills it goes, and says so, but notes stay", async () => {
  const { rerender } = open(HALVES, accepted());
  type(screen.getByLabelText("Rate"), "2000");
  // Not a number, and still in the lines when they lock.
  type(screen.getByLabelText("Qty"), "2 ft");
  type(row(1).getByLabelText("Name"), "Mine");
  type(screen.getByRole("textbox", { name: "Notes" }), "Call first");
  h.quote = proposal(HALVES, accepted({ b: { status: "draft" } }));
  rerender(editor());
  expect(screen.getByText(/had typed there was not saved/)).toBeInTheDocument();
  expect(row(1).getByText("Deposit")).toBeInTheDocument();
  press("Save changes");
  await waitFor(() => expect(updates()).toHaveLength(1));
  expect(updates()[0]).toMatchObject({ notes: "Call first" });
  expect(updates()[0]).not.toHaveProperty("lineItems");
  expect(updates()[0]).not.toHaveProperty("proposal");

  // Its invoice is voided, so it all opens again.
  h.quote = proposal(HALVES, accepted());
  rerender(editor());
  expect(row(1).getByLabelText("Name")).toHaveValue("Deposit");
  expect(screen.queryByText(/are locked/)).toBeNull();
});

test.each([
  ["a price", () => screen.getByLabelText("Rate"), "2000"],
  ["a milestone", () => row(1).getByLabelText("Name"), "Mine"],
  ["terms", () => screen.getByLabelText("Late payment"), "Mine."],
])(
  "%s typed before somebody else accepted it is refused once, and stays",
  async (_, box, typed) => {
    const { rerender } = open(HALVES, { status: "sent" });
    type(box(), typed);
    h.quote = proposal(HALVES, accepted());
    rerender(editor());
    expect(screen.getByLabelText("Status")).toHaveValue("accepted");
    expect(box()).toHaveValue(typed);

    h.answer = async () => {
      throw new ConvexError(`Not saved. ${acceptedMeanwhile("proposal")}`);
    };
    press("Save changes");
    expect(
      await screen.findByText(/Someone else has just set this proposal/),
    ).toBeInTheDocument();
    expect(box()).toHaveValue(typed);

    h.answer = async () => {};
    press("Save changes");
    await waitFor(() =>
      expect(updates()).toMatchObject([{ was: "sent" }, { was: "accepted" }]),
    );
  },
);

test("an archived proposal shows what was billed and bills nothing more", () => {
  open(HALVES, { ...accepted({ a: { status: "paid" } }), archivedAt: DAY });
  expect(row(1).getByRole("link", { name: "TSWS-a" })).toBeInTheDocument();
  expect(card().queryByRole("button")).toBeNull();
  expect(screen.queryByText(/are locked/)).toBeNull();
});

test("terms typed while somebody else bills it go, and do not come back", () => {
  const { rerender } = open(HALVES, accepted());
  const late = () => screen.getByLabelText<HTMLTextAreaElement>("Late payment");
  const saved = late().value;
  type(late(), "Mine.");
  h.quote = proposal(HALVES, accepted({ a: { status: "draft" } }));
  rerender(editor());
  expect(screen.getByText(/had typed there was not saved/)).toBeInTheDocument();
  expect(screen.getByText(saved)).toBeInTheDocument();
  expect(hasUnsaved()).toBe(false);

  h.quote = proposal(HALVES, accepted());
  rerender(editor());
  expect(late()).toHaveValue(saved);
});

/** Holds one save, with Sign out pressed while it runs, and then ends it as the
 * page is drawn again with what is stored by now. */
const signOutMeanwhile = async (
  before: object,
  save: () => void,
  typing: () => void,
  after: object,
) => {
  let end = () => {};
  h.answer = () =>
    new Promise((resolve) => {
      end = () => resolve(undefined);
    });
  const page = (over: object) => {
    h.quote = proposal(HALVES, over);
    return (
      <>
        {editor()}
        <Questions />
      </>
    );
  };
  const { rerender } = render(page(before));
  save();
  typing();
  const leave = vi.fn();
  act(() => signOutSafely(leave));
  await act(async () => {
    end();
    rerender(page(after));
  });
  return leave;
};
const pick = (value: string) => type(screen.getByLabelText("Status"), value);

test.each<[string, object, () => void, () => void, object]>([
  [
    "a price that their own invoice locks",
    accepted(),
    () => press("Invoice this: Deposit"),
    () => type(screen.getByLabelText("Rate"), "2000"),
    accepted({ a: { status: "draft" } }),
  ],
  [
    "a status that their own invoice takes off the list",
    accepted(),
    () => press("Invoice this: Deposit"),
    () => pick("declined"),
    accepted({ a: { status: "draft" } }),
  ],
  [
    "a status on a proposal that is archived meanwhile",
    { status: "sent" },
    () => {
      type(screen.getByRole("textbox", { name: "Notes" }), "Call first");
      press("Save changes");
    },
    () => pick("declined"),
    { status: "sent", notes: "Call first", archivedAt: DAY },
  ],
])(
  "Sign out does not finish over %s",
  async (_, before, save, typing, after) => {
    const leave = await signOutMeanwhile(before, save, typing, after);
    expect(hasUnsaved()).toBe(false);
    expect(leave).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      "Some of your changes were not saved. Sign out anyway?",
    );
  },
);

test("Accepted is only for the proposal's total on the page", async () => {
  open(HALVES, { status: "sent" });
  type(screen.getByLabelText("Status"), "accepted");
  press("Update status");
  await waitFor(() =>
    expect(h.sent).toMatchObject([
      ["shopQuotes:setStatus", { status: "accepted", totalCents: 100_000 }],
    ]),
  );
});

test("a price typed at Sent is still sent as Sent after the right to change it was lost and came back", async () => {
  const { rerender } = open(HALVES, { status: "sent" });
  type(screen.getByLabelText(/^Rate/), "1500.00");
  const show = (over: object) => {
    h.quote = proposal(HALVES, over);
    rerender(editor());
  };
  show({ status: "sent", canEdit: false });
  show({ ...accepted(), canEdit: false });
  expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  show(accepted());
  press("Save changes");
  await waitFor(() => expect(updates()).toMatchObject([{ was: "sent" }]));
});
