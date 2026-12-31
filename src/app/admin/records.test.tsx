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
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { acceptedMeanwhile } from "../../../convex/lib/documentStatus";
import { Questions } from "./ask";
import { CustomerDetail, CustomerList } from "./customers";
import { InvoiceEditor, InvoiceList } from "./invoices";
import { JobDetail } from "./jobs";
import { configOf } from "./list-filters";
import { QuoteEditor, QuoteList } from "./shop-quotes";
import {
  hasUnsaved,
  leaveSafely,
  signOutSafely,
  startSession,
} from "./unsaved-changes";

/** What each query answers, by function name; anything else stays loading. */
const h = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  /** What an archived record went with. */
  parent: null as object | null,
  /** Every change sent, by function name. */
  sent: [] as [string, Record<string, unknown>][],
  /** How the server takes a change. */
  answer: async () => {},
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0]) =>
    ({ "archive:parent": h.parent, ...h.data })[getFunctionName(fn)],
  useMutation:
    (fn: Parameters<typeof getFunctionName>[0]) =>
    (args: Record<string, unknown>) => {
      h.sent.push([getFunctionName(fn), args]);
      return h.answer();
    },
  useAction: () => async () => {},
}));

afterEach(() => {
  cleanup();
  startSession();
  vi.useRealTimers();
  h.answer = async () => {};
  h.sent = [];
});

const nothing = () => {};
const BACK = {
  label: "All jobs",
  to: { name: "jobs" },
  onOpen: () => {},
} as const;
const DAY = Date.UTC(2027, 0, 8, 18);
const DOC = {
  _id: "d1",
  _creationTime: DAY,
  number: "TSWS-010827",
  canEdit: true,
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
  render(
    <QuoteList
      kind="quote"
      token="t"
      filters={{}}
      onFilters={nothing}
      config={configOf("quotes")}
      onOpen={nothing}
    />,
  );
  const line = (number: string) =>
    screen.getByRole("link", { name: new RegExp(number) }).textContent;
  expect(line("TSWS-Q-1")).toMatch(/Valid until Jan 8, 2027.*Gate/);
  expect(line("TSWS-Q-2")).not.toMatch(/null|No job/);
});

test("a quote with no last day says so, and one marked expired is under Expired", () => {
  const undated = { ...DOC, validUntil: undefined };
  h.data = {
    "shopQuotes:list": [
      { ...undated, _id: "q1", number: "TSWS-Q-1", status: "sent" },
      { ...undated, _id: "q2", number: "TSWS-Q-2", status: "expired" },
    ],
  };
  const list = (status: string) => (
    <QuoteList
      kind="quote"
      token="t"
      filters={{ status: [status] }}
      onFilters={nothing}
      config={configOf("quotes")}
      onOpen={nothing}
    />
  );
  const { rerender } = render(list("sent"));
  expect(screen.getByRole("link", { name: /TSWS-Q-1/ })).toHaveTextContent(
    "No end date",
  );
  expect(screen.queryByRole("link", { name: /TSWS-Q-2/ })).toBeNull();
  rerender(list("expired"));
  expect(screen.getByRole("link", { name: /TSWS-Q-2/ })).toHaveTextContent(
    "expired",
  );
  expect(screen.queryByRole("link", { name: /TSWS-Q-1/ })).toBeNull();
});

const quote = (over: object) => {
  h.data = { "shopQuotes:get": { ...DOC, ...over } };
  return (
    <QuoteEditor
      kind="quote"
      token="t"
      id={"d1" as Id<"shopQuotes">}
      onOpenRoot={nothing}
      back={() => BACK}
      onOpenInvoice={nothing}
      onOpenRequest={nothing}
    />
  );
};

