import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { TERMS_MAX, type Terms } from "../../../convex/lib/proposalTerms";
import ShopSettings from "./settings";
import { QuoteEditor } from "./shop-quotes";
import { hasUnsaved } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  stored: {} as Record<string, unknown>,
  /** Every change sent. */
  sent: [] as Record<string, unknown>[],
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0]) =>
    h.stored[getFunctionName(fn)],
  useMutation: () => async (args: Record<string, unknown>) => {
    h.sent.push(args);
  },
  useAction: () => async () => {},
}));

const TERMS: Terms = {
  progress: "Billed in steps.",
  suspend: "Work stops when a bill is late.",
  changes: "Changes are priced in writing.",
  acceptance: "You accept by email.",
  exclusions: "",
  other: "",
};
const DAY = Date.UTC(2027, 0, 8, 18);

const editor = () => (
  <QuoteEditor
    kind="proposal"
    token="t"
    id={"p1" as Id<"shopQuotes">}
    back={(name) => ({
      label: `All ${name}`,
      to: { name },
      onOpen: () => {},
    })}
    onOpenInvoice={() => {}}
    onOpenRequest={() => {}}
    onOpenRoot={() => {}}
  />
);
const proposalWith = (terms: Terms | undefined, over: object = {}) => {
  h.stored["shopQuotes:get"] = {
    _id: "p1",
    _creationTime: DAY,
    number: "TSWS-P-010827",
    canEdit: true,
    status: "draft",
    customerId: "c1",
    issuedAt: DAY,
    lineItems: [],
    discountCents: 0,
    taxRateBasisPoints: 0,
    sendTo: { name: "Example Mill" },
    job: null,
    request: null,
    invoice: null,
    proposal: { splitBy: "percent", milestones: [], terms },
    defaultDaysToPay: 21,
    ...over,
  };
};
const card = () => within(screen.getByRole("region", { name: "Terms" }));
const box = (name: string) => screen.getByLabelText<HTMLTextAreaElement>(name);
const type = (name: string, value: string) =>
  fireEvent.change(box(name), { target: { value } });
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  h.stored = {};
  h.sent = [];
});
afterEach(cleanup);

