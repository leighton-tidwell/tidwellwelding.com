import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { RecordForms, RecordHeader, RootHeader } from "./archive";
import { Questions } from "./ask";
import { useUnsavedChanges } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  sent: [] as unknown[],
  failure: null as Error | null,
  /** What the archived record went with. */
  parent: null as object | string | null | undefined,
}));
vi.mock("convex/react", () => ({
  useQuery: () => h.parent,
  useMutation: () => async (args: unknown) => {
    if (h.failure) throw h.failure;
    h.sent.push(args);
  },
}));

beforeEach(() => {
  h.sent = [];
  h.failure = null;
  h.parent = null;
});
afterEach(cleanup);

const record = { kind: "quote" as const, id: "q1" as Id<"shopQuotes"> };
const header = (
  archived: boolean,
  canArchive = true,
  onDiscard?: () => void,
) => (
  <>
    <RecordHeader
      onOpenRoot={() => {}}
      token="t"
      record={record}
      noun="quote"
      title="TSWS-Q-1"
      archived={archived}
      canArchive={canArchive}
      onDiscard={onDiscard}
    />
    <RecordForms closed={archived}>
      <button type="button">Save quote</button>
    </RecordForms>
    <Questions />
  </>
);
const button = (name: string) => screen.queryByRole("button", { name });
const press = (name: string) => fireEvent.click(button(name) as HTMLElement);
const dialog = () => screen.getByRole("dialog");
const inDialog = (name: string) =>
  within(dialog()).getByRole("button", { name });
const fill = (label: RegExp, value: string) =>
  fireEvent.change(within(dialog()).getByLabelText(label), {
    target: { value },
  });

test("Archive asks why and puts a record away, and Restore on the same spot brings it back", async () => {
  const { rerender } = render(header(false));
  press("Archive");
  expect(dialog()).toHaveAccessibleName("Why are you archiving this quote?");
  expect(h.sent).toEqual([]);
  fill(/^Reason/, "duplicate");
  fireEvent.click(inDialog("Archive"));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(h.sent).toEqual([
    {
      token: "t",
      record,
      archived: true,
      reason: { kind: "duplicate", note: "" },
    },
  ]);

  rerender(header(true));
  expect(screen.getByText(/^This quote is archived/)).toHaveRole("status");
  expect(button("Save quote")).toBeDisabled();
  press("Restore");
  fill(/^Reason/, "They want it after all");
  fireEvent.click(inDialog("Restore"));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(h.sent.slice(1)).toEqual([
    {
      token: "t",
      record,
      archived: false,
      reason: "They want it after all",
    },
  ]);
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

test("someone who can't open its job reads who to ask, with no Restore", () => {
  h.parent = "hidden";
  render(header(true));
  expect(screen.getByRole("status")).toHaveTextContent(
    /Ask someone who can open its job/,
  );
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

test("restoring keeps what was typed, so it asks only why", () => {
  render(header(true));
  const form = renderHook(() => useUnsavedChanges());
  form.result.current.markEdited();
  fireEvent.click(button("Restore") as HTMLElement);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(dialog()).toHaveAccessibleName("Why are you restoring this quote?");
});

test("the notice says so too when someone else restores it", () => {
  const { rerender } = render(header(true));
  rerender(header(false));
  expect(screen.getByText("This quote is restored.")).toHaveRole("status");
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
  press("Archive");
  press("Archive without saving");
  fill(/^Reason/, "test");
  fireEvent.click(inDialog("Archive"));
  await screen.findByRole("alert");
  expect(onDiscard).not.toHaveBeenCalled();

  h.failure = null;
  fireEvent.click(inDialog("Archive"));
  await vi.waitFor(() => expect(onDiscard).toHaveBeenCalledOnce());
  expect(h.sent).toHaveLength(1);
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

test("one that was refused says so by the reason, and keeps what was typed", async () => {
  h.failure = new Error("offline");
  render(header(false));
  press("Archive");
  fill(/^Reason/, "other");
  fill(/^Note/, "The shop closed");
  fireEvent.click(inDialog("Archive"));
  expect(await within(dialog()).findByRole("alert")).toHaveTextContent(
    "The quote was not archived. Try again.",
  );
  expect(within(dialog()).getByLabelText(/^Note/)).toHaveValue(
    "The shop closed",
  );
});

test("archiving needs a reason picked, and Other needs a note", async () => {
  render(header(false));
  press("Archive");
  fireEvent.click(inDialog("Archive"));
  expect(within(dialog()).getByLabelText(/^Reason/)).toHaveFocus();
  expect(within(dialog()).getByText("Pick a reason.")).toBeVisible();
  fill(/^Reason/, "other");
  fireEvent.click(inDialog("Archive"));
  expect(within(dialog()).getByLabelText(/^Note/)).toHaveFocus();
  expect(h.sent).toEqual([]);
});

test("Cancel archives nothing, and gives the focus back to the button", () => {
  render(header(false));
  button("Archive")?.focus();
  press("Archive");
  fireEvent.click(inDialog("Cancel"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("Archive")).toHaveFocus();
  expect(h.sent).toEqual([]);
});

test("asking why ends when somebody else archives it first, or the record is left", () => {
  const { rerender } = render(header(false));
  press("Archive");
  rerender(header(true));
  expect(screen.queryByRole("dialog")).toBeNull();
  press("Restore");
  expect(dialog()).toBeInTheDocument();
  rerender(<Questions />);
  expect(screen.queryByRole("dialog")).toBeNull();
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

test.each([
  [
    true,
    /It was archived with the job TSWS-J-1\. Restore the job, and this comes back too\./,
  ],
  [
    false,
    /It is on the job TSWS-J-1, which is archived\. Restore the job first\./,
  ],
])(
  "a record under an archived job points there and has no Restore (together: %s)",
  (together, words) => {
    h.parent = {
      root: { kind: "job", id: "j1" },
      label: "TSWS-J-1",
      together,
    };
    render(header(true));
    expect(screen.getByRole("status")).toHaveTextContent(words);
    expect(screen.getByRole("link", { name: "TSWS-J-1" })).toBeVisible();
    expect(button("Restore")).toBeNull();
  },
);

test("Restore waits until it is known whether the record can come back by itself", () => {
  h.parent = undefined;
  const { rerender } = render(header(true));
  expect(button("Restore")).toBeNull();
  h.parent = null;
  rerender(header(true));
  expect(button("Restore")).toBeVisible();
});

const jobHeader = (archived: boolean, onArchive = vi.fn()) => (
  <RootHeader
    token="t"
    root={{ kind: "job", id: "j1" as Id<"jobs"> }}
    title="Dock rail"
    archived={archived}
    canArchive
    archivedNote="It is off the lists."
    onArchive={onArchive}
    onOpenRoot={() => {}}
  />
);

test("a job's button only opens the list of what goes with it", () => {
  const onArchive = vi.fn();
  render(jobHeader(false, onArchive));
  press("Archive");
  expect(onArchive).toHaveBeenCalledOnce();
  expect(h.sent).toEqual([]);
});

test("a job archived with its customer is restored there", () => {
  h.parent = {
    root: { kind: "customer", id: "c1" },
    label: "Example Mill",
    together: true,
  };
  render(jobHeader(true));
  expect(button("Restore")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent(
    "It was archived with the customer Example Mill.",
  );
});