test("a quote's last day can be cleared", async () => {
  render(quote({}));
  const box = screen.getByLabelText("Valid until");
  fireEvent.change(box, { target: { value: "" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  });
  expect(h.sent).toEqual([
    [
      "shopQuotes:update",
      {
        token: "t",
        id: "d1",
        validUntil: null,
        were: { validUntil: DAY },
        was: "draft",
      },
    ],
  ]);
});

describe("a quote that somebody else accepts while it is open", () => {
  const priced = (status: string) =>
    quote({ status, lineItems: [{ ...LINE, id: "a" }] });
  const save = () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    });
  const known = () => h.sent.map(([, { was }]) => was);

  test("a price typed before is refused once, and stays typed", async () => {
    const { rerender } = render(priced("sent"));
    type(screen.getByLabelText("Rate"), "2000");
    rerender(priced("accepted"));
    h.answer = async () => {
      throw new ConvexError(`Not saved. ${acceptedMeanwhile("quote")}`);
    };
    await save();
    expect(
      screen.getByText(/Someone else has just set this quote to Accepted/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Rate")).toHaveValue("2000");
    expect(screen.getByLabelText("Status")).toHaveValue("accepted");
    h.answer = async () => {};
    await save();
    expect(known()).toEqual(["sent", "accepted"]);
  });

  test("any other failure does not count as told", async () => {
    const { rerender } = render(priced("sent"));
    type(screen.getByLabelText("Rate"), "2000");
    rerender(priced("accepted"));
    h.answer = async () => {
      throw new Error("offline");
    };
    await save();
    await save();
    expect(known()).toEqual(["sent", "sent"]);
  });

  test("only a price typed before it shows Accepted counts", async () => {
    const { rerender } = render(priced("sent"));
    type(screen.getByRole("textbox", { name: "Notes" }), "Call first");
    rerender(priced("accepted"));
    type(screen.getByLabelText("Rate"), "2000");
    await save();
    rerender(priced("sent"));
    type(screen.getByLabelText("Rate"), "3000");
    rerender(priced("accepted"));
    await save();
    rerender(priced("sent"));
    type(screen.getByLabelText("Rate"), "4000");
    rerender(priced("expired"));
    await save();
    expect(known()).toEqual(["accepted", "sent", "expired"]);
  });

  test("a price refused behind the question why is refused again on the page", async () => {
    const { rerender } = render(priced("sent"));
    render(<Questions />);
    type(screen.getByLabelText("Rate"), "2000");
    await pickStatus("draft");
    h.answer = async () => {
      throw new ConvexError(`Not saved. ${acceptedMeanwhile("quote")}`);
    };
    await sendReason("Set to Draft", "Picked the wrong one");
    rerender(priced("accepted"));
    await save();
    expect(known()).toEqual(["sent", "sent"]);
  });

  test("a status refused after they left says to check it", async () => {
    let refuse = (_: Error) => {};
    const page = (
      <>
        {priced("sent")}
        <Questions />
      </>
    );
    const { rerender } = render(page);
    await pickStatus("draft");
    h.answer = () =>
      new Promise((_, reject) => {
        refuse = reject;
      });
    await sendReason("Set to Draft", "Picked the wrong one");
    rerender(
      <>
        {null}
        <Questions />
      </>,
    );
    await act(async () => refuse(new ConvexError("Not updated.")));
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      "The new status of the quote TSWS-010827 may not have been saved. Open it again to check.",
    );
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
  });

  test("a price refused in a question why opened on Accepted goes through on the second press", async () => {
    const { rerender } = render(priced("sent"));
    render(<Questions />);
    type(screen.getByLabelText("Rate"), "2000");
    rerender(priced("accepted"));
    await pickStatus("draft");
    h.answer = async () => {
      throw new ConvexError(`Not saved. ${acceptedMeanwhile("quote")}`);
    };
    await sendReason("Set to Draft", "Picked the wrong one");
    expect(
      within(screen.getByRole("dialog")).getByText(
        /^Not updated\. Someone else/,
      ),
    ).toBeInTheDocument();
    h.answer = async () => {};
    await sendReason("Set to Draft", "Picked the wrong one");
    expect(known().slice(0, 2)).toEqual(["sent", "accepted"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test.each([
    ["refused once", "sent"],
    ["typed under Accepted", "accepted"],
  ])(
    "a price %s is refused again when it is accepted a second time",
    async (_, first) => {
      const { rerender } = render(priced(first));
      type(screen.getByLabelText("Rate"), "2000");
      rerender(priced("accepted"));
      h.answer = async () => {
        throw new ConvexError(`Not saved. ${acceptedMeanwhile("quote")}`);
      };
      if (first === "sent") await save();
      rerender(priced("sent"));
      rerender(priced("accepted"));
      await save();
      expect(known().at(-1)).toBe("sent");
    },
  );

  test("a price refused on the way to Accepted is still told once it shows Accepted", async () => {
    const { rerender } = render(priced("sent"));
    type(screen.getByLabelText("Rate"), "2000");
    h.answer = async () => {
      throw new ConvexError(`Not saved. ${acceptedMeanwhile("quote")}`);
    };
    await pickStatus("accepted");
    rerender(priced("accepted"));
    expect(
      screen.getByText(/^Not updated\. Someone else has just set this quote/),
    ).toBeInTheDocument();
    expect(known()).toEqual(["sent"]);
  });

  test("this person's own Accepted is not somebody else's", async () => {
    // With a new date on an expired one, the status goes first.
    const typed = () => {
      cleanup();
      h.sent = [];
      h.answer = async () => {};
      const { rerender } = render(priced("expired"));
      render(<Questions />);
      type(screen.getByLabelText("Valid until"), "2027-02-08");
      type(screen.getByLabelText("Rate"), "2000");
      return () => rerender(priced("accepted"));
    };
    const acceptOwn = typed();
    await pickStatus("accepted");
    h.answer = async () => acceptOwn();
    await sendReason("Set to Accepted", "They said yes after all");
    await save();
    expect(known()).toEqual(["expired", "accepted"]);

    const acceptTheirs = typed();
    acceptTheirs();
    await save();
    expect(known()).toEqual(["expired"]);
  });
});

test("the Status box offers Expired only on a sent quote with no last day", () => {
  const offered = (over: object) => {
    cleanup();
    render(quote(over));
    const status = within(screen.getByLabelText("Status"));
    return status.queryByRole("option", { name: "Expired" }) !== null;
  };
  const undated = { validUntil: undefined };
  expect(offered({ ...undated, status: "sent" })).toBe(true);
  expect(offered({ ...undated, status: "expired" })).toBe(true);
  expect(screen.getByLabelText("Status")).toHaveValue("expired");
  expect(offered({ ...undated, status: "draft" })).toBe(false);
  expect(offered({ ...undated, status: "accepted" })).toBe(false);
  // Long past its last day, so it reads as expired already.
  const past = { issuedAt: 0, validUntil: DAY - 400 * 24 * 60 * 60 * 1000 };
  expect(offered({ ...past, status: "sent" })).toBe(false);
});

test("Expired that was only picked goes, and says so, once the quote has a last day", () => {
  const sent = { status: "sent", validUntil: undefined };
  const { rerender } = render(quote(sent));
  const status = screen.getByLabelText("Status");
  fireEvent.change(status, { target: { value: "expired" } });
  expect(hasUnsaved()).toBe(true);
  vi.useFakeTimers();
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
  rerender(quote({ ...sent, validUntil: DAY }));
  expect(status).toHaveValue("sent");
  expect(hasUnsaved()).toBe(false);
  expect(
    screen
      .getByText(
        "Expired was not saved. Only a sent quote with no Valid until date can be set to Expired.",
      )
      .closest("[role=status]"),
  ).not.toBeNull();
  // Somebody else saved that day, so the page stays where this person is.
  vi.runAllTimers();
  expect(scrolled).not.toHaveBeenCalled();
  scrolled.mockRestore();
});

test("a half-typed last day is unsaved, and Save says how to finish or clear it", () => {
  render(quote({ status: "sent", validUntil: undefined }));
  const box = screen.getByLabelText("Valid until");
  Object.defineProperty(box, "validity", { value: { badInput: true } });
  fireEvent.keyUp(box);
  expect(hasUnsaved()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(
    screen.getByText(
      "Enter a full date, like 03/14/2027, or clear it for no end date.",
    ),
  ).toBeInTheDocument();
  expect(h.sent).toEqual([]);
});

test("only a date that makes an expired quote Sent again says so, once and in view", async () => {
  const undated = { status: "expired", validUntil: undefined };
  const { rerender } = render(quote(undated));
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
  fireEvent.change(screen.getByLabelText("Valid until"), {
    target: { value: "2099-01-08" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  });
  rerender(quote({ status: "sent", validUntil: Date.UTC(2099, 0, 8, 18) }));
  // Fails on two of them as well.
  const said = screen.getByText("Saved. This quote is Sent again.");
  expect(said.closest("[role=status]")).not.toBeNull();
  await waitFor(() =>
    expect(scrolled.mock.contexts.at(-1)).toContainElement(said),
  );
  // The other announcement of a save keeps quiet.
  expect(screen.queryByText("All changes are saved")).toBeNull();
  scrolled.mockRestore();

  // With a date that has passed, the quote still reads as Expired.
  cleanup();
  const past = { issuedAt: 0, validUntil: undefined };
  const late = render(quote({ ...past, status: "expired" }));
  fireEvent.change(screen.getByLabelText("Valid until"), {
    target: { value: "2020-01-08" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  });
  late.rerender(
    quote({ ...past, status: "sent", validUntil: Date.UTC(2020, 0, 8, 18) }),
  );
  expect(screen.queryByText(/Sent again/)).toBeNull();
  expect(screen.getByText("All changes are saved")).toBeInTheDocument();
});

test("only a sent quote with a last day says how to mark it Expired by hand", () => {
  const hinted = (over: object) => {
    cleanup();
    render(quote(over));
    return screen.queryByText(/^To mark it Expired by hand/) !== null;
  };
  expect(hinted({ status: "sent" })).toBe(true);
  expect(hinted({ status: "sent", validUntil: undefined })).toBe(false);
  expect(hinted({ status: "accepted" })).toBe(false);
});

test("an archived quote with no last day says so", () => {
  render(quote({ validUntil: undefined, archivedAt: DAY }));
  // Under the title, and in the details.
  expect(screen.getAllByText("No end date")).toHaveLength(2);
});

test("an invoice's line in the list says which job it is for, or that it has none", () => {
  h.data = {
    "invoices:list": [
      { ...DOC, _id: "i1", number: "TSWS-1", jobTitle: "Gate" },
      { ...DOC, _id: "i2", number: "TSWS-2", jobTitle: null },
    ],
    "customers:list": [],
  };
  render(
    <InvoiceList
      token="t"
      canCreate
      filters={{}}
      onFilters={nothing}
      config={configOf("invoices")}
      onOpen={nothing}
    />,
  );
  const line = (number: string) =>
    screen.getByRole("link", { name: new RegExp(number) }).textContent;
  expect(line("TSWS-1")).toMatch(/· Gate/);
  expect(line("TSWS-2")).toMatch(/· No job/);
});

test("an invoice's line in the list says what it came to, also once it is paid", () => {
  h.data = {
    "invoices:list": [
      {
        ...DOC,
        status: "paid",
        standing: "paid",
        totals: { ...DOC.totals, totalCents: 86420 },
      },
    ],
    "customers:list": [],
  };
  render(
    <InvoiceList
      token="t"
      canCreate
      filters={{}}
      onFilters={nothing}
      config={configOf("invoices")}
      onOpen={nothing}
    />,
  );
  expect(screen.getByRole("link", { name: /TSWS-010827/ })).toHaveTextContent(
    "$864.20",
  );
});

test("an invoice with a payment on it can't be archived, and says why", () => {
  const open = (over: object) => {
    cleanup();
    h.data = { "invoices:get": { ...DOC, status: "sent", ...over } };
    render(
      <InvoiceEditor
        onOpenRoot={nothing}
        onOpenProposal={nothing}
        token="t"
        id={"d1" as Id<"invoices">}
        canMakeSlip
        back={BACK}
        onOpenQuote={nothing}
        onOpenSlip={nothing}
      />,
    );
    return {
      button: screen.queryByRole("button", { name: /^(Archive|Restore)/ }),
      hint: screen.queryByText(/It has a payment on it/),
    };
  };
  const owed = open({ paymentsCents: 0 });
  expect(owed.button).not.toBeNull();
  expect(owed.hint).toBeNull();
  const paid = open({ paymentsCents: 100 });
  expect(paid.button).toBeNull();
  expect(paid.hint).not.toBeNull();
  // One archived before this rule can still come back.
  expect(open({ paymentsCents: 100, archivedAt: 1 }).button).not.toBeNull();
});

test("an invoice mentions the job's point of contact only when it has a job", () => {
  const open = (job: object | null) => {
    h.data = { "invoices:get": { ...DOC, job } };
    render(
      <InvoiceEditor
        onOpenRoot={nothing}
        token="t"
        id={"d1" as Id<"invoices">}
        canMakeSlip
        back={BACK}
        onOpenQuote={nothing}
        onOpenProposal={nothing}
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
      kind="quote"
      onOpenRoot={nothing}
      token="t"
      id={"d1" as Id<"shopQuotes">}
      back={() => BACK}
      onOpenInvoice={nothing}
      onOpenRequest={nothing}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Notes" })).toBeInTheDocument();
  expect(screen.getByText("(817) 555-0142")).toBeInTheDocument();
});

describe("the money on a job", () => {
  const quote = (status: string, totalCents: number) => ({
    _id: `q${totalCents}`,
    number: `TSWS-Q-${totalCents}`,
    status,
    issuedAt: 0,
    validUntil: 0,
    amounts: { totalCents, balanceCents: totalCents },
  });
  const invoice = (
    status: string,
    totalCents: number,
    balanceCents: number,
  ) => ({
    _id: `i${totalCents}`,
    number: `TSWS-I-${totalCents}`,
    status,
    issuedAt: 0,
    amounts: { totalCents, balanceCents },
  });
  const open = (
    quotes: unknown[] | null,
    invoices: unknown[] | null,
    proposals: unknown[] | null = quotes && [],
    can: object = {},
  ) => {
    h.data = {
      "jobs:get": {
        job: { _id: "j1", number: "TSWS-J-1", title: "Gate", status: "lead" },
        can,
        contact: null,
        crew: [],
        pastCrew: [],
        contactHistory: [],
        packingSlips: [],
        quotes,
        proposals,
        invoices,
      },
    };
    render(
      <JobDetail
        token="t"
        id={"j1" as Id<"jobs">}
        canArchive
        back={BACK}
        onArchive={nothing}
        onOpenRoot={nothing}
        onOpenInvoice={nothing}
        onOpenSlip={nothing}
        onOpenRequest={nothing}
        onOpenQuote={nothing}
        onOpenProposal={nothing}
        onOpenCustomer={nothing}
      />,
    );
    return screen.queryByRole("region", { name: "Money" });
  };

  test("counts what was accepted, sent and paid, and says a draft is left out", () => {
    const money = open(
      [quote("accepted", 800_00), quote("sent", 9_000_00)],
      [
        invoice("paid", 300_00, 0),
        invoice("sent", 200_00, 150_00),
        invoice("draft", 90_00, 90_00),
      ],
    );
    for (const text of [
      "Quoted$800.00",
      "Billed$500.00",
      "Paid$350.00",
      "Left to bill$300.00",
      "1 draft invoice for $90.00 not counted until sent.",
    ]) {
      expect(money).toHaveTextContent(text);
    }
  });

  test("with nothing billed, says what to bill from", () => {
    const says = () => screen.getByText("Nothing billed on this job yet");
    for (const [quotes, proposals, words] of [
      [[quote("sent", 1)], [quote("sent", 1)], /press Make invoice/],
      [[], [quote("sent", 1)], /press Invoice this on a milestone/],
      [[quote("declined", 1)], [quote("declined", 1)], /or start a blank one/],
    ] as const) {
      open([...quotes], [], [...proposals], { bill: true });
      expect(says().parentElement).toHaveTextContent(words);
      cleanup();
    }
  });

  test("counts an accepted proposal as agreed, and one still out as not", () => {
    const money = open(
      [quote("accepted", 800_00)],
      [],
      [quote("accepted", 7_000_00), quote("sent", 50_000_00)],
    );
    expect(money).toHaveTextContent("Quoted$7,800.00");
    expect(money).toHaveTextContent("Left to bill$7,800.00");
  });

  test("is there once there is any, for someone who may see money", () => {
    expect(open([quote("accepted", 800_00)], [])).not.toBeNull();
    cleanup();
    expect(open(null, null)).toBeNull();
    cleanup();
    expect(open([], [])).toBeNull();
  });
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
      onArchive={() => {}}
      onOpenRoot={() => {}}
      token="t"
      id={"j1" as Id<"jobs">}
      canArchive
      back={BACK}
      onOpenInvoice={nothing}
      onOpenSlip={nothing}
      onOpenRequest={nothing}
      onOpenQuote={nothing}
      onOpenProposal={nothing}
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

test.each([
  ["555-0100 ext 12", "tel:5550100"],
  // Ten digits in all, so it must not be laid out as one long number either.
  ["555-0100 ext. 123", "tel:5550100"],
  ["(817) 555-0142 x12", "tel:8175550142"],
  ["+1 817-555-0142, Extension: 12", "tel:8175550142"],
  ["817.555.0142 #12", "tel:8175550142"],
  ["(817) 555-0100, 12", "tel:8175550100"],
  ["817-555-0100;12", "tel:8175550100"],
  ["817-555-0100 ext 123456789", "tel:8175550100"],
  // A mark inside the number is not an extension.
  ["817x555x0142", "tel:8175550142", "(817) 555-0142"],
  ["817,555,0142", "tel:8175550142", "(817) 555-0142"],
  ["1,817,555,0142", "tel:8175550142", "(817) 555-0142"],
  ["+44 20 7946, 0958", "tel:+442079460958"],
  ["+1 (817) 555-0142", "tel:8175550142", "(817) 555-0142"],
  ["+52 55 1234 5678", "tel:+525512345678"],
  ["+44 20 7946 0958", "tel:+442079460958"],
  ["+44 20 7946 0958 ext 12", "tel:+442079460958"],
  // Ten digits, but not a US number.
  ["+45 55 50 01 00", "tel:+4555500100"],
  // Nine digits, so ten characters with the plus.
  ["+376 312 345", "tel:+376312345"],
  ["+376 312 345 ext 4", "tel:+376312345"],
  ["+44 (0)20 7946 0958", "tel:+442079460958"],
])(
  "a job's contact with the phone %s is called on %s",
  (phone, href, shown = phone) => {
    h.data = {
      "jobs:get": {
        job: { _id: "j1", number: "TSWS-J-1", title: "Gate", status: "lead" },
        can: { edit: true },
        contact: { name: "Jo Reyes", phone },
        crew: [],
        pastCrew: [],
        contactHistory: [],
        packingSlips: [],
      },
    };
    render(
      <JobDetail
        onArchive={() => {}}
        onOpenRoot={() => {}}
        token="t"
        id={"j1" as Id<"jobs">}
        canArchive
        back={BACK}
        onOpenInvoice={nothing}
        onOpenSlip={nothing}
        onOpenRequest={nothing}
        onOpenQuote={nothing}
        onOpenProposal={nothing}
        onOpenCustomer={nothing}
      />,
    );
    expect(screen.getByRole("link", { name: shown })).toHaveAttribute(
      "href",
      href,
    );
  },
);

test("editing a contact shows the phone as printed, and Cancel asks once it is changed", () => {
  h.data = {
    "customers:get": {
      customer: { _id: "c1", kind: "company", name: "Example Mill" },
      contacts: [
        { _id: "p1", name: "Jo Reyes", phone: "8175550142", active: true },
      ],
      history: [],
    },
  };
  render(
    <>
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
      />
      <Questions />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  const phone = form.getByLabelText(/^Phone/);
  expect(phone).toHaveValue("(817) 555-0142");
  fireEvent.change(phone, { target: { value: "(817) 555-0143" } });
  fireEvent.click(form.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(phone).toHaveValue("(817) 555-0143");
});

test("starting on another contact asks before the typing in the first is lost", () => {
  const contact = { phone: "8175550142", active: true };
  h.data = {
    "customers:get": {
      customer: { _id: "c1", kind: "company", name: "Example Mill" },
      contacts: [
        { ...contact, _id: "p1", name: "Jo Reyes" },
        { ...contact, _id: "p2", name: "Eli Park" },
      ],
      history: [],
    },
  };
  render(
    <>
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
      />
      <Questions />
    </>,
  );
  const press = (name: RegExp) =>
    fireEvent.click(screen.getByRole("button", { name }));
  press(/^Edit.*Jo Reyes/);
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  const name = form.getByLabelText(/^(Contact|Full) name|^Name/);
  fireEvent.change(name, { target: { value: "Jo Reyes-Lane" } });
  press(/^Edit.*Eli Park/);
  press(/^Keep editing/);
  expect(name).toHaveValue("Jo Reyes-Lane");
});

test("a link to a job that is not there says so and leads back to the jobs", () => {
  h.data = { "jobs:get": null };
  const onBack = vi.fn();
  render(
    <JobDetail
      onArchive={() => {}}
      onOpenRoot={() => {}}
      token="t"
      id={"cut" as Id<"jobs">}
      canArchive
      back={{ ...BACK, onOpen: onBack }}
      onOpenInvoice={nothing}
      onOpenSlip={nothing}
      onOpenRequest={nothing}
      onOpenQuote={nothing}
      onOpenProposal={nothing}
      onOpenCustomer={nothing}
    />,
  );
  expect(
    screen.getByRole("heading", { level: 1, name: "This job can't be shown" }),
  ).toBeInTheDocument();
  expect(screen.getByText("This job can't be shown")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "All jobs" }));
  expect(onBack).toHaveBeenCalledOnce();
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
        owed: null,
      },
    ],
  };
  render(
    <CustomerList
      token="t"
      canAdd={false}
      filters={{}}
      onFilters={nothing}
      config={configOf("customers")}
      onOpen={nothing}
    />,
  );
  expect(screen.getByText(/\(817\) 555-0142/)).toBeInTheDocument();
});

test("going back to the old status while a save fails leaves nothing unsaved", async () => {
  h.data = { "invoices:get": { ...DOC } };
  let refuse = (_: Error) => {};
  h.answer = () =>
    new Promise((_, reject) => {
      refuse = reject;
    });
  render(
    <InvoiceEditor
      onOpenRoot={nothing}
      token="t"
      id={"d1" as Id<"invoices">}
      canMakeSlip
      back={BACK}
      onOpenQuote={nothing}
      onOpenProposal={nothing}
      onOpenSlip={nothing}
    />,
  );
  const status = screen.getByLabelText("Status");
  fireEvent.change(status, { target: { value: "sent" } });
  fireEvent.click(screen.getByRole("button", { name: "Update status" }));
  fireEvent.change(status, { target: { value: "draft" } });
  expect(hasUnsaved()).toBe(true);
  await act(async () => refuse(new Error("offline")));
  expect(status).toHaveValue("draft");
  expect(hasUnsaved()).toBe(false);
});

const invoice = (over: object) => {
  h.data = { "invoices:get": { ...DOC, ...over } };
  return (
    <InvoiceEditor
      onOpenRoot={nothing}
      token="t"
      id={"d1" as Id<"invoices">}
      canMakeSlip
      back={BACK}
      onOpenQuote={nothing}
      onOpenProposal={nothing}
      onOpenSlip={nothing}
    />
  );
};
const owed = { ...DOC.totals, totalCents: 86420, balanceCents: 86420 };

test("an invoice somebody else voids says so where the focus was, and owes nothing", () => {
  const { rerender } = render(invoice({ status: "sent", totals: owed }));
  const status = screen.getByLabelText("Status");
  status.focus();
  // A browser drops the focus of a box that turns into text.
  status.blur();
  rerender(invoice({ status: "void", standing: "void", totals: owed }));
  expect(screen.getByText(/^This invoice is void/)).toHaveFocus();
  const due = screen.getAllByText("Balance due").at(-1)?.parentElement;
  expect(due).toHaveTextContent("$0.00");
  expect(due).not.toHaveTextContent("864.20");
});

test("an invoice somebody else opens again says so where the focus goes", () => {
  const { rerender } = render(invoice({ status: "void", standing: "void" }));
  rerender(invoice({ status: "draft" }));
  expect(screen.getByText("This invoice is no longer void.")).toHaveFocus();
});

test("an invoice for a milestone names it, keeps its own tax, and its price can't be changed", () => {
  const line = {
    id: "l1",
    qty: 1,
    unit: "lot",
    description: "Deposit, proposal TSWS-P-1",
    rateCents: 10_000,
    taxable: true,
  };
  render(
    invoice({
      quote: { _id: "p1", number: "TSWS-P-1" },
      milestone: { id: "a", taxCents: 826 },
      milestoneName: "Deposit",
      taxRateBasisPoints: 825,
      lineItems: [line],
    }),
  );
  expect(screen.getByText(/Milestone: Deposit, from proposal/)).toBeVisible();
  expect(screen.getByRole("link", { name: "TSWS-P-1" })).toHaveAttribute(
    "href",
    expect.stringContaining("screen=proposal"),
  );
  // A cent more than 8.25% of $100.00: its share of the proposal's tax.
  expect(screen.getByText("Tax rate 8.25%").parentElement).toHaveTextContent(
    "$8.26",
  );
  expect(screen.queryByRole("textbox", { name: "Rate" })).toBeNull();
  expect(screen.getByText(/Bill extra work on a new invoice/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /packing slip/ })).toBeNull();
  expect(screen.getByLabelText("Due date")).toBeEnabled();
});

test("an archived invoice shows its saved status, not one only picked", () => {
  const { rerender } = render(invoice({}));
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: "sent" },
  });
  rerender(invoice({ archivedAt: DAY }));
  expect(screen.queryByText("Sent")).toBeNull();
  expect(screen.getAllByText("Draft").length).toBeGreaterThan(0);
});

test("an archived invoice offers nothing that would change it", () => {
  const names = ["Add line", "Update status", /^Save/, "Make packing slip"];
  const offered = () =>
    names.map((name) => screen.queryAllByRole("button", { name }).length > 0);
  const { rerender } = render(invoice({}));
  expect(offered()).toEqual([true, true, true, true]);
  rerender(invoice({ archivedAt: DAY }));
  expect(offered()).toEqual([false, false, false, false]);
});

test("restoring an invoice does not say again that it is no longer void", () => {
  const { rerender } = render(invoice({ status: "void", standing: "void" }));
  rerender(invoice({}));
  rerender(invoice({ archivedAt: DAY }));
  rerender(invoice({}));
  expect(screen.getByText("This invoice is restored.")).toBeInTheDocument();
  expect(screen.queryByText("This invoice is no longer void.")).toBeNull();
});

test("a status picked on an invoice somebody else archives is not left unsaved", () => {
  const { rerender } = render(invoice({}));
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: "sent" },
  });
  expect(hasUnsaved()).toBe(true);
  rerender(invoice({ archivedAt: DAY }));
  expect(hasUnsaved()).toBe(false);
});

test("saving the form with a status only picked says which of them is saved", async () => {
  render(invoice({}));
  fireEvent.change(screen.getByLabelText(/^Customer PO/), {
    target: { value: "PO-1" },
  });
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: "sent" },
  });
  expect(screen.queryByText(/^Everything else is saved/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText(/^Everything else is saved/)).toHaveRole(
    "status",
  );
});

