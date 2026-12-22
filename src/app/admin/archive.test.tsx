import {
  act,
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
const header = (
  archived: boolean,
  canArchive = true,
  onDiscard?: () => void,
  answers?: string,
) => (
  <>
    <RecordHeader
      token="t"
      record={record}
      noun="quote"
      title="TSWS-Q-1"
      archived={archived}
      canArchive={canArchive}
      onDiscard={onDiscard}
      answers={answers}
    />
    <RecordForms closed={archived}>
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
  await vi.waitFor(() =>
    expect(button("Restore")).toHaveAttribute("aria-busy", "false"),
  );
  rerender(header(false));
  expect(screen.getByText("This quote is restored.")).toHaveRole("status");
});

test("the notice tells each person how to get an archived record back", () => {
  render(header(true));
  expect(screen.getByRole("status")).toHaveTextContent(/PDF, press Restore/);
  cleanup();
  render(header(true, false));
  expect(screen.getByRole("status")).toHaveTextContent(/Ask someone who can/);
  expect(button("Restore")).toBeNull();
});

test("the notice takes the focus when someone else archives what you are in", () => {
  const { rerender } = render(header(false));
  const save = button("Save quote") as HTMLElement;
  save.focus();
  // A browser drops the focus of a box that turns into text.
  save.blur();
  rerender(header(true));
  expect(screen.getByText(/^This quote is archived/)).toHaveFocus();
});

test("restoring keeps what was typed, so it does not ask about it", () => {
  render(header(true));
  const form = renderHook(() => useUnsavedChanges());
  form.result.current.markEdited();
  fireEvent.click(button("Restore") as HTMLElement);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(h.sent).toEqual([{ token: "t", record, archived: false }]);
});

test("the notice says so too when someone else restores it", () => {
  const { rerender } = render(header(true));
  rerender(header(false));
  expect(screen.getByText("This quote is restored.")).toHaveRole("status");
});

test("a new status takes away why it could not be archived", async () => {
  h.failure = new Error("offline");
  const { rerender } = render(header(false, true, undefined, "sent"));
  fireEvent.click(button("Archive") as HTMLElement);
  await screen.findByRole("alert");
  rerender(header(false, true, undefined, "draft"));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the button does not turn round under someone's focus", () => {
  const { rerender } = render(header(false));
  button("Archive")?.focus();
  rerender(header(true));
  expect(button("Restore")).not.toHaveFocus();
  expect(screen.getByText(/^This quote is archived/)).toHaveFocus();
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

test("archiving without saving drops the typing, but not when it failed", async () => {
  const onDiscard = vi.fn();
  h.failure = new Error("offline");
  render(header(false, true, onDiscard));
  const form = renderHook(() => useUnsavedChanges());
  form.result.current.markEdited();
  const archive = () => {
    fireEvent.click(button("Archive") as HTMLElement);
    fireEvent.click(button("Archive without saving") as HTMLElement);
  };
  archive();
  await screen.findByRole("alert");
  expect(onDiscard).not.toHaveBeenCalled();

  h.failure = null;
  archive();
  await vi.waitFor(() => expect(onDiscard).toHaveBeenCalledOnce());
  expect(h.sent).toEqual([{ token: "t", record, archived: true }]);
});

test("archiving while a save runs does not call its changes unsaved", async () => {
  render(header(false));
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  act(() => void form.result.current.sendEdits(() => new Promise(() => {})));
  fireEvent.click(button("Archive") as HTMLElement);
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /^Changes to this quote are still being sent/,
  );
  fireEvent.click(button("Stay here") as HTMLElement);

  act(() => form.result.current.markEdited());
  fireEvent.click(button("Archive") as HTMLElement);
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /^Some changes to this quote are not saved/,
  );
});

test("the question about archiving goes when somebody else archives it, and the notice gets the focus", () => {
  const { rerender } = render(header(false));
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  (button("Archive") as HTMLElement).focus();
  fireEvent.click(button("Archive") as HTMLElement);
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  rerender(header(true));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByText(/^This quote is archived/)).toHaveFocus();
});

test("one that failed says so", async () => {
  h.failure = new Error("offline");
  render(header(false));
  fireEvent.click(button("Archive") as HTMLElement);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The quote was not archived. Try again.",
  );
});

test("the notice says where unsaved typing went when someone else archives it", () => {
  const { rerender } = render(header(false));
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  rerender(header(true));
  expect(screen.getByText(/^This quote is archived/)).toHaveTextContent(
    /What you typed is not saved, .* it comes back/,
  );
  form.unmount();
  rerender(header(true));
  expect(screen.queryByText(/What you typed/)).toBeNull();
});

test("the notice takes the focus from a button that archiving turns off", () => {
  const page = (archived: boolean) => (
    <>
      {header(archived)}
      <RecordForms closed={archived}>
        <button type="button">Save it</button>
      </RecordForms>
    </>
  );
  const { rerender } = render(page(false));
  screen.getByRole("button", { name: "Save it" }).focus();
  rerender(page(true));
  expect(screen.getByText(/^This quote is archived/)).toHaveFocus();
});
