import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { Questions } from "./ask";
import { configOf } from "./list-filters";
import { PackingSlipEditor, PackingSlipList } from "./packing-slips";
import { hasUnsaved, signOutSafely, startSession } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  slip: {} as object | undefined,
  update: vi.fn(async (_: object) => {}),
  pdf: vi.fn(async (_: object) => new ArrayBuffer(0)),
  bill: vi.fn(async (_: object) => "i1"),
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) =>
    getFunctionName(fn) === "history:list"
      ? undefined
      : // An archived one was archived by itself.
        getFunctionName(fn) === "archive:parent"
        ? null
        : h.slip,
  useMutation: (fn: FunctionReference<"mutation">) =>
    getFunctionName(fn) === "invoices:createFromPackingSlip"
      ? h.bill
      : h.update,
  useAction: () => h.pdf,
}));

beforeEach(() => {
  h.update.mockClear();
  h.pdf.mockClear();
  h.bill.mockClear();
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
});
afterEach(cleanup);

const SLIP = {
  _id: "s1",
  number: "TSWS-PS-010127",
  customerName: "Example Mill",
  shipToName: "Example Mill",
  shippedAt: Date.UTC(2027, 0, 1, 18),
  lineItems: [],
};
/** Saved before quantities had a limit. */
const OLD_LINE = {
  id: "a",
  partNumber: "",
  description: "Washer",
  qty: 2_000_000,
  unit: "ea",
};

function open(
  invoice: { _id: string; number: string } | null,
  { mayRead = false, mayMake = false, mayEdit = true, archived = false },
) {
  h.slip = {
    ...SLIP,
    invoice,
    ...(archived ? { archivedAt: SLIP.shippedAt } : {}),
  };
  return render(editor({ mayRead, mayMake, mayEdit }));
}

function editor({ mayRead = false, mayMake = false, mayEdit = true }) {
  return (
    <PackingSlipEditor
      token="t"
      id={"s1" as Id<"packingSlips">}
      onOpenRoot={() => {}}
      canEdit={mayEdit}
      back={{
        label: "Packing slips",
        to: { name: "slips" },
        onOpen: () => {},
      }}
      onOpenInvoice={mayRead ? () => {} : undefined}
      canMakeInvoice={mayMake}
    />
  );
}