test("a customer somebody else archives says so, and its button does not turn round under the focus", () => {
  const page = (status: string) => {
    h.data = {
      "customers:get": {
        customer: { _id: "c1", kind: "company", name: "Example Mill", status },
        contacts: [],
        history: [],
        jobs: [],
        quotes: [],
        proposals: [],
        invoices: [],
        packingSlips: [],
        billedCents: 0,
      },
    };
    return (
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
      />
    );
  };
  const { rerender } = render(page("active"));
  expect(screen.getByText("Nothing billed to this customer yet")).toBeVisible();
  expect(screen.getByText("Billed so far")).toBeVisible();
  screen.getByRole("button", { name: "Archive" }).focus();
  rerender(page("archived"));
  expect(screen.getByText(/^This customer is archived/)).toHaveFocus();
  // What went with it is not listed, so it can't say there never was any.
  expect(screen.queryByText(/this customer yet$/)).toBeNull();
  expect(screen.queryByText("Billed so far")).toBeNull();
  screen.getByRole("button", { name: "Restore" }).focus();
  rerender(page("active"));
  expect(screen.getByText("This customer is restored.")).toHaveFocus();
});

test.each([
  ["archives", { archivedAt: DAY }, /^This invoice is archived/],
  ["voids", { status: "void", standing: "void" }, /^This invoice is void/],
])(
  "typing on an invoice somebody else %s waits out of sight until it is open again",
  (_, closed, notice) => {
    const stored = { customerPo: "PO-1" };
    const { rerender } = render(invoice(stored));
    const po = () => screen.getByLabelText(/^Customer PO/);
    fireEvent.change(po(), { target: { value: "PO-2" } });

    rerender(invoice({ ...stored, ...closed }));
    expect(document.body).not.toHaveTextContent("PO-2");
    expect(document.body).toHaveTextContent("PO-1");
    expect(screen.getByText(notice)).toHaveTextContent(/What you typed/);

    rerender(invoice(stored));
    expect(po()).toHaveValue("PO-2");
    expect(hasUnsaved()).toBe(true);
  },
);

test("typing a value back as it was on an invoice leaves nothing unsaved", () => {
  render(invoice({ customerPo: "PO-1" }));
  const po = screen.getByLabelText(/^Customer PO/);
  fireEvent.change(po, { target: { value: "PO-2" } });
  expect(hasUnsaved()).toBe(true);
  fireEvent.change(po, { target: { value: "PO-1" } });
  expect(hasUnsaved()).toBe(false);
});

test("a price that can't be used on an invoice is still unsaved", () => {
  render(
    invoice({
      lineItems: [{ qty: 1, description: "Weld", rateCents: 0 }],
    }),
  );
  fireEvent.change(screen.getByLabelText(/^(Rate|Price)/), {
    target: { value: "abc" },
  });
  expect(hasUnsaved()).toBe(true);
});

test("what was said about a status goes once somebody else changes it", async () => {
  const { rerender } = render(invoice({}));
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: "sent" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Update status" }));
  rerender(invoice({ status: "sent", standing: "sent" }));
  expect(await screen.findByText("Status is now Sent.")).toBeTruthy();
  rerender(invoice({ status: "paid", standing: "paid" }));
  expect(screen.queryByText("Status is now Sent.")).toBeNull();
});

test("a saved invoice left open shows a later change, and does not save over it", async () => {
  const line = { qty: 1, unit: "ea", description: "Weld", taxable: false };
  const { rerender } = render(
    invoice({ lineItems: [{ ...line, rateCents: 1000 }] }),
  );
  const price = () => screen.getByLabelText(/^(Rate|Price)/);
  const save = () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    });
  fireEvent.change(price(), { target: { value: "20.00" } });
  await save();
  rerender(invoice({ lineItems: [{ ...line, rateCents: 2000 }] }));
  rerender(invoice({ lineItems: [{ ...line, rateCents: 3000 }] }));
  expect(price()).toHaveValue("30.00");
  fireEvent.change(screen.getByLabelText(/^Customer PO/), {
    target: { value: "PO-1" },
  });
  await save();
  // Only what was typed, so nothing else can be put back.
  expect(h.sent.at(-1)?.[1]).toEqual({
    token: "t",
    id: "d1",
    customerPo: "PO-1",
    were: { customerPo: undefined },
  });
});

test("a line somebody else adds to an open invoice shows beside the one being changed", async () => {
  const line = (id: string, description: string) => ({
    id,
    qty: 1,
    unit: "ea",
    description,
    rateCents: 1000,
    taxable: false,
  });
  const was = [line("a", "Post")];
  const { rerender } = render(invoice({ lineItems: was }));
  const texts = () =>
    screen
      .getAllByLabelText(/^Description/)
      .map((box) => (box as HTMLTextAreaElement).value);
  const post = screen.getByLabelText(/^Description/);
  post.focus();
  fireEvent.change(post, { target: { value: "Post, tall" } });
  const theirs = [line("a", "Post"), line("b", "Rail")];
  rerender(invoice({ lineItems: theirs }));
  expect(texts()).toEqual(["Post, tall", "Rail"]);
  expect(post).toHaveFocus();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  });
  // With what they were changed from, so the server can tell what was changed.
  expect(h.sent.at(-1)?.[1]).toMatchObject({
    lineItems: [{ description: "Post, tall" }, { description: "Rail" }],
    linesWere: [{ description: "Post" }, { description: "Rail" }],
  });
});