describe("the terms of a proposal", () => {
  test("the date box says what the PDF prints without one", () => {
    proposalWith(TERMS);
    render(editor());
    expect(screen.getByLabelText("Valid until")).toHaveAccessibleDescription(
      /the PDF prints N\/A/,
    );
  });

  test("a save sends only the box that changed, with what it said", async () => {
    proposalWith(TERMS);
    render(editor());
    type("Late payment", "Work stops after 10 days.");
    press("Save changes");
    await waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toMatchObject({
      terms: { suspend: "Work stops after 10 days." },
      termsWere: { suspend: TERMS.suspend },
    });
    expect(h.sent[0]).not.toHaveProperty("proposal");
  });

  test("own terms take the place of the boxes, and turn off again", async () => {
    proposalWith({ ...TERMS, own: "The shop's own words." });
    render(editor());
    expect(box("Your terms")).toHaveValue("The shop's own words.");
    expect(screen.queryByLabelText("Late payment")).toBeNull();
    fireEvent.click(box("Write my own terms"));
    expect(box("Late payment")).toHaveValue(TERMS.suspend);
    press("Save changes");
    await waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toMatchObject({
      terms: { own: null },
      termsWere: { own: "The shop's own words." },
    });
  });

  test("blank own terms are called out before it is sent", () => {
    proposalWith(TERMS);
    render(editor());
    fireEvent.click(box("Write my own terms"));
    expect(
      card().getByText(/Before you can send this: Write your own terms/),
    ).toBeInTheDocument();
    type("Your terms", "Net 30.");
    expect(card().queryByText(/Before you can send this/)).toBeNull();
  });

  test("a send with blank own terms goes to the box, not to the server", () => {
    proposalWith({ ...TERMS, own: "" });
    render(editor());
    type("Status", "sent");
    press("Update status");
    expect(h.sent).toEqual([]);
    expect(box("Your terms")).toHaveFocus();
    expect(box("Your terms")).toHaveAccessibleDescription(
      /Before you can send this: Write your own terms/,
    );
  });

  test("what blank own terms stand in the way of is the status picked", () => {
    proposalWith({ ...TERMS, own: "" });
    render(editor());
    type("Status", "accepted");
    expect(
      card().getByText(/^Before you can set this to Accepted: Write/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Add at least one before you set this to Accepted\./),
    ).toBeInTheDocument();
    cleanup();
    proposalWith({ ...TERMS, own: "" }, { status: "sent" });
    render(editor());
    expect(
      card().getByText(/^Before you can save this: Write/),
    ).toBeInTheDocument();
  });

  test("a draft with blank own terms can be saved", async () => {
    proposalWith(TERMS);
    render(editor());
    fireEvent.click(box("Write my own terms"));
    press("Save changes");
    await waitFor(() => expect(h.sent).toHaveLength(1));
  });

  test("characters the PDF can't print are not taken, and that is said", () => {
    proposalWith(TERMS);
    render(editor());
    type("Other terms", "Weld 🔥 only");
    expect(box("Other terms")).toHaveValue("Weld  only");
    const said = "Characters the PDF can't print were left out.";
    expect(card().getByText(said).closest("[role=status]")).not.toBeNull();
    // A non-breaking space, as pasted from Word, prints as a space.
    type("Other terms", "Net\u00a030\u202fdeposit");
    expect(box("Other terms")).toHaveValue("Net 30 deposit");
    expect(card().queryByText(said)).toBeNull();
  });

  test("text past the limit is cut at the end only, and that is said", () => {
    proposalWith(TERMS);
    render(editor());
    const full = "a".repeat(TERMS_MAX.box);
    type("Other terms", `${full}b`);
    expect(box("Other terms")).toHaveValue(full);
    expect(box("Other terms")).toHaveAccessibleDescription(
      /1,000 of 1,000 characters used/,
    );
    type("Other terms", `b${full}`);
    expect(box("Other terms")).toHaveValue(full);
    expect(
      card()
        .getByText(/This box is full/)
        .closest("[role=status]"),
    ).not.toBeNull();
    expect(box("Other terms")).toHaveAccessibleDescription(/This box is full/);
  });

  test("the cursor stays where it was when what is typed is not taken", () => {
    const full = "a".repeat(TERMS_MAX.box);
    proposalWith({ ...TERMS, other: full, exclusions: "Paint and permits" });
    render(editor());
    const typeAt = (name: string, value: string, cursor: number) => {
      fireEvent.change(box(name), {
        target: { value, selectionStart: cursor, selectionEnd: cursor },
      });
      return [box(name).selectionStart, box(name).selectionEnd];
    };
    // Nothing is added to a full box, so the cursor is before the "b" again.
    expect(typeAt("Other terms", `aaab${full.slice(3)}`, 4)).toEqual([3, 3]);
    expect(box("Other terms")).toHaveValue(full);
    expect(typeAt("Not included", "Paint 🔥xand permits", 9)).toEqual([7, 7]);
    expect(box("Not included")).toHaveValue("Paint xand permits");
  });

  test("somebody else's change to the same box is told, and can be taken", () => {
    proposalWith(TERMS);
    const { rerender } = render(editor());
    type("Late payment", "Mine.");
    type("Other terms", "Mine too.");
    proposalWith({ ...TERMS, suspend: "Theirs.", changes: "Theirs too." });
    rerender(editor());
    expect(box("Late payment")).toHaveValue("Mine.");
    expect(box("Changes to the work")).toHaveValue("Theirs too.");
    expect(
      card().getByText(/changed the terms too: Late payment\./),
    ).toBeInTheDocument();
    press("Drop mine and show theirs");
    expect(box("Late payment")).toHaveValue("Theirs.");
    expect(box("Other terms")).toHaveValue("Mine too.");
  });

  test("a box typed back to what it was does not undo a later change", () => {
    proposalWith(TERMS);
    const { rerender } = render(editor());
    type("Late payment", "Mine.");
    type("Late payment", TERMS.suspend);
    expect(hasUnsaved()).toBe(false);
    proposalWith({ ...TERMS, suspend: "Theirs." });
    rerender(editor());
    expect(box("Late payment")).toHaveValue("Theirs.");
    expect(hasUnsaved()).toBe(false);
  });

  test("own terms being typed stay when somebody else turns them off", () => {
    proposalWith({ ...TERMS, own: "Before." });
    const { rerender } = render(editor());
    type("Your terms", "Mine.");
    proposalWith(TERMS);
    rerender(editor());
    expect(box("Your terms")).toHaveValue("Mine.");
  });

  test("one from before terms were added shows the built-in wording", () => {
    proposalWith(undefined);
    render(editor());
    expect(box("Progress billing").value).not.toBe("");
    expect(hasUnsaved()).toBe(false);
  });

  test("an archived one reads as text", () => {
    proposalWith(TERMS, { archivedAt: DAY });
    render(editor());
    expect(card().getByText(TERMS.suspend)).toBeInTheDocument();
    expect(card().queryByRole("textbox")).toBeNull();
    expect(card().queryByRole("checkbox")).toBeNull();
  });

  test("a new milestone takes the shop's days to pay", () => {
    proposalWith(TERMS);
    render(editor());
    press("Add milestone");
    expect(box("Days to pay")).toHaveValue("21");
  });
});