const press = (name: RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
const qty = () => screen.getByLabelText(/^Qty/);

test("the invoice behind a slip is a link only for someone who may read it", () => {
  const invoice = { _id: "i1", number: "TSWS-010127" };
  open(invoice, { mayRead: true });
  expect(screen.getByRole("link", { name: "TSWS-010127" })).toBeTruthy();
  cleanup();

  open(invoice, {});
  expect(screen.getByText(/TSWS-010127/)).toBeTruthy();
  expect(screen.queryByRole("link", { name: "TSWS-010127" })).toBeNull();
});

test("making an invoice from a slip is offered only to someone who may make one", () => {
  open(null, { mayRead: true, mayMake: true });
  expect(screen.getByRole("button", { name: /Make invoice/ })).toBeTruthy();
  cleanup();

  // Reading invoices is not enough: the server would refuse to make one.
  open(null, { mayRead: true });
  expect(screen.queryByRole("button", { name: /Make invoice/ })).toBeNull();
});

test("someone who may only read a slip gets its text and no buttons to change it", () => {
  open(null, { mayEdit: false });
  expect(screen.queryByRole("button", { name: /^(Save|Archive)/ })).toBeNull();
  for (const box of screen.queryAllByRole("textbox"))
    expect(box).toHaveAttribute("readonly");
  // Nothing was lost, so there is nothing to say about it.
  expect(document.body).not.toHaveTextContent(/any more|not saved/);
  expect(document.querySelector(".adm-archived")).toBeNull();
});

test("an archived slip offers only Restore", () => {
  const { rerender } = open(null, {
    mayRead: true,
    mayMake: true,
    archived: true,
  });
  // Also with a line that a slip in use would be stopped by.
  h.slip = { ...h.slip, lineItems: [OLD_LINE] };
  rerender(editor({ mayRead: true, mayMake: true }));
  expect(screen.getByRole("button", { name: "Download PDF" })).toBeDisabled();
  expect(
    screen.queryByRole("button", { name: /^(Add line|Save|Make invoice)/ }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Restore" })).toBeEnabled();
});

test("two quick presses on Add line add two, and removing one keeps the focus in the form", () => {
  open(null, {});
  const lines = () => screen.getAllByRole("button", { name: /^Remove/ });
  const add = screen.getByRole("button", { name: /Add line/ });
  // Both before the screen is drawn again.
  act(() => {
    add.click();
    add.click();
  });
  expect(lines()).toHaveLength(3);
  // Blank lines are not saved, so the total leaves them out.
  expect(screen.getByText("0 lines")).toBeTruthy();

  fireEvent.click(lines()[2] as HTMLElement);
  expect(lines()).toHaveLength(2);
  expect(screen.getAllByRole("group", { name: /line/i }).at(-1)).toHaveFocus();
});

test("starting a slip with no customer says what is missing, on the box", () => {
  // Read both as the slips and as the customers to pick from.
  h.slip = [{ ...SLIP, name: "Example Mill", status: "active" }];
  const onOpen = vi.fn();
  render(
    <PackingSlipList
      token="t"
      readsCustomers
      filters={{}}
      onFilters={() => {}}
      config={configOf("slips")}
      onOpen={onOpen}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Create/ }));
  const customer = within(
    screen.getByRole("region", { name: "Start a new packing slip" }),
  ).getByLabelText(/^Customer/);
  expect(customer).toHaveFocus();
  expect(customer).toHaveAccessibleDescription("Pick a customer.");
  expect(onOpen).not.toHaveBeenCalled();

  fireEvent.change(customer, { target: { value: "s1" } });
  expect(hasUnsaved()).toBe(true);
});

test("typing on a slip somebody else archives waits out of sight until it is back", () => {
  const { rerender } = open(null, {});
  const again = (archivedAt?: number) => {
    h.slip = { ...SLIP, invoice: null, archivedAt };
    rerender(editor({}));
  };
  fireEvent.change(screen.getByLabelText(/^Customer PO/), {
    target: { value: "PO-2" },
  });
  again(SLIP.shippedAt);
  expect(document.body).not.toHaveTextContent("PO-2");
  expect(screen.queryByDisplayValue("PO-2")).toBeNull();
  expect(screen.getByText(/What you typed is not saved/)).toBeTruthy();
  again();
  expect(screen.getByLabelText(/^Customer PO/)).toHaveValue("PO-2");
});

test("adding a blank line to a slip, or undoing a change, leaves nothing unsaved", () => {
  open(null, {});
  const po = screen.getByLabelText(/^Customer PO/);
  fireEvent.change(po, { target: { value: "PO-2" } });
  expect(hasUnsaved()).toBe(true);
  fireEvent.change(po, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: /Add line/ }));
  expect(hasUnsaved()).toBe(false);
});

test("a saved slip left open shows a later change, and does not save over it", async () => {
  const { rerender } = open(null, {});
  const stored = (over: object) => {
    h.slip = { ...SLIP, invoice: null, ...over };
    rerender(editor({}));
  };
  const save = () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    });
  const po = () => screen.getByLabelText(/^Customer PO/);
  fireEvent.change(po(), { target: { value: "PO-2" } });
  await save();
  stored({ customerPo: "PO-2" });
  stored({ customerPo: "PO-3" });
  expect(po()).toHaveValue("PO-3");
  fireEvent.change(screen.getByLabelText(/^Tracking/), {
    target: { value: "T-1" },
  });
  await save();
  expect(h.update).toHaveBeenLastCalledWith(
    // Only what was typed, so nothing else can be put back.
    { token: "t", id: "s1", tracking: "T-1", were: { tracking: undefined } },
  );
});

