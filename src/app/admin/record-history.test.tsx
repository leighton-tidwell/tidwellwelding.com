import { cleanup, render, screen, within } from "@testing-library/react";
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
      /^Archived.*Reason: Other\. The shop closed.*Jan 8, 2027.*Rae Holt$/,
    ),
    expect.stringMatching(
      /^Amount paid \$500\.00.*to \$200\.50.*Reason: The check bounced/,
    ),
    expect.stringMatching(/^Draft.*to Sent.*Unknown person$/),
  ]);
  expect(lines()[2]).not.toMatch(/Reason/);
});

test("it says when nothing changed, and when older changes are left out", () => {
  show([]);
  expect(screen.getByText("No changes yet.")).toBeVisible();
  cleanup();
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