test("what is typed on an invoice while it saves stays in its box", async () => {
  let done = () => {};
  h.answer = () =>
    new Promise((resolve) => {
      done = resolve;
    });
  const { rerender } = render(invoice({}));
  const po = screen.getByLabelText(/^Customer PO/);
  fireEvent.change(po, { target: { value: "PO-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  fireEvent.change(po, { target: { value: "PO-12" } });
  rerender(invoice({ customerPo: "PO-1" }));
  await act(async () => done());
  expect(po).toHaveValue("PO-12");
  expect(hasUnsaved()).toBe(true);
});

test("leaving while a status is being sent does not call it unsaved", () => {
  h.answer = () => new Promise(() => {});
  render(
    <>
      {invoice({})}
      <Questions />
    </>,
  );
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: "sent" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Update status" }));
  act(() => leaveSafely(nothing));
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /still being sent/,
  );
});

test.each([
  ["keeps", "p1", null, {}],
  // The server leaves it alone, since it is not this person by now.
  ["does not remove", "p2", "p1", { billing: { on: false, was: "p2" } }],
])(
  "saving a contact %s the billing contact somebody else picked meanwhile",
  async (_, picked, before, also) => {
    const page = (billingContactId: string | null, title: string) => {
      h.data = {
        "customers:get": {
          customer: {
            _id: "c1",
            kind: "company",
            name: "Example Mill",
            billingContactId,
          },
          contacts: [{ _id: "p1", name: "Jo Reyes", title, active: true }],
          history: [],
        },
      };
      return (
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
        />
      );
    };
    const { rerender } = render(page(before, "Buyer"));
    fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
    const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
    if (before) fireEvent.click(form.getByRole("checkbox"));
    fireEvent.change(form.getByLabelText(/^(Contact|Full) name|^Name/), {
      target: { value: "Jo Reyes-Lane" },
    });
    rerender(page(picked, "Foreman"));
    await act(async () => {
      fireEvent.click(form.getByRole("button", { name: "Save contact" }));
    });
    expect(h.sent).toEqual([
      [
        "customers:updateContact",
        {
          token: "t",
          id: "p1",
          name: "Jo Reyes-Lane",
          were: { name: "Jo Reyes" },
          ...also,
        },
      ],
    ]);
  },
);

/** A save that waits until it is told to end. */
function holdSaves() {
  let done = () => {};
  h.answer = () =>
    new Promise((resolve) => {
      done = resolve;
    });
  return () => act(async () => done());
}

const type = (box: HTMLElement, value: string) =>
  fireEvent.change(box, { target: { value } });

test("the form for a job stays open for what is typed while it saves", async () => {
  const page = (title: string) => {
    h.data = {
      "jobs:get": {
        job: { _id: "j1", number: "TSWS-J-1", title, status: "lead" },
        can: { edit: true },
        contact: { name: "Jo Reyes" },
        contacts: [],
        crew: [],
        pastCrew: [],
        contactHistory: [],
        packingSlips: [],
      },
    };
    return (
      <JobDetail
        onArchive={() => {}}
        onOpenRoot={() => {}}
        token="t"
        id={"j1" as Id<"jobs">}
        canArchive
        back={BACK}
        onOpenInvoice={nothing}
        onOpenSlip={nothing}
        onOpenRequest={nothing}
        onOpenQuote={nothing}
        onOpenProposal={nothing}
        onOpenCustomer={nothing}
      />
    );
  };
  const { rerender } = render(page("Gate"));
  fireEvent.click(screen.getByRole("button", { name: "Edit job" }));
  const title = screen.getByLabelText(/^Title/);
  const press = () =>
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));

  const end = holdSaves();
  type(title, "Gate, wide");
  press();
  type(title, "Gate, wide and tall");
  rerender(page("Gate, wide"));
  await end();
  expect(title).toHaveValue("Gate, wide and tall");
  expect(screen.getByText(/^Saved, but not what you typed/)).toBeVisible();

  // Somebody else's change says so, and can be taken instead.
  rerender(page("Fence"));
  expect(screen.getByText(/^This job changed while/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Drop my edits" }));
  expect(hasUnsaved()).toBe(false);
});

/** A customer with one contact. */
const customerPage = (over: object, contact: object = {}) => {
  h.data = {
    "customers:get": {
      customer: {
        _id: "c1",
        kind: "company",
        name: "Example Mill",
        status: "active",
        ...over,
      },
      contacts: [
        { _id: "p1", name: "Jo Reyes", active: true, ...contact },
        { _id: "p2", name: "Sam Ortiz", active: true },
      ],
      history: [],
      jobs: [],
      quotes: [],
      invoices: [],
      packingSlips: [],
    },
  };
  return (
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
    />
  );
};

test("a contact's form stays open for what is typed while it saves", async () => {
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  const name = form.getByLabelText(/^(Contact|Full) name|^Name/);
  const press = () =>
    fireEvent.click(form.getByRole("button", { name: "Save contact" }));
  const end = holdSaves();
  type(name, "Jo Reyes-Lane");
  press();
  type(name, "Jo R. Lane");
  rerender(customerPage({}, { name: "Jo Reyes-Lane" }));
  await end();
  expect(name).toHaveValue("Jo R. Lane");
  expect(form.getByText(/^Saved, but not what you typed/)).toHaveRole("status");
});

test("a contact's name put back after a save whose answer was lost is sent again", async () => {
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  const name = form.getByLabelText(/^(Contact|Full) name|^Name/);
  const press = () =>
    act(async () => {
      fireEvent.click(form.getByRole("button", { name: "Save contact" }));
    });
  type(name, "Wrong Name");
  fireEvent.click(form.getByRole("checkbox"));
  h.answer = async () => {
    throw new Error("offline");
  };
  await press();
  rerender(customerPage({ billingContactId: "p1" }, { name: "Wrong Name" }));
  h.answer = async () => {};
  type(name, "Jo Reyes");
  await press();
  expect(h.sent.slice(1)).toMatchObject([
    ["customers:updateContact", { name: "Jo Reyes" }],
  ]);
});

test("a customer's details do not say saved about what was typed since", async () => {
  render(customerPage({ name: "Example Mill" }));
  const name = screen.getByLabelText(/^(Company|Customer) name|^Name/);
  const press = () =>
    fireEvent.click(
      screen.getByRole("button", { name: /^Save (details|customer)/ }),
    );
  const end = holdSaves();
  type(name, "Example Mill 2");
  press();
  type(name, "Example Mill 23");
  await end();
  expect(screen.getByText(/^Saved, but not what you typed/)).toBeVisible();
  expect(screen.queryByText("Details saved.")).toBeNull();
});

test("a status picked on an invoice somebody else archives is said to be lost", () => {
  const { rerender } = render(invoice({}));
  type(screen.getByLabelText("Status"), "sent");
  rerender(invoice({ archivedAt: DAY }));
  expect(
    screen.getByText(/The status you picked was not updated\.$/),
  ).toBeVisible();
});

test("the invoices don't ask for a first customer while the customers are still loading", () => {
  const list = (customers?: object[]) => {
    h.data = { "invoices:list": [], "customers:list": customers };
    return (
      <InvoiceList
        token="t"
        canCreate
        filters={{}}
        onFilters={nothing}
        config={configOf("invoices")}
        onOpen={nothing}
      />
    );
  };
  const { rerender } = render(list());
  expect(screen.queryByText(/^Add a customer first/)).toBeNull();
  rerender(list([]));
  expect(screen.getByText(/^Add a customer first/)).toBeVisible();
});

const LINE = {
  id: "a",
  qty: 1,
  unit: "ea",
  description: "Post",
  rateCents: 1000,
  taxable: false,
};
const removeButtons = () => screen.getAllByRole("button", { name: /^Remove/ });
const RAIL = { ...LINE, id: "b", description: "Rail" };

test("undoing a removal does not put back a price somebody else has corrected", () => {
  const { rerender } = render(invoice({ lineItems: [LINE, RAIL] }));
  fireEvent.click(removeButtons()[0] as HTMLElement);
  rerender(invoice({ lineItems: [{ ...LINE, rateCents: 1200 }, RAIL] }));
  fireEvent.click(screen.getByRole("button", { name: "Undo remove" }));
  const prices = screen.getAllByLabelText(/^(Rate|Price)/);
  expect(prices[0]).toHaveValue("12.00");
  expect(hasUnsaved()).toBe(false);
});

test("clearing a price of 0 is no change over a later price", () => {
  const free = { ...LINE, rateCents: 0 };
  const { rerender } = render(invoice({ lineItems: [free] }));
  const price = screen.getByLabelText(/^(Rate|Price)/);
  type(price, "");
  expect(hasUnsaved()).toBe(false);
  rerender(invoice({ lineItems: [{ ...LINE, rateCents: 1200 }] }));
  expect(price).toHaveValue("12.00");
  expect(hasUnsaved()).toBe(false);
});

test.each([
  ["10 typed over 10.00", ["10"], 1000],
  ["the price somebody else saves too", ["12"], 1200],
])("%s is no change over a later price", (_, typed, saved) => {
  const { rerender } = render(invoice({ lineItems: [LINE] }));
  const price = screen.getByLabelText(/^(Rate|Price)/);
  for (const value of typed) fireEvent.change(price, { target: { value } });
  rerender(invoice({ lineItems: [{ ...LINE, rateCents: saved }] }));
  expect(hasUnsaved()).toBe(false);
  rerender(invoice({ lineItems: [{ ...LINE, rateCents: 1500 }] }));
  expect(price).toHaveValue("15.00");
  expect(hasUnsaved()).toBe(false);
});

test("a price put back while a save goes through is still a change", async () => {
  const { rerender } = render(invoice({ lineItems: [LINE] }));
  const price = screen.getByLabelText(/^(Rate|Price)/);
  const end = holdSaves();
  type(price, "12");
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  type(price, "10.00");
  await act(async () => {
    rerender(invoice({ lineItems: [{ ...LINE, rateCents: 1200 }] }));
    await end();
  });
  expect(price).toHaveValue("10.00");
  expect(hasUnsaved()).toBe(true);
});

test("a PO that reads as saved is no change over a later one", () => {
  const { rerender } = render(invoice({ customerPo: "PO-1" }));
  const po = screen.getByLabelText(/^Customer PO/);
  type(po, "PO-1 ");
  expect(hasUnsaved()).toBe(false);
  rerender(invoice({ customerPo: "PO-2" }));
  expect(po).toHaveValue("PO-2");
});

test("a customer's name put back during a save that fails is no change over a later one", async () => {
  const { rerender } = render(customerPage({ name: "Example Mill" }));
  const name = screen.getByLabelText(/^(Company|Customer) name|^Name/);
  let fail = () => {};
  h.answer = () =>
    new Promise((_, reject) => {
      fail = () => reject(new Error("offline"));
    });
  type(name, "Example Mill 2");
  fireEvent.click(
    screen.getByRole("button", { name: /^Save (details|customer)/ }),
  );
  type(name, "Example Mill");
  await act(async () => fail());
  h.answer = async () => {};
  expect(hasUnsaved()).toBe(false);
  rerender(customerPage({ name: "Example Works" }));
  expect(name).toHaveValue("Example Works");
});

test("the blank line to start in makes way for a line somebody else adds", () => {
  const { rerender } = render(invoice({ lineItems: [] }));
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  const texts = () =>
    screen
      .getAllByLabelText(/^Description/)
      .map((box) => (box as HTMLTextAreaElement).value);
  type(screen.getByLabelText(/^Description/), "Gate");
  rerender(invoice({ lineItems: [LINE] }));
  expect(texts()).toEqual(["Post", "Gate"]);

  // Removed, and the other one gone too: a new blank, and Undo is still there.
  fireEvent.click(removeButtons()[1] as HTMLElement);
  rerender(invoice({ lineItems: [] }));
  expect(texts()).toEqual([""]);
  fireEvent.click(screen.getByRole("button", { name: "Undo remove" }));
  expect(texts()).toContain("Gate");
});

const saveInvoice = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  });

