import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { RecordHistory } from "./record-history";

const h = vi.hoisted(() => ({ history: {} as object }));
vi.mock("convex/react", () => ({ useQuery: () => h.history }));
afterEach(cleanup);

const at = Date.UTC(2027, 0, 8, 18);
const show = (rows: object[], more = false) => {
  h.history = { rows, more };
  render(
    <RecordHistory
      token="t"
      record={{ kind: "invoice", id: "i1" as Id<"invoices"> }}
    />,
  );
};
const lines = () =>
  within(screen.getByRole("region", { name: "History" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent);

test("each line says what changed, why, when and who", () => {
  show([
    {
      _id: "h3",
      at,
      by: "Rae Holt",
      change: { kind: "archived" },
      reason: { kind: "other", note: "The shop closed" },
    },
    {
      _id: "h2",
      at,
      by: "Rae Holt",
      change: { kind: "payments", fromCents: 50000, toCents: 20050 },
      reason: "The check bounced",
    },
    {
      _id: "h1",
      at,
      by: null,
      change: { kind: "status", from: "draft", to: "sent" },
      reason: null,
    },
  ]);
  expect(lines()).toEqual([
    expect.stringMatching(
      /^Archived.*Reason: The shop closed.*Jan 8, 2027.*Rae Holt$/,
    ),
    expect.stringMatching(
      /^Amount paid \$500\.00.*to \$200\.50.*Reason: The check bounced/,
    ),
    expect.stringMatching(/^Draft.*to Sent.*Unknown person$/),
  ]);
  expect(lines()[2]).not.toMatch(/Reason/);
});

test("a sent price or its terms, and what an invoice was made from, in words", () => {
  const changes: object[] = [
    { kind: "price", fromCents: 100000, toCents: 95050 },
    { kind: "lines" },
    { kind: "discountTax" },
    { kind: "milestones", which: [] },
    { kind: "milestones", which: ["Deposit", "Final"] },
    { kind: "milestones", which: ["A", "B", "C", "D", "E"] },
    { kind: "terms", which: ["Acceptance"] },
    { kind: "created" },
    { kind: "created", from: "quote" },
    { kind: "created", from: "milestone" },
    { kind: "created", from: "slip" },
  ];
  show(
    changes.map((change, i) => ({
      _id: `h${i}`,
      at,
      by: "Rae Holt",
      change,
      reason: null,
    })),
  );
  expect(lines()).toEqual(
    [
      /^Total \$1,000\.00.*to \$950\.50/,
      /^Lines changedJan/,
      /^Discount or tax changedJan/,
      /^Milestones changedJan/,
      /^Milestones changed: Deposit and FinalJan/,
      /^Milestones changed: A, B, C, and 2 moreJan/,
      /^Terms changed: AcceptanceJan/,
      /^CreatedJan/,
      /^Created from a quoteJan/,
      /^Created from a proposal milestoneJan/,
      /^Created from a packing slipJan/,
    ].map((words) => expect.stringMatching(words)),
  );
});

test("there is no card before anything changed", () => {
  show([]);
  expect(screen.queryByRole("region")).toBeNull();
});

test("the button for the rest shows them, and moves the focus to the first of them", () => {
  const rows = ["h1", "h2", "h3", "h4", "h5"].map((_id) => ({
    _id,
    at,
    by: _id,
    change: { kind: "restored" },
    reason: null,
  }));
  show(rows);
  fireEvent.click(screen.getByRole("button", { name: "Show all 5 changes" }));
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getAllByRole("listitem")[3]).toHaveFocus();
  cleanup();
  show(rows.slice(0, 3));
  expect(screen.queryByRole("button")).toBeNull();
});

test("it says when older changes are left out", () => {
  show(
    [
      {
        _id: "h1",
        at,
        by: "Rae Holt",
        change: { kind: "restored" },
        reason: "x",
      },
    ],
    true,
  );
  expect(screen.getByText("Only the newest changes are shown.")).toBeVisible();
});

test("a record that went with its customer says so, and hides a name the reader may not see", () => {
  const went = (label: string | null) => ({
    _id: `h${label}`,
    at,
    by: "Rae Holt",
    change: { kind: "archived" },
    with: { kind: "customer", label },
    reason: null,
  });
  show([went("Example Mill"), went(null)]);
  expect(lines()[0]).toMatch(/^Archived with customer Example Mill/);
  expect(lines()[1]).toMatch(/^Archived with its customer/);
});