test("a blank line on a slip keeps the focus through a save, beside a line somebody else adds", async () => {
  const { rerender } = open(null, {});
  fireEvent.click(screen.getByRole("button", { name: /Add line/ }));
  const parts = () => screen.getAllByLabelText(/^Part/);
  const save = () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    });
  fireEvent.change(parts()[0] as HTMLElement, { target: { value: "P-1" } });
  fireEvent.change(screen.getAllByLabelText(/^Qty/)[0] as HTMLElement, {
    target: { value: "4" },
  });
  const blank = parts()[1] as HTMLElement;
  blank.focus();
  await save();
  const sent = h.update.mock.lastCall?.[0] as { lineItems: object[] };
  expect(sent.lineItems).toMatchObject([{ partNumber: "P-1" }]);
  const theirs = {
    id: "x",
    partNumber: "P-9",
    description: "",
    qty: 1,
    unit: "ea",
  };
  h.slip = {
    ...SLIP,
    invoice: null,
    lineItems: [...sent.lineItems, theirs],
  };
  rerender(editor({}));
  expect(parts().map((box) => (box as HTMLInputElement).value)).toEqual([
    "P-1",
    "",
    "P-9",
  ]);
  expect(blank).toHaveFocus();
});

test("a stored slip line without words stays through a save, and can be removed", async () => {
  const line = (id: string, description: string) => ({
    id,
    partNumber: "",
    description,
    qty: 1,
    unit: "ea",
  });
  const lines = [line("a", "Post"), line("b", "")];
  h.slip = { ...SLIP, invoice: null, lineItems: lines };
  render(editor({}));
  expect(hasUnsaved()).toBe(false);
  const save = () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    });
  const words = screen.getAllByLabelText(/^Description/)[0] as HTMLElement;
  fireEvent.change(words, { target: { value: "Post, tall" } });
  await save();
  expect(h.update).toHaveBeenLastCalledWith(
    expect.objectContaining({
      lineItems: [line("a", "Post, tall"), line("b", "")],
      linesWere: lines,
    }),
  );
  const qty = screen.getAllByLabelText(/^Qty/)[1] as HTMLElement;
  for (const value of ["abc", "-1"]) {
    h.update.mockClear();
    fireEvent.change(qty, { target: { value } });
    await save();
    expect(h.update).not.toHaveBeenCalled();
    expect(qty).toBeInvalid();
  }
  fireEvent.click(
    screen.getAllByRole("button", { name: /^Remove/ })[1] as HTMLElement,
  );
  expect(hasUnsaved()).toBe(true);
  await save();
  expect(h.update).toHaveBeenLastCalledWith(
    expect.objectContaining({
      linesWere: lines,
      lineItems: [expect.objectContaining({ id: "a" })],
    }),
  );
});

test("a slip line with only a quantity is not dropped without a word", async () => {
  open(null, {});
  h.update.mockClear();
  fireEvent.change(screen.getByLabelText(/^Qty/), { target: { value: "7" } });
  expect(hasUnsaved()).toBe(true);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
  });
  expect(h.update).not.toHaveBeenCalled();
  const words = screen.getByLabelText(/^Description/);
  expect(words).toHaveFocus();
  expect(words).toHaveAccessibleDescription(/^Say what this line is for/);
});

test("a slip says what somebody else changed in the boxes being typed in", () => {
  const line = { id: "a", partNumber: "", description: "Post", unit: "ea" };
  const slip = (over: object, qty: number) => {
    h.slip = {
      ...SLIP,
      invoice: null,
      lineItems: [{ ...line, qty }],
      ...over,
    };
    return editor({});
  };
  const { rerender } = render(slip({}, 1));
  fireEvent.change(screen.getByLabelText(/^Customer PO/), {
    target: { value: "PO-2" },
  });
  fireEvent.change(screen.getByLabelText(/^Qty/), { target: { value: "2" } });
  rerender(slip({ customerPo: "PO-9" }, 5));
  expect(screen.getByText(/Customer PO # to “PO-9”/)).toBeVisible();
  expect(screen.getByRole("group", { name: "Line item 1" })).toHaveTextContent(
    "Someone else changed Qty to 5 while you were editing.",
  );
});

test("a slip says that somebody else changed its lines, but not for its own loading and saves", async () => {
  h.slip = undefined;
  const { rerender } = render(editor({}));
  const has = (...lineItems: object[]) => {
    h.slip = { ...SLIP, invoice: null, lineItems };
    rerender(editor({}));
  };
  const quiet = () => expect(screen.queryByText(/^Someone else/)).toBeNull();
  has({ id: "a", partNumber: "", description: "Post", qty: 1, unit: "ea" });
  quiet();
  fireEvent.click(screen.getByRole("button", { name: "Remove line 1" }));
  // What it stored is on the page by the time a save ends.
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    has();
  });
  quiet();
  fireEvent.change(screen.getByLabelText(/^Part/), { target: { value: "P" } });
  fireEvent.change(screen.getByLabelText(/^Qty/), { target: { value: "2" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    const sent = h.update.mock.lastCall?.[0] as { lineItems: object[] };
    has(...sent.lineItems);
  });
  quiet();
  has();
  expect(
    screen.getByText("Someone else added or removed lines.").parentElement,
  ).toHaveRole("status");
});

test("a slip sends a line as it was, once, though Download PDF is pressed too", async () => {
  const line = { id: "a", partNumber: "", description: "Post", qty: 1 };
  const was = [{ ...line, unit: "ea " }];
  h.slip = { ...SLIP, invoice: null, lineItems: was };
  render(editor({}));
  let through = () => {};
  h.update.mockClear();
  h.update.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        through = resolve;
      }),
  );
  fireEvent.change(screen.getByLabelText(/^Qty/), { target: { value: "2" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
  });
  const download = screen.getByRole("button", { name: "Download PDF" });
  expect(download).toHaveAttribute("aria-disabled", "true");
  await act(async () => {
    fireEvent.click(download);
  });
  expect(h.update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      lineItems: [{ ...line, qty: 2, unit: "ea" }],
      linesWere: was,
    }),
  );
  await act(async () => through());
});

