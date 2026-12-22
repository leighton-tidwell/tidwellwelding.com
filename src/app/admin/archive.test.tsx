import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { RecordForms, RecordHeader } from "./archive";
import { Questions } from "./ask";
import { useUnsavedChanges } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  sent: [] as unknown[],
  failure: null as Error | null,
}));
vi.mock("convex/react", () => ({
  useMutation: () => async (args: unknown) => {
    if (h.failure) throw h.failure;
    h.sent.push(args);
  },
}));

beforeEach(() => {
  h.sent = [];
  h.failure = null;
});
afterEach(cleanup);

const record = { kind: "quote" as const, id: "q1" as Id<"shopQuotes"> };
const header = (archived: boolean, canArchive = true) => (
  <>
    <RecordHeader
      token="t"
      record={record}
      noun="quote"
      title="TSWS-Q-1"
      archived={archived}
      canArchive={canArchive}
    />
    <RecordForms archived={archived}>
      <button type="button">Save quote</button>
    </RecordForms>
    <Questions />
  </>
);
const button = (name: string) => screen.queryByRole("button", { name });

test("Archive puts a record away, and Restore on the same spot brings it back", async () => {
  const { rerender } = render(header(false));
  fireEvent.click(button("Archive") as HTMLElement);
  expect(h.sent).toEqual([{ token: "t", record, archived: true }]);
  await vi.waitFor(() =>
    expect(button("Archive")).toHaveAttribute("aria-busy", "false"),
  );

  rerender(header(true));
  expect(screen.getByText(/^This quote is archived/)).toHaveRole("status");
  expect(button("Save quote")).toBeDisabled();
  fireEvent.click(button("Restore") as HTMLElement);
  expect(h.sent).toHaveLength(2);
  expect(h.sent[1]).toEqual({ token: "t", record, archived: false });
});

test("someone who may not change the record is not offered it", () => {
  render(header(false, false));
  expect(button("Archive")).toBeNull();
});

test("typing that is not saved is not lost to Archive", () => {
  render(header(false));
  const form = renderHook(() => useUnsavedChanges());
  form.result.current.markEdited();
  fireEvent.click(button("Archive") as HTMLElement);
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(/not saved/);
  expect(h.sent).toEqual([]);
});

test("one that failed says so", async () => {
  h.failure = new Error("offline");
  render(header(false));
  fireEvent.click(button("Archive") as HTMLElement);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The quote was not archived. Try again.",
  );
});