describe("the settings for new proposals", () => {
  const settings = () => {
    h.stored["settings:getProposalDefaults"] = { terms: TERMS, daysToPay: 14 };
    return render(<ShopSettings token="t" />);
  };

  test("a save sends what changed, with what it was", async () => {
    settings();
    type("Days to pay", "30");
    type("Acceptance", "");
    press("Save settings");
    await waitFor(() => expect(h.sent).toHaveLength(1));
    expect(h.sent[0]).toEqual({
      token: "t",
      terms: { acceptance: "" },
      termsWere: { acceptance: TERMS.acceptance },
      daysToPay: 30,
      were: { daysToPay: 14 },
    });
  });

  test("who changed them, and when, is listed", () => {
    const at = Date.UTC(2027, 0, 8, 20, 30);
    h.stored["settings:proposalDefaultsHistory"] = {
      changes: [
        {
          _id: "a2",
          at,
          by: "Dana",
          terms: ["Late payment", "Own terms"],
          daysToPay: { from: 7, to: 10 },
        },
        { _id: "a1", at, by: null, terms: ["Other terms"], daysToPay: null },
      ],
      more: false,
    };
    settings();
    const [both, terms] = within(
      screen.getByRole("region", { name: "History" }),
    ).getAllByRole("listitem");
    expect(both).toHaveTextContent(
      /Default terms changed: Late payment and Own terms.*Days to pay 7 →to 10.*2:30 PM.*Dana/,
    );
    expect(terms).toHaveTextContent(
      /^Default terms changed: Other terms.*Unknown person$/,
    );
  });

  test("a phone shows three changes until the rest is asked for", () => {
    h.stored["settings:proposalDefaultsHistory"] = {
      changes: [14, 13, 12, 11].map((to) => ({
        _id: `a${to}`,
        at: DAY,
        by: "Dana",
        terms: [],
        daysToPay: { from: to - 1, to },
      })),
      more: false,
    };
    settings();
    const history = screen.getByRole("region", { name: "History" });
    expect(history).toHaveClass("adm-history-cut");
    press("Show all 4 changes");
    expect(history).not.toHaveClass("adm-history-cut");
    expect(within(history).getAllByRole("listitem")[3]).toHaveFocus();
  });

  test("days that can't be used are not saved, and the box takes the focus", () => {
    settings();
    type("Days to pay", "366");
    press("Save settings");
    expect(h.sent).toEqual([]);
    expect(box("Days to pay")).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Enter whole days, 0 to 365.",
    );
  });

  test("blank own terms are not saved", () => {
    settings();
    fireEvent.click(box("Write my own terms"));
    press("Save settings");
    expect(h.sent).toEqual([]);
    expect(box("Your terms")).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent(
      /^Write your own terms/,
    );
  });
});