describe("Sign out while a button saves the slip and then does more", () => {
  afterEach(startSession);
  /** Types something, presses the button and then Sign out. */
  const signOutAfter = async (button: RegExp) => {
    let saved = (_?: Error) => {};
    h.update.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          saved = (err) => (err ? reject(err) : resolve());
        }),
    );
    render(<Questions />);
    open(null, { mayRead: true, mayMake: true });
    fireEvent.change(screen.getByLabelText(/^Tracking/), {
      target: { value: "T-1" },
    });
    await press(button);
    const leave = vi.fn();
    act(() => signOutSafely(leave));
    return { leave, end: (err?: Error) => act(async () => saved(err)) };
  };
  const lost = new Error("Connection lost while action was in flight");
  const refused = new ConvexError("The slip has no lines.");
  const asks = (text: string) =>
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      `${text} Sign out anyway?`,
    );

  test.each([
    ["Make invoice", /Make invoice/, h.bill],
    ["Download PDF", /^Download PDF/, h.pdf],
  ])(
    "%s ends first, and is not started after a failed save",
    async (_, button, next) => {
      const { leave, end } = await signOutAfter(button);
      expect(next).not.toHaveBeenCalled();
      let done = () => {};
      next.mockImplementationOnce(
        () =>
          new Promise<never>((resolve) => {
            done = () => resolve("i2" as never);
          }),
      );
      await end();
      expect(next).toHaveBeenCalledTimes(1);
      expect(leave).not.toHaveBeenCalled();
      await act(async () => done());
      expect(leave).toHaveBeenCalledTimes(1);

      cleanup();
      next.mockClear();
      const failing = await signOutAfter(button);
      await failing.end(new Error("offline"));
      asks("Your changes were not saved.");
      expect(next).not.toHaveBeenCalled();
      expect(failing.leave).not.toHaveBeenCalled();
    },
  );

  test.each([
    ["an invoice", /Make invoice/, h.bill, refused],
    ["a PDF", /^Download PDF/, h.pdf, refused],
  ])(
    "%s that is refused is a next step that didn't finish",
    async (_, button, next, err) => {
      const { leave, end } = await signOutAfter(button);
      next.mockRejectedValueOnce(err);
      await end();
      asks("Your changes are saved, but the next step didn't finish.");
      expect(leave).not.toHaveBeenCalled();
    },
  );

  test("text typed during the save is not called saved when the invoice is refused", async () => {
    const { leave, end } = await signOutAfter(/Make invoice/);
    fireEvent.change(screen.getByLabelText(/^Tracking/), {
      target: { value: "T-1 and more" },
    });
    h.bill.mockRejectedValueOnce(refused);
    await end();
    asks("Some of your changes were not saved.");
    expect(leave).not.toHaveBeenCalled();
  });

  test("a PDF whose answer is lost makes no claim about what was saved", async () => {
    const { leave, end } = await signOutAfter(/^Download PDF/);
    fireEvent.change(screen.getByLabelText(/^Tracking/), {
      target: { value: "T-1 and more" },
    });
    h.pdf.mockRejectedValueOnce(lost);
    await end();
    asks("We can't tell if everything was saved.");
    expect(
      screen.getByRole("button", { name: "Stay signed in" }),
    ).toHaveFocus();
    expect(leave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign out anyway" }));
    expect(leave).toHaveBeenCalledTimes(1);
  });
});