test.each([["1e999"], [""], ["0x10"]])(
  "a quantity of %o is unsaved, and is not sent",
  async (typed) => {
    render(invoice({ lineItems: [LINE] }));
    const qty = screen.getByLabelText(/^Qty/);
    type(qty, typed);
    expect(hasUnsaved()).toBe(true);
    await saveInvoice();
    expect(h.sent).toEqual([]);
    expect(qty).toHaveFocus();
    expect(qty).toBeInvalid();
  },
);

test("an invoice line with only a quantity is not dropped without a word", async () => {
  render(invoice({ lineItems: [] }));
  type(screen.getByLabelText(/^Qty/), "7");
  expect(hasUnsaved()).toBe(true);
  await saveInvoice();
  expect(h.sent).toEqual([]);
  expect(screen.getByLabelText(/^Description/)).toHaveAccessibleDescription(
    /^Say what this line is for/,
  );
});

const firstLine = () => screen.getByRole("group", { name: "Line item 1" });

test("a line both changed says what the other person did, until that is what it says", () => {
  const { rerender } = render(invoice({ lineItems: [LINE, RAIL] }));
  const [price] = screen.getAllByLabelText(/^(Rate|Price)/);
  type(price as HTMLElement, "15.00");
  // Another box is no clash.
  rerender(invoice({ lineItems: [{ ...LINE, qty: 3 }, RAIL] }));
  expect(screen.queryByText(/Someone else/)).toBeNull();
  rerender(invoice({ lineItems: [{ ...LINE, rateCents: 9000 }, RAIL] }));
  expect(firstLine()).toHaveTextContent(
    "Someone else changed Rate to $90.00 while you were editing. Saving puts yours in its place.",
  );
  expect(firstLine()).toHaveAccessibleDescription(/^Someone else changed Rate/);
  type(price as HTMLElement, "90");
  expect(screen.queryByText(/Someone else/)).toBeNull();
});

test("a changed line that somebody else removes can stay or go", async () => {
  const { rerender } = render(invoice({ lineItems: [LINE, RAIL] }));
  type(
    screen.getAllByLabelText(/^Description/)[0] as HTMLElement,
    "Post, tall",
  );
  rerender(invoice({ lineItems: [RAIL] }));
  expect(firstLine()).toHaveTextContent("Someone else removed this line.");
  fireEvent.click(removeButtons()[0] as HTMLElement);
  expect(screen.queryByText(/Someone else removed/)).toBeNull();
  expect(screen.getByLabelText(/^Description/)).toHaveValue("Rail");
  expect(hasUnsaved()).toBe(false);
});

test("when somebody else removes the line with the focus, the next one takes it", () => {
  const { rerender } = render(invoice({ lineItems: [LINE, RAIL] }));
  (screen.getAllByLabelText(/^Description/)[0] as HTMLElement).focus();
  rerender(invoice({ lineItems: [RAIL] }));
  expect(firstLine()).toHaveFocus();
  const said = screen.getByText("Someone else added or removed lines.");
  const status = said.parentElement;
  expect(status).toHaveRole("status");
  type(screen.getByLabelText(/^Description/), "Rail, long");
  expect(status).toBeEmptyDOMElement();
});

test("an invoice says when somebody else saves the box being typed in", async () => {
  const { rerender } = render(invoice({}));
  const po = screen.getByLabelText(/^Customer PO/);
  type(po, "PO-1");
  await saveInvoice();
  rerender(invoice({ customerPo: "PO-1" }));
  type(po, "PO-2");
  // Their own save is not somebody else's.
  expect(screen.queryByText(/Someone else/)).toBeNull();
  rerender(invoice({ customerPo: "PO-9" }));
  expect(
    screen.getByText(/Customer PO # to “PO-9”/).closest("[role=status]"),
  ).not.toBeNull();
  expect(po).toHaveAccessibleDescription(/Someone else changed Customer PO/);
});

/** Holds each save until it is let through or refused. */
const heldSaves = () => {
  const held: { through: () => void; refused: () => void }[] = [];
  h.answer = () =>
    new Promise((resolve, reject) => {
      held.push({ through: resolve, refused: () => reject(new Error("no")) });
    });
  return held;
};

test("a line stored with a space at its end is sent as it was", async () => {
  const was = [{ ...LINE, description: "Post ", qty: 2_000_000 }];
  render(invoice({ lineItems: was }));
  type(screen.getByLabelText(/^Qty/), "5");
  await saveInvoice();
  expect(h.sent.at(-1)?.[1]).toMatchObject({
    lineItems: [{ ...LINE, qty: 5 }],
    linesWere: was,
  });
});

test("a change that comes while a save is refused is named before the next one", async () => {
  const held = heldSaves();
  const { rerender } = render(invoice({}));
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  await saveInvoice();
  rerender(invoice({ customerPo: "PO-9" }));
  expect(screen.queryByText(/^Someone else/)).toBeNull();
  await act(async () => held[0]?.refused());
  expect(screen.getByText(/Customer PO # to “PO-9”/)).toBeVisible();
});

test("once a save is through, its own value is not somebody else's", async () => {
  const held = heldSaves();
  const { rerender } = render(invoice({}));
  const po = screen.getByLabelText(/^Customer PO/);
  type(po, "PO-1");
  rerender(invoice({ customerPo: "PO-9" }));
  expect(screen.getByText(/Customer PO # to “PO-9”/)).toBeVisible();
  await saveInvoice();
  type(po, "PO-12");
  rerender(invoice({ customerPo: "PO-1" }));
  await act(async () => held[0]?.through());
  expect(po).toHaveValue("PO-12");
  expect(screen.queryByText(/^Someone else/)).toBeNull();
});

test("pressing Download PDF while an invoice saves does not save it twice", async () => {
  const held = heldSaves();
  render(invoice({}));
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  await saveInvoice();
  const download = screen.getByRole("button", { name: "Download PDF" });
  expect(download).toHaveAttribute("aria-disabled", "true");
  await act(async () => {
    fireEvent.click(download);
  });
  expect(h.sent).toHaveLength(1);
  expect(
    screen.getByText(/^Wait for the current change to finish/),
  ).toBeVisible();
  await act(async () => held[0]?.through());
  expect(download).not.toHaveAttribute("aria-disabled", "true");
  expect(screen.getByText("Press Download PDF again.")).toBeVisible();
});

test("a price too large to count in cents is refused", async () => {
  render(invoice({ lineItems: [LINE] }));
  const price = screen.getByLabelText(/^(Rate|Price)/);
  type(price, "9".repeat(400));
  await saveInvoice();
  expect(h.sent).toEqual([]);
  expect(price).toBeInvalid();
});

test("a line that somebody else changes after it is removed here is named", () => {
  const { rerender } = render(invoice({ lineItems: [LINE, RAIL] }));
  fireEvent.click(removeButtons()[0] as HTMLElement);
  rerender(invoice({ lineItems: [{ ...LINE, qty: 5 }, RAIL] }));
  const note = screen.getByText(
    "Someone else changed Qty to 5 on “Post”, which you removed.",
  );
  expect(note.closest("[role=status]")).not.toBeNull();
  expect(screen.getByText(/changed “Post”, which you removed\./)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Undo remove" }));
  expect(screen.queryByText(/Someone else/)).toBeNull();
});

test("by the Save button it says which lines somebody else changed or removed", () => {
  const { rerender } = render(invoice({ lineItems: [LINE, RAIL] }));
  const words = screen.getAllByLabelText(/^Description/);
  type(words[0] as HTMLElement, "Post, tall");
  type(words[1] as HTMLElement, "Rail, long");
  rerender(invoice({ lineItems: [{ ...LINE, description: "Pole" }] }));
  expect(
    screen
      .getAllByText(/Someone else also changed line 1 and removed line 2\./)
      .some((note) => note.closest(".adm-save-news")),
  ).toBe(true);
});

test("a stored line that can't be counted is said not to be in the total", () => {
  render(invoice({ lineItems: [LINE, { ...RAIL, qty: 2_000_000 }] }));
  expect(screen.getByText(/^Line 2 is not in the total/)).toBeVisible();
  const [, qty] = screen.getAllByLabelText(/^Qty/);
  expect(qty).toBeInvalid();
  type(qty as HTMLElement, "2");
  expect(screen.queryByText(/not in the total/)).toBeNull();
});

test("a refused save comes into view with its reason", async () => {
  const seen = vi.spyOn(Element.prototype, "scrollIntoView");
  h.answer = async () => {
    throw new Error("no");
  };
  render(invoice({}));
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  seen.mockClear();
  await saveInvoice();
  const news = screen.getByRole("alert").parentElement;
  await waitFor(() => expect(seen.mock.contexts).toContain(news));
  seen.mockRestore();
});

test.each(["Save changes", "Download PDF"])(
  "%s: a refused save stays in view when a note under a line comes after it",
  async (button) => {
    const seen = vi.spyOn(Element.prototype, "scrollIntoView");
    h.answer = async () => {
      throw new Error("no");
    };
    const { rerender } = render(invoice({ lineItems: [LINE] }));
    const [text] = screen.getAllByLabelText(/^Description/);
    type(text as HTMLElement, "Mine");
    // Enter in the box saves, and leaves the focus there.
    text?.focus();
    fireEvent.click(screen.getByRole("button", { name: button }));
    await screen.findByRole("alert");
    // The reason itself, or the box around it and the notes.
    const alert = screen.getByRole("alert");
    const news = alert.closest(".admin-download, .adm-save-news");
    await waitFor(() => expect(seen.mock.contexts).toContain(news));
    seen.mockClear();
    rerender(invoice({ lineItems: [{ ...LINE, description: "Theirs" }] }));
    await waitFor(() => expect(seen.mock.contexts).toContain(news));
    seen.mockRestore();
  },
);

test("a status somebody else sets after one was picked is said, and a second press replaces it", async () => {
  const { rerender } = render(invoice({}));
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: "void" },
  });
  expect(screen.queryByText(/^Someone else/)).toBeNull();
  rerender(invoice({ status: "sent", standing: "sent" }));
  expect(
    screen.getByText(/^The status is now Sent\. Update status puts yours/),
  ).toBeVisible();
  render(<Questions />);
  fireEvent.click(screen.getByRole("button", { name: "Update status" }));
  await sendReason("Void invoice", "Billed the wrong job");
  expect(h.sent.at(-1)?.[1]).toMatchObject({
    status: "void",
    was: "sent",
    reason: "Billed the wrong job",
  });
});

test("a contact somebody else deactivates loses the tick, and its form can close", async () => {
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  fireEvent.click(form.getByRole("checkbox"));
  rerender(customerPage({}, { active: false }));
  expect(form.getByText(/^Someone else deactivated/)).toBeVisible();
  expect(hasUnsaved()).toBe(false);
});

test("Sign out does not finish over a tick that a deactivated contact lost", async () => {
  const page = (contact?: object) => (
    <>
      {customerPage({}, contact)}
      <Questions />
    </>
  );
  const { rerender } = render(page());
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  type(form.getByLabelText(/^(Contact|Full) name|^Name/), "Jo Lane");
  const end = holdSaves();
  fireEvent.click(form.getByRole("button", { name: "Save contact" }));
  fireEvent.click(form.getByRole("checkbox"));
  const leave = vi.fn();
  act(() => signOutSafely(leave));
  rerender(page({ name: "Jo Lane", active: false }));
  await end();
  expect(hasUnsaved()).toBe(false);
  expect(leave).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    "Some of your changes were not saved. Sign out anyway?",
  );
});

test("a phone number stored by one's own refused save is not somebody else's", async () => {
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  type(form.getByLabelText(/^Phone/), "1 817 555 0142");
  fireEvent.click(form.getByRole("checkbox"));
  // It is stored, but the answer is lost on the way back.
  h.answer = async () => {
    rerender(customerPage({}, { phone: "(817) 555-0142" }));
    throw new Error("no");
  };
  await act(async () => {
    fireEvent.click(form.getByRole("button", { name: "Save contact" }));
  });
  expect(h.sent).toMatchObject([
    ["customers:updateContact", { billing: { on: true } }],
  ]);
  expect(form.getByRole("alert")).toBeVisible();
  expect(screen.queryByText(/Someone else/)).toBeNull();
});

const pickStatus = (value: string) => {
  fireEvent.change(screen.getByLabelText("Status"), { target: { value } });
  return act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update status" }));
  });
};

/** Answers the question about why. */
const sendReason = (yes: string, reason: string) => {
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText(/^Reason/), {
    target: { value: reason },
  });
  return act(async () => {
    fireEvent.click(dialog.getByRole("button", { name: yes }));
  });
};

test("a status going back asks why before anything is sent, and Cancel puts it back", async () => {
  const { rerender } = render(invoice({ status: "sent", standing: "sent" }));
  render(<Questions />);
  await pickStatus("draft");
  expect(screen.getByRole("dialog")).toHaveAccessibleName(
    "Why is this invoice going from Sent to Draft?",
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(h.sent).toEqual([]);
  expect(screen.getByLabelText("Status")).toHaveValue("sent");

  await pickStatus("draft");
  await sendReason("Set to Draft", "Wrong total");
  expect(h.sent).toEqual([
    [
      "invoices:setStatus",
      expect.objectContaining({
        status: "draft",
        was: "sent",
        reason: "Wrong total",
      }),
    ],
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
  rerender(invoice({}));
  expect(screen.getByText("Status is now Draft.")).toHaveRole("status");
});

test("a quote is marked expired unasked, and taken back only with a reason", async () => {
  const undated = { validUntil: undefined };
  const { rerender } = render(quote({ ...undated, status: "sent" }));
  render(<Questions />);
  await pickStatus("expired");
  expect(screen.queryByRole("dialog")).toBeNull();
  const change = (over: object) => [
    "shopQuotes:setStatus",
    expect.objectContaining(over),
  ];
  expect(h.sent).toEqual([change({ status: "expired", was: "sent" })]);

  rerender(quote({ ...undated, status: "expired" }));
  for (const [to, label] of [
    ["draft", "Draft"],
    ["accepted", "Accepted"],
    ["declined", "Declined"],
    ["sent", "Sent"],
  ] as const) {
    await pickStatus(to);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      `Why is this quote going from Expired to ${label}?`,
    );
    if (to !== "sent") {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    }
  }
  await sendReason("Set to Sent", "They called back");
  expect(h.sent.slice(1)).toEqual([
    change({ status: "sent", was: "expired", reason: "They called back" }),
  ]);
});

test.each([
  {
    now: "set to the one picked",
    from: "sent",
    to: "draft",
    next: "draft",
    said: "This was already set to Draft. Your reason was not saved.",
    left: "draft",
  },
  {
    now: "voided by somebody else",
    from: "sent",
    to: "void",
    next: "void",
    said: "This was already set to Void. Your reason was not saved.",
    left: "void",
  },
  {
    now: "set to another one",
    from: "sent",
    to: "draft",
    next: "paid",
    said: "This was set to Paid while you were typing. Your reason was not saved. To set it to Draft instead, press Update status.",
    left: "draft",
  },
  {
    now: "voided when another was picked",
    from: "sent",
    to: "draft",
    next: "void",
    said: "This was set to Void while you were typing. Your reason was not saved. To set it to Draft instead, press Update status.",
    left: "draft",
  },
  {
    now: "set to one that needs no reason",
    from: "paid",
    to: "sent",
    next: "draft",
    said: "This was set to Draft while you were typing. Your reason was not saved. To set it to Sent instead, press Update status.",
    left: "sent",
  },
])("asking why a status changes ends once it is $now", async (change) => {
  const { from, to, next, said, left } = change;
  const { rerender } = render(invoice({ status: from, standing: from }));
  render(<Questions />);
  await pickStatus(to);
  type(within(screen.getByRole("dialog")).getByLabelText(/^Reason/), "Wrong");
  rerender(invoice({ status: next, standing: next }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText(said)).toHaveRole("status");
  expect(screen.getByLabelText("Status")).toHaveValue(left);
  expect(h.sent).toEqual([]);
  // What it asks next is about the change on screen now.
  if (left === next) return;
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update status" }));
  });
  expect(screen.queryByText(said)).toBeNull();
  if (next === "draft") {
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.[1]).toMatchObject({ status: "sent", was: "draft" });
  } else {
    expect(screen.getByRole("dialog")).toHaveAccessibleName(
      `Why is this invoice going from ${next === "paid" ? "Paid" : "Void"} to Draft?`,
    );
    // Nobody types the same reason twice.
    expect(screen.getByLabelText(/^Reason/)).toHaveValue("Wrong");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await pickStatus(to);
    expect(screen.getByLabelText(/^Reason/)).toHaveValue("");
  }
});

test.each([
  [
    "Wrong",
    /^This invoice was archived while you were typing\. Your reason was not saved, and the status you picked was not updated\.This invoice is archived/,
  ],
  [
    "",
    /^This invoice was archived first\. The status you picked was not updated\.This invoice is archived/,
  ],
])(
  "asking why a status changes ends once somebody else archives it, with %j typed",
  async (reason, said) => {
    const { rerender } = render(invoice({ status: "sent", standing: "sent" }));
    render(<Questions />);
    await pickStatus("draft");
    type(screen.getByLabelText(/^Reason/), reason);
    rerender(invoice({ status: "sent", standing: "sent", archivedAt: DAY }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const notice = screen.getByText(/^This invoice is archived/).parentElement;
    expect(notice).toHaveTextContent(said);
  },
);

test("a reason refused because the status had changed goes with its question", async () => {
  const { rerender } = render(invoice({ status: "sent", standing: "sent" }));
  render(<Questions />);
  await pickStatus("draft");
  // The change shows here while the reason is still on its way.
  let refuse = (_: Error) => {};
  h.answer = () =>
    new Promise((_, reject) => {
      refuse = reject;
    });
  await sendReason("Set to Draft", "Wrong total");
  rerender(invoice({ status: "paid", standing: "paid" }));
  expect(screen.getByRole("dialog")).toBeVisible();
  await act(async () => refuse(new ConvexError("Status not changed.")));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.getByText(
      /^This was set to Paid while you were typing\. Your reason was not saved\./,
    ),
  ).toHaveRole("status");
});

test("the save before a void is not sent twice when only the void is refused", async () => {
  render(invoice({}));
  render(<Questions />);
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  h.answer = async () => {
    if (h.sent.at(-1)?.[0] === "invoices:setStatus") throw new Error("no");
  };
  await pickStatus("void");
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
    /You can undo this.*Your other changes on this page will be saved first\.$/,
  );
  await sendReason("Void invoice", "Billed the wrong job");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The status was not changed. Try again.",
  );
  h.answer = async () => {};
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Void invoice" }));
  });
  expect(h.sent.map(([name]) => name)).toEqual([
    "invoices:update",
    "invoices:setStatus",
    "invoices:setStatus",
  ]);
});

test("why a status or the save before it was refused is said where it was asked for", async () => {
  h.answer = async () => {
    throw new Error("no");
  };
  render(invoice({}));
  await pickStatus("sent");
  const reason = screen.getByRole("alert");
  expect(reason.parentElement).toContainElement(
    screen.getByLabelText("Status"),
  );
  // Void saves what is typed first, and stops when that is refused.
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  render(<Questions />);
  await pickStatus("void");
  await sendReason("Void invoice", "Billed the wrong job");
  expect(h.sent.map(([name]) => name)).toEqual([
    "invoices:setStatus",
    "invoices:update",
  ]);
  expect(
    within(screen.getByRole("dialog")).getByRole("alert"),
  ).toHaveTextContent(
    "Not voided. Your changes could not be saved. Try again.",
  );
});

test("a status somebody else has set to the one picked leaves nothing unsaved", () => {
  const { rerender } = render(invoice({}));
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: "sent" },
  });
  rerender(invoice({ status: "sent", standing: "sent" }));
  expect(hasUnsaved()).toBe(false);
});

test("lines that are not in the total are read out on leaving the lines", () => {
  render(invoice({ lineItems: [LINE, RAIL] }));
  const boxes = screen.getAllByLabelText(/^Qty/);
  for (const box of boxes) type(box, "x");
  const said = () =>
    screen
      .getAllByText(/^Lines 1 and 2 are not in the total/)
      .filter((note) => note.matches("[role=status]"));
  expect(said()).toEqual([]);
  fireEvent.blur(boxes[1] as HTMLElement, { relatedTarget: document.body });
  expect(said()).toHaveLength(1);
});

test("the new total is read out when a line is removed, and when it is back", () => {
  render(invoice({ lineItems: [LINE, RAIL] }));
  const said = () =>
    screen
      .getAllByRole("status")
      .map(({ textContent }) => textContent)
      .filter((text) => text?.includes(" is now "));
  fireEvent.click(screen.getByRole("button", { name: "Remove line 1" }));
  const without = said();
  expect(without).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Undo remove" }));
  expect(said()).toHaveLength(1);
  expect(said()).not.toEqual(without);
});

test("a total that changed is read out on leaving the box, and only then", () => {
  render(invoice({ lineItems: [LINE, RAIL] }));
  const [price] = screen.getAllByLabelText(/^(Rate|Price)/) as HTMLElement[];
  const [qty] = screen.getAllByLabelText(/^Qty/) as HTMLElement[];
  if (!price || !qty) throw new Error("no line");
  const leave = () => fireEvent.blur(price, { relatedTarget: qty });
  const said = () =>
    screen
      .getAllByRole("status")
      .map(({ textContent }) => textContent)
      .filter((text) => text?.includes(" is now "));
  leave();
  expect(said()).toEqual([]);
  type(price, "15");
  expect(said()).toEqual([]);
  leave();
  expect(said()).toEqual(["Balance due is now $25.00."]);
  // Gone at the next key, so the same words can be read out again.
  type(price, "16");
  expect(said()).toEqual([]);
  type(price, "15");
  leave();
  expect(said()).toEqual([]);
});

test("long notes somebody else wrote can be opened and read", () => {
  const { rerender } = render(invoice({ notes: "Old" }));
  type(screen.getByLabelText(/^Notes|^Work performed/), "Mine");
  const theirs = "Gate hung on the east side.\nCome back for the latch.";
  rerender(invoice({ notes: theirs }));
  const more = screen.getByText(/^See what they wrote in/).closest("details");
  expect(more?.querySelector("p")?.textContent).toBe(theirs);
});

test("the lines show their numbers, and a void invoice has no Remove", () => {
  const { rerender } = render(invoice({ lineItems: [LINE, RAIL] }));
  expect(screen.getByText("Line 2")).toBeVisible();
  rerender(invoice({ lineItems: [LINE, RAIL], status: "void" }));
  expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
});

test("why a PDF failed goes once something else is saved", async () => {
  h.answer = async () => {
    throw new Error("no");
  };
  render(invoice({}));
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
  });
  const reason = screen.getByRole("alert");
  expect(reason.closest(".admin-download")).not.toBeNull();
  h.answer = async () => {};
  await saveInvoice();
  expect(screen.queryByRole("alert")).toBeNull();
});

/** Where everything on the page is, for a page that has no layout. */
const placedAt = (top: number) =>
  vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, top, 100, 20));

test("Enter in a box that the refusal scrolls away takes the focus to the reason", async () => {
  const place = placedAt(-500);
  h.answer = async () => {
    throw new Error("no");
  };
  render(invoice({}));
  const po = screen.getByLabelText(/^Customer PO/);
  type(po, "PO-1");
  po.focus();
  fireEvent.keyDown(po, { key: "Enter" });
  await saveInvoice();
  const news = screen.getByRole("alert").parentElement;
  await waitFor(() => expect(news).toHaveFocus());
  place.mockRestore();
});

test("a pressed button that the refusal scrolls partly off takes the focus to the reason", async () => {
  // Less than a pixel is what a browser's own scrolling can leave above the top.
  let place = placedAt(-0.4);
  h.answer = async () => {
    throw new Error("no");
  };
  render(invoice({}));
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  const save = screen.getByRole("button", { name: "Save changes" });
  save.focus();
  await saveInvoice();
  await act(() => new Promise((done) => setTimeout(done, 80)));
  expect(save).toHaveFocus();
  // Five of its twenty pixels.
  place.mockRestore();
  place = placedAt(-5);
  await saveInvoice();
  const news = screen.getByRole("alert").parentElement;
  await waitFor(() => expect(news).toHaveFocus());
  place.mockRestore();
});