describe("a saved slip line over the quantity limit", () => {
  const slip = (may: Parameters<typeof editor>[0], over: object = {}) => {
    h.slip = { ...SLIP, invoice: null, lineItems: [OLD_LINE], ...over };
    return editor(may);
  };
  /** Opened by someone who can't change it, who gets the PDF. */
  const readOnly = async (may: Parameters<typeof editor>[0] = {}) => {
    const { rerender } = render(slip({ ...may, mayEdit: false }));
    await press(/^Download PDF/);
    expect(h.pdf).toHaveBeenCalledExactlyOnceWith({ token: "t", id: "s1" });
    h.pdf.mockClear();
    return rerender;
  };

  // Whatever is pressed, by anyone.
  afterEach(() => expect(h.update).not.toHaveBeenCalled());

  test("stops the PDF and the save only for someone who can correct it", async () => {
    await readOnly();
    for (const button of [/^Download PDF/, /^Save/]) {
      cleanup();
      render(slip({ mayEdit: true }));
      // Something to save, so only the line can be what stops it.
      fireEvent.change(screen.getByLabelText(/^Tracking/), {
        target: { value: "T-1" },
      });
      await press(button);
      expect(h.pdf).not.toHaveBeenCalled();
      expect(qty()).toHaveFocus();
      expect(qty()).toHaveAccessibleDescription(/^Enter 0, or a number/);
    }
  });

  test("stops an invoice on the page only for someone who can correct it", async () => {
    render(slip({ mayRead: true, mayMake: true }));
    await press(/Make invoice/);
    expect(h.bill).not.toHaveBeenCalled();
    expect(qty()).toHaveFocus();
    expect(qty()).toHaveAccessibleDescription(/^Enter 0, or a number/);
    cleanup();

    // Nobody else has a box to put right, so the server's reason is shown.
    const reason = "Invoice not made. The quantity on line 1 can't be used.";
    h.bill.mockRejectedValueOnce(new ConvexError(reason));
    await readOnly({ mayRead: true, mayMake: true });
    await press(/Make invoice/);
    expect(h.bill).toHaveBeenCalledExactlyOnceWith({
      token: "t",
      packingSlipId: "s1",
    });
    expect(screen.getByRole("alert")).toHaveTextContent(reason);
  });
});