test.each([
  ["scrolled away from", -500],
  ["left with a sliver of", -15],
])("a reason the person %s does not come back for a note", async (_, top) => {
  const seen = vi.spyOn(Element.prototype, "scrollIntoView");
  h.answer = async () => {
    throw new Error("no");
  };
  const { rerender } = render(invoice({}));
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  await saveInvoice();
  await waitFor(() => expect(seen).toHaveBeenCalled());
  seen.mockClear();
  const place = placedAt(top);
  fireEvent.scroll(window);
  rerender(invoice({ customerPo: "PO-9" }));
  await act(() => new Promise((done) => setTimeout(done, 80)));
  expect(seen).not.toHaveBeenCalled();
  place.mockRestore();
  seen.mockRestore();
});

test("who gets the invoices, once somebody else has changed it, is said before a save replaces it", async () => {
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  fireEvent.click(form.getByRole("checkbox"));
  rerender(customerPage({ billingContactId: "p2" }));
  const note = form.getByText(/^Someone else set invoices to go to Sam Ortiz/);
  expect(note).toBeVisible();
  expect(form.getByRole("checkbox")).toHaveAccessibleDescription(
    /Sam Ortiz.*Saving sends them to this person instead/,
  );
  await act(async () => {
    fireEvent.click(form.getByRole("button", { name: "Save contact" }));
  });
  expect(h.sent).toMatchObject([
    ["customers:updateContact", { billing: { on: true, was: "p2" } }],
  ]);
});

test("the focus on the tick box of a contact somebody else deactivates goes to Save contact", () => {
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  form.getByRole("checkbox").focus();
  rerender(customerPage({}, { active: false }));
  expect(form.getByRole("button", { name: "Save contact" })).toHaveFocus();
  // Nothing was ticked, but the focus went, so it says why.
  expect(form.getByText(/^Someone else deactivated/)).toBeVisible();
  // It is why the box is gone, so typing does not take it away.
  type(form.getByLabelText(/^Phone/), "817");
  expect(form.getByText(/^Someone else deactivated/)).toBeVisible();
});

test("the tick box still counts as the place of the focus after a look at another window", () => {
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  const tick = form.getByRole("checkbox");
  tick.focus();
  // Another window takes the focus, but the page keeps its place.
  fireEvent.blur(tick);
  rerender(customerPage({}, { active: false }));
  expect(form.getByRole("button", { name: "Save contact" })).toHaveFocus();
});

test("a tick refused because the contact was deactivated is explained once, with what is left to save", async () => {
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  type(form.getByLabelText(/^Phone/), "817 555 0142");
  fireEvent.click(form.getByRole("checkbox"));
  h.answer = async () => {
    throw new ConvexError("Not saved. No invoices for them.");
  };
  await act(async () => {
    fireEvent.click(form.getByRole("button", { name: "Save contact" }));
  });
  expect(form.getByRole("alert")).toBeVisible();
  rerender(customerPage({}, { active: false }));
  expect(form.queryByRole("alert")).toBeNull();
  expect(
    form.getByText(
      "Someone else deactivated this contact, so they can't be sent invoices. Press Save contact to save your other changes.",
    ),
  ).toBeVisible();
});

test.each(["Save changes", "Download PDF"])(
  "%s: why a save failed goes away once nothing is left to save",
  async (button) => {
    h.answer = async () => {
      throw new Error("no");
    };
    render(invoice({}));
    const po = screen.getByLabelText(/^Customer PO/);
    type(po, "PO-1");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: button }));
    });
    expect(await screen.findByRole("alert")).toBeVisible();
    type(po, "");
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

test("why a status was refused stays while that status is not saved", async () => {
  h.answer = async () => {
    throw new Error("no");
  };
  render(invoice({}));
  const po = screen.getByLabelText(/^Customer PO/);
  await pickStatus("sent");
  type(po, "PO-1");
  type(po, "");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The status was not changed.",
  );
});

test("a contact deactivated from under the tick box still says what is left to save, until they are active again", () => {
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  type(form.getByLabelText(/^Phone/), "817 555 0142");
  form.getByRole("checkbox").focus();
  fireEvent.click(form.getByRole("checkbox"));
  rerender(customerPage({}, { active: false }));
  expect(form.getByText(/^Someone else deactivated/)).toHaveTextContent(
    "Press Save contact to save your other changes.",
  );
  rerender(customerPage({}, { active: true }));
  expect(form.queryByText(/^Someone else deactivated/)).toBeNull();
});

test("a void stopped by somebody else's change says what to do", async () => {
  render(invoice({}));
  render(<Questions />);
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  h.answer = async () => {
    throw new ConvexError(
      "Not saved. Someone else changed it. The note below says what they changed. Check it, then save again.",
    );
  };
  await pickStatus("void");
  await sendReason("Void invoice", "Billed the wrong job");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Not voided. Someone else changed it. Press Cancel, check the note under the Save changes button, then set the status to Void again.",
  );
});

test("a price that can't be changed reads like the other amounts", () => {
  const line = { ...LINE, rateCents: 220_000 };
  const { rerender } = render(invoice({ lineItems: [line] }));
  expect(screen.getByLabelText(/^(Rate|Price)/)).toHaveValue("2200.00");
  rerender(invoice({ lineItems: [line], status: "void", standing: "void" }));
  expect(
    screen.getByText(/2,200\.00/, { selector: ".admin-line-rate *" }),
  ).toBeVisible();
});

test("in a form that Enter saves, why it failed comes before the Save button", async () => {
  h.answer = async () => {
    throw new Error("no");
  };
  render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  for (const [formName, box, button] of [
    ["Details", /^Company name/, "Save details"],
    ["Edit Jo Reyes", /^Phone/, "Save contact"],
  ] as const) {
    const form = within(screen.getByRole("form", { name: formName }));
    type(form.getByLabelText(box), "8175550142");
    const save = form.getByRole("button", { name: button });
    await act(async () => {
      fireEvent.click(save);
    });
    const reason = form.getByRole("alert");
    expect(
      reason.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  }
});

test("what was written on a line that was removed is named after that line", () => {
  const { rerender } = render(invoice({ lineItems: [LINE, RAIL] }));
  fireEvent.click(screen.getByRole("button", { name: "Remove line 1" }));
  const long = "Posts, set in concrete on the north side of the yard.";
  rerender(invoice({ lineItems: [{ ...LINE, description: long }, RAIL] }));
  expect(
    screen.getByText(
      `See what they wrote in Description on “${LINE.description}”, which you removed`,
    ),
  ).toBeVisible();
});

test("picking the saved status again takes away why the other one was refused", async () => {
  h.answer = async () => {
    throw new Error("no");
  };
  render(invoice({}));
  await pickStatus("sent");
  // Something else unsaved must not keep it.
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The status was not changed.",
  );
  fireEvent.change(screen.getByLabelText("Status"), {
    target: { value: DOC.status },
  });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a void stopped by a changed line says where to look", async () => {
  render(invoice({}));
  type(screen.getByLabelText(/^Customer PO/), "PO-1");
  h.answer = async () => {
    throw new ConvexError(
      "Not saved. Someone else has just changed or removed lines that you changed too: Post, Rail. Check them, then save again.",
    );
  };
  render(<Questions />);
  await pickStatus("void");
  await sendReason("Void invoice", "Billed the wrong job");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Not voided. Someone else has just changed or removed lines that you changed too: Post, Rail. Press Cancel, check the note under the Save changes button, then set the status to Void again.",
  );
});

test("a removed line is never mistaken for one still on screen", () => {
  const lines = [LINE, RAIL];
  const { rerender } = render(invoice({ lineItems: lines }));
  fireEvent.click(removeButtons()[0] as HTMLElement);
  type(screen.getByLabelText(/^Qty/), "7");
  rerender(invoice({ lineItems: lines.map((line) => ({ ...line, qty: 5 })) }));
  expect(
    screen.getAllByText(
      /changed line 1 and changed “Post”, which you removed\./,
    )[0],
  ).toBeVisible();
});

test("removed lines without a description are told apart by their saved numbers", () => {
  const lines = [LINE, RAIL].map((line) => ({ ...line, description: "" }));
  const { rerender } = render(invoice({ lineItems: lines }));
  fireEvent.click(removeButtons()[0] as HTMLElement);
  fireEvent.click(removeButtons()[0] as HTMLElement);
  rerender(invoice({ lineItems: lines.map((line) => ({ ...line, qty: 5 })) }));
  expect(
    screen.getByText(
      /changed saved line 1 and saved line 2, which you removed\./,
    ),
  ).toBeVisible();
  expect(
    screen.getByText(/on saved line 2, which you removed\./),
  ).toBeVisible();
});

test("removed lines with the same description are told apart by their saved numbers", () => {
  const lines = [LINE, RAIL, { ...LINE, id: "l3" }];
  const { rerender } = render(invoice({ lineItems: lines }));
  for (const _ of lines) fireEvent.click(removeButtons()[0] as HTMLElement);
  rerender(invoice({ lineItems: lines.map((line) => ({ ...line, qty: 5 })) }));
  // Rail is the only one of its name, so it needs no number.
  expect(
    screen.getByText(
      /changed “Post” \(saved line 1\), “Rail”, and “Post” \(saved line 3\), which you removed\./,
    ),
  ).toBeVisible();
  for (const name of [
    "“Post” (saved line 1)",
    "“Rail”",
    "“Post” (saved line 3)",
  ])
    expect(
      screen.getByText(`on ${name}, which`, { exact: false }),
    ).toBeVisible();
});

test("once the reason with the focus is gone, the focus goes back to what was pressed", async () => {
  const place = placedAt(-500);
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
  h.answer = async () => {
    throw new ConvexError("Not saved. No invoices for them.");
  };
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  fireEvent.click(form.getByRole("checkbox"));
  const save = form.getByRole("button", { name: "Save contact" });
  save.focus();
  await act(async () => {
    fireEvent.click(save);
  });
  const news = form.getByRole("group", { name: "About this save" });
  await waitFor(() => expect(news).toHaveFocus());
  rerender(customerPage({}, { active: false }));
  expect(save).toHaveFocus();
  // It was off the screen, where nobody would see the focus.
  expect(scrolled.mock.contexts.at(-1)).toBe(save);
  scrolled.mockRestore();
  place.mockRestore();
});

test("somebody who scrolled away to read is not pulled back when the reason goes", async () => {
  const place = placedAt(-500);
  const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
  h.answer = async () => {
    throw new ConvexError("Not saved. No invoices for them.");
  };
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  fireEvent.click(form.getByRole("checkbox"));
  const save = form.getByRole("button", { name: "Save contact" });
  save.focus();
  await act(async () => {
    fireEvent.click(save);
  });
  const news = form.getByRole("group", { name: "About this save" });
  await waitFor(() => expect(news).toHaveFocus());
  scrolled.mockClear();
  fireEvent.scroll(window);
  rerender(customerPage({}, { active: false }));
  expect(save).toHaveFocus();
  expect(scrolled).not.toHaveBeenCalled();
  scrolled.mockRestore();
  place.mockRestore();
});

test("a reason that is gone at once does not take the focus to its empty block", async () => {
  const place = placedAt(-500);
  h.answer = async () => {
    throw new ConvexError("Not saved. No invoices for them.");
  };
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  fireEvent.click(form.getByRole("checkbox"));
  const save = form.getByRole("button", { name: "Save contact" });
  save.focus();
  await act(async () => {
    fireEvent.click(save);
  });
  rerender(customerPage({}, { active: false }));
  await act(() => new Promise((done) => setTimeout(done, 80)));
  expect(
    form.getByRole("group", { name: "About this save" }),
  ).not.toHaveFocus();
  expect(save).toHaveFocus();
  place.mockRestore();
});

test("somebody who has moved on keeps the focus when the reason goes", async () => {
  const place = placedAt(-500);
  h.answer = async () => {
    throw new Error("no");
  };
  render(invoice({}));
  const po = screen.getByLabelText(/^Customer PO/);
  type(po, "PO-1");
  screen.getByRole("button", { name: "Save changes" }).focus();
  await saveInvoice();
  const news = screen.getByRole("alert").parentElement;
  await waitFor(() => expect(news).toHaveFocus());
  po.focus();
  type(po, "");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(po).toHaveFocus();
  place.mockRestore();
});

test.each([[true], [false]])(
  "a refused status that somebody else then sets is no longer refused (other edits: %s)",
  async (others) => {
    h.answer = async () => {
      throw new Error("no");
    };
    const { rerender } = render(invoice({}));
    if (others) type(screen.getByLabelText(/^Customer PO/), "PO-1");
    await pickStatus("sent");
    expect(screen.getByRole("alert")).toBeVisible();
    rerender(invoice({ status: "sent" }));
    expect(screen.queryByRole("alert")).toBeNull();

    // Why the boxes were not saved is another matter, and they still are not.
    type(screen.getByLabelText(/^Customer PO/), "PO-2");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    });
    const status = screen.getByLabelText("Status");
    fireEvent.change(status, { target: { value: "paid" } });
    rerender(invoice({ status: "paid" }));
    expect(screen.getByRole("alert")).toBeVisible();
  },
);

test("a deactivated contact's form says to save other changes only while there are some", () => {
  const { rerender } = render(customerPage({}));
  fireEvent.click(screen.getByRole("button", { name: /^Edit.*Jo Reyes/ }));
  const form = within(screen.getByRole("form", { name: "Edit Jo Reyes" }));
  const phone = form.getByLabelText(/^Phone/);
  type(phone, "817 555 0142");
  fireEvent.click(form.getByRole("checkbox"));
  rerender(customerPage({}, { active: false }));
  const note = form.getByText(/^Someone else deactivated/);
  expect(note).toHaveTextContent(/save your other changes\.$/);
  type(phone, "");
  expect(note).toHaveTextContent(/can't be sent invoices\.$/);
});

test.each(["Update the status", "About this download"])(
  "the block that can take the focus for a refusal is named: %s",
  (name) => {
    render(invoice({}));
    expect(screen.getByRole("group", { name })).toBeVisible();
  },
);

test("a removed line says which one it was only when they removed another like it", () => {
  const lines = [LINE, RAIL, { ...LINE, id: "l3" }];
  const notedAfter = (removals: number) => {
    const { rerender, unmount } = render(invoice({ lineItems: lines }));
    for (let i = 0; i < removals; i++)
      fireEvent.click(removeButtons()[0] as HTMLElement);
    rerender(
      invoice({
        lineItems: lines.map((line) =>
          line.id === LINE.id ? { ...line, qty: 5 } : line,
        ),
      }),
    );
    const noted = screen.getByText(/changed “Post”/).textContent;
    unmount();
    return noted;
  };
  expect(notedAfter(3)).toContain("changed “Post” (saved line 1), which");
  // The other one is still on screen.
  expect(notedAfter(1)).toContain("changed “Post”, which");
});

const DUE = { target: { value: "2027-02-08" } };
const FEB_8 = Date.UTC(2027, 1, 8, 18);

test.each([
  ["draft", "sent"],
  ["sent", "paid"],
])(
  "Update status saves a new due date too, before going from %s to %s",
  async (was, status) => {
    render(invoice({ status: was, standing: was }));
    fireEvent.change(screen.getByLabelText("Due date"), DUE);
    await pickStatus(status);
    expect(h.sent).toEqual([
      [
        "invoices:update",
        { token: "t", id: "d1", dueAt: FEB_8, were: { dueAt: DAY } },
      ],
      [
        "invoices:setStatus",
        expect.objectContaining({ id: "d1", status, was }),
      ],
    ]);
  },
);

test("a status that asks why saves a new due date too, and says so", async () => {
  render(invoice({ status: "sent", standing: "sent" }));
  render(<Questions />);
  fireEvent.change(screen.getByLabelText("Due date"), DUE);
  await pickStatus("draft");
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
    "Your other changes on this page will be saved first.",
  );
  expect(h.sent).toEqual([]);
  await sendReason("Set to Draft", "Picked the wrong one");
  expect(h.sent).toMatchObject([
    ["invoices:update", { dueAt: FEB_8, were: { dueAt: DAY } }],
    [
      "invoices:setStatus",
      { status: "draft", was: "sent", reason: "Picked the wrong one" },
    ],
  ]);
});

test.each([
  ["draft", "sent", "10"],
  ["sent", "draft", "10"],
  // The form is not saved first here.
  ["paid", "sent", "15"],
])(
  "a due date that can't be used stops going from %s to %s, and says why",
  async (was, status, price) => {
    render(invoice({ status: was, standing: was, lineItems: [LINE] }));
    type(screen.getByLabelText(/^(Rate|Price)/), price);
    render(<Questions />);
    const due = screen.getByLabelText("Due date");
    type(due, "2027-01-01");
    await pickStatus(status);
    expect(due).toHaveAccessibleDescription(
      /The due date cannot be before the invoice date/,
    );
    expect(due).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.sent).toEqual([]);
  },
);

test("a due date that is refused leaves the status alone, and says why", async () => {
  h.answer = async () => {
    throw new ConvexError("Not saved. No.");
  };
  render(invoice({}));
  fireEvent.change(screen.getByLabelText("Due date"), DUE);
  await pickStatus("sent");
  expect(h.sent.map(([name]) => name)).toEqual(["invoices:update"]);
  expect(screen.getByRole("alert")).toHaveTextContent("Not updated. No.");
  expect(hasUnsaved()).toBe(true);
});

test("a price that can't be used stops a status that is saved by itself too", async () => {
  render(<Questions />);
  render(invoice({ status: "paid", standing: "paid", lineItems: [LINE] }));
  const price = screen.getByLabelText(/^(Rate|Price)/);
  type(price, "abc");
  await pickStatus("sent");
  expect(price).toHaveFocus();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(h.sent).toEqual([]);
});

test("a saved line over today's limits does not stop Paid, and counts in full", async () => {
  render(invoice({ lineItems: [{ ...LINE, qty: 1_234_567 }] }));
  await pickStatus("paid");
  expect(h.sent).toMatchObject([
    ["invoices:setStatus", { status: "paid", totalCents: 1_234_567_000 }],
  ]);
});

test("a new total is saved before the status, and Paid is only for that total", async () => {
  render(invoice({ lineItems: [LINE] }));
  type(screen.getByLabelText(/^(Rate|Price)/), "15");
  await pickStatus("paid");
  expect(h.sent).toMatchObject([
    ["invoices:update", { lineItems: [{ rateCents: 1500 }] }],
    ["invoices:setStatus", { status: "paid", totalCents: 1500 }],
  ]);
});

test("a paid invoice saves what it can before another status, and says what is left", async () => {
  const paid = { status: "paid", standing: "paid", lineItems: [LINE] };
  const names = async (box: RegExp, value: string, to: string, yes: string) => {
    cleanup();
    h.sent = [];
    render(<Questions />);
    const { rerender } = render(invoice(paid));
    type(screen.getByLabelText(box), value);
    await pickStatus(to);
    await sendReason(yes, "The check bounced");
    rerender(invoice({ ...paid, status: to, standing: to }));
    return h.sent.map(([name]) => name.replace("invoices:", ""));
  };
  const both = ["update", "setStatus"];
  const price = /^(Rate|Price)/;
  expect(await names(price, "15", "void", "Void invoice")).toEqual(both);
  expect(
    await names(/^Description/, "Corner post", "sent", "Set to Sent"),
  ).toEqual(both);
  expect(screen.getByText("Status is now Sent.")).toBeVisible();
  // The server takes no new total until it is Sent.
  expect(await names(price, "15", "sent", "Set to Sent")).toEqual([
    "setStatus",
  ]);
  expect(
    screen.getByText(
      "Status is now Sent. Your other changes are not saved yet.",
    ),
  ).toBeVisible();
});

test("another status picked while the form is saved is still to be saved", async () => {
  render(invoice({}));
  fireEvent.change(screen.getByLabelText("Due date"), DUE);
  h.answer = async () => {
    if (h.sent.length > 1) return;
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "paid" },
    });
  };
  await pickStatus("sent");
  expect(h.sent).toMatchObject([
    ["invoices:update", {}],
    ["invoices:setStatus", { status: "sent" }],
  ]);
  expect(screen.getByLabelText("Status")).toHaveValue("paid");
  expect(hasUnsaved()).toBe(true);
});

test.each([
  ["Due date", "2027-02-08", { dueAt: DAY + 86_400_000 }],
  [/^(Rate|Price)/, "15", { lineItems: [{ ...LINE, rateCents: 2000 }] }],
])(
  "somebody else's change to %s is told at Update status too, which saves over it",
  (box, mine, theirs) => {
    const { rerender } = render(invoice({ lineItems: [LINE] }));
    type(screen.getByLabelText(box), mine);
    rerender(invoice({ lineItems: [LINE], ...theirs }));
    const status = within(screen.getByRole("group", { name: /the status$/ }));
    expect(status.getByRole("status")).toBeEmptyDOMElement();
    type(screen.getByLabelText("Status"), "sent");
    expect(status.getByRole("status")).toHaveTextContent(
      "Someone else has changed this invoice too. Update status saves your changes in place of theirs.",
    );
  },
);

test("a quote saves what is typed before a status, but not a date that gets in its way", async () => {
  const names = async (
    over: object,
    box: RegExp,
    value: string,
    to = "accepted",
  ) => {
    cleanup();
    h.sent = [];
    render(<Questions />);
    render(quote({ validUntil: undefined, ...over }));
    type(screen.getByLabelText(box), value);
    await pickStatus(to);
    if (screen.queryByRole("dialog"))
      await sendReason("Set to Accepted", "They said yes after all");
    return h.sent.map(([name]) => name.replace("shopQuotes:", ""));
  };
  const both = ["update", "setStatus"];
  const [sent, expired] = [{ status: "sent" }, { status: "expired" }];
  const [day, po] = [/^Valid until/, /^Customer PO/];
  expect(await names(sent, day, "2027-02-08")).toEqual(both);
  expect(await names(expired, po, "PO-1")).toEqual(both);
  // Saved first, it would set the quote to Sent.
  expect(await names(expired, day, "2027-02-08")).toEqual(["setStatus"]);
  expect(await names(sent, po, "PO-1", "expired")).toEqual(both);
  // One with a last day can't be set to Expired by hand.
  expect(await names(sent, day, "2027-02-08", "expired")).toEqual([
    "setStatus",
  ]);
});

test("a quote's new total is saved before the status, and Accepted is only for that total", async () => {
  render(quote({ status: "sent", lineItems: [LINE] }));
  type(screen.getByLabelText(/^(Rate|Price)/), "15");
  await pickStatus("accepted");
  expect(h.sent).toMatchObject([
    ["shopQuotes:update", { lineItems: [{ rateCents: 1500 }] }],
    ["shopQuotes:setStatus", { status: "accepted", totalCents: 1500 }],
  ]);
});

test.each(["declined", "expired"])(
  "Accepted refused behind the question on a %s quote says what works, and that works",
  async (status) => {
    const { rerender } = render(quote({ status, lineItems: [LINE] }));
    render(<Questions />);
    await pickStatus("accepted");
    // Somebody else changes the price while the reason is typed.
    rerender(quote({ status, lineItems: [{ ...LINE, rateCents: 2000 }] }));
    h.answer = async () => {
      throw new ConvexError(
        "Status not changed. The saved total is $20.00, not the one your page showed. Save any changes of your own, check the total, then press Update status again.",
      );
    };
    await sendReason("Set to Accepted", "They said yes after all");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Status not changed. The saved total is $20.00, not the one your page showed. Press Cancel, save any changes of your own, check the total, then set the status to Accepted again.",
    );

    h.answer = async () => {};
    h.sent = [];
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await pickStatus("accepted");
    await sendReason("Set to Accepted", "They said yes after all");
    expect(h.sent).toMatchObject([
      ["shopQuotes:setStatus", { status: "accepted", totalCents: 2000 }],
    ]);
  },
);

test("Make invoice is only for the total on the page, also one just typed", async () => {
  const pressMake = () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Make invoice" }));
    });
  const line = { ...LINE, taxable: true };
  render(quote({ lineItems: [line], taxRateBasisPoints: 1000 }));
  await pressMake();
  expect(h.sent).toEqual([
    [
      "invoices:createFromQuote",
      { token: "t", quoteId: "d1", totalCents: 1100 },
    ],
  ]);

  h.sent = [];
  type(screen.getByLabelText(/^(Rate|Price)/), "15");
  await pressMake();
  expect(h.sent).toMatchObject([
    ["shopQuotes:update", { lineItems: [{ rateCents: 1500 }] }],
    ["invoices:createFromQuote", { totalCents: 1650 }],
  ]);
});