describe("losing the right to change an open slip", () => {
  const LINE = {
    id: "a",
    partNumber: "",
    description: "Post",
    qty: 4,
    unit: "ea",
  };
  const store = (over: object = {}) => {
    h.slip = { ...SLIP, invoice: null, lineItems: [LINE], ...over };
  };
  beforeEach(() => store());
  const slip = (mayEdit: boolean) =>
    editor({ mayRead: true, mayMake: true, mayEdit });
  const type = (label: RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const LOST = /^You can't change this packing slip any more\./;
  const BACK = "You can change this packing slip now.";

  test.each([
    ["quantity that could be saved", /^Qty/, "9", "4"],
    ["quantity that can't be used", /^Qty/, "9x", "4"],
    ["customer PO that could be saved", /^Customer PO/, "PO-2", "None"],
    ["description that was emptied", /^Description/, "", "Post"],
    ["ship date that was emptied", /^Ship date/, "", "Jan 1, 2027"],
    ["ship date out of range", /^Ship date/, "0002-01-01", "Jan 1, 2027"],
  ])(
    "hides a typed %s, which stops nothing and is not sent",
    async (_, label, typed, saved) => {
      const { rerender } = render(slip(true));
      const field = () =>
        screen.getAllByText(label)[0]?.parentElement as HTMLElement;
      screen.getByLabelText(label).focus();
      type(label, typed);

      rerender(slip(false));
      expect(screen.getByText(LOST)).toHaveTextContent(/not saved/);
      expect(screen.getByText(LOST)).toHaveFocus();
      expect(field()).toHaveTextContent(saved);
      await press(/^Download PDF/);
      expect(h.pdf).toHaveBeenCalledExactlyOnceWith({ token: "t", id: "s1" });
      const reason = "Invoice not made. The quantity on line 1 can't be used.";
      h.bill.mockRejectedValueOnce(new ConvexError(reason));
      await press(/Make invoice/);
      expect(h.bill).toHaveBeenCalledExactlyOnceWith({
        token: "t",
        packingSlipId: "s1",
      });
      expect(screen.getByRole("alert")).toHaveTextContent(reason);
      expect(h.update).not.toHaveBeenCalled();
      expect(hasUnsaved()).toBe(true);

      rerender(slip(true));
      expect(screen.getByText(BACK)).toBeVisible();
      expect(screen.getByLabelText(label)).toHaveValue(typed);
    },
  );

  test("the typing can be saved once the right is back", async () => {
    const { rerender } = render(slip(true));
    type(/^Qty/, "9");
    rerender(slip(false));
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
    rerender(slip(true));
    expect(screen.getByText(BACK)).toBeVisible();
    await press(/^Save/);
    expect(h.update).toHaveBeenCalledExactlyOnceWith({
      token: "t",
      id: "s1",
      lineItems: [{ ...LINE, qty: 9 }],
      linesWere: [LINE],
      were: {},
    });
  });

  test("a slip archived meanwhile says only that, and the news is old after", () => {
    const { rerender } = render(slip(false));
    rerender(slip(true));
    expect(screen.getByText(BACK)).toBeVisible();
    store({ archivedAt: SLIP.shippedAt });
    for (const mayEdit of [true, false, true]) {
      rerender(slip(mayEdit));
      expect(screen.queryByText(BACK)).toBeNull();
      expect(screen.queryByText(LOST)).toBeNull();
    }
    store();
    rerender(slip(true));
    expect(screen.queryByText(BACK)).toBeNull();
  });

  test("notes about the typing go with it, and come back with it", () => {
    const other = { ...LINE, id: "b", description: "Rail" };
    store({ lineItems: [LINE, other] });
    const { rerender } = render(slip(true));
    fireEvent.click(screen.getByRole("button", { name: "Remove line 2" }));
    type(/^Customer PO/, "PO-2");
    type(/^Qty/, "9");
    store({ customerPo: "PO-9", lineItems: [{ ...LINE, qty: 5 }, other] });
    const notes = [/Customer PO # to “PO-9”/, /changed Qty to 5/, /^Removed/];
    const shown = () => notes.map((note) => !!screen.queryByText(note));
    rerender(slip(true));
    expect(shown()).toEqual([true, true, true]);
    rerender(slip(false));
    expect(shown()).toEqual([false, false, false]);
    rerender(slip(true));
    expect(shown()).toEqual([true, true, true]);
  });

  test.each([[/^Save/], [/^Download PDF/]])(
    "why the save of %s was refused before is old news",
    async (button) => {
      const { rerender } = render(slip(true));
      type(/^Qty/, "9");
      h.update.mockRejectedValueOnce(new ConvexError("Not saved. Try again."));
      await press(button);
      const refusal = () => screen.queryByText("Not saved. Try again.");
      expect(refusal()).toBeVisible();
      rerender(slip(false));
      expect(refusal()).toBeNull();
    },
  );

  test("a save that is running is waited for, and is not sent again if refused", async () => {
    const { rerender } = render(slip(true));
    type(/^Qty/, "9");
    let refuse = (_: Error) => {};
    h.update.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    );
    await press(/^Save/);
    rerender(slip(false));
    await press(/^Download PDF/);
    await press(/Make invoice/);
    expect(h.pdf).not.toHaveBeenCalled();
    expect(h.bill).not.toHaveBeenCalled();

    const reason = "You can't change packing slips.";
    await act(async () => refuse(new ConvexError(reason)));
    expect(screen.getByRole("alert")).toHaveTextContent(reason);
    expect(screen.getByText(LOST)).toHaveTextContent(/not saved/);
    await press(/^Download PDF/);
    await press(/Make invoice/);
    expect(h.pdf).toHaveBeenCalledOnce();
    expect(h.bill).toHaveBeenCalledOnce();
    expect(h.update).toHaveBeenCalledOnce();
  });
});
