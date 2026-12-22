import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { ask, Questions } from "./ask";
import { type View, viewIn } from "./links";
import {
  hasUnsaved,
  leaveSafely,
  signOutSafely,
  startSession,
  trackPunch,
  useUnsavedChanges,
} from "./unsaved-changes";
import { useScreens } from "./use-screens";
import { useWork } from "./use-work";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const answer = (name: "Keep editing" | "Leave without saving") =>
  fireEvent.click(screen.getByRole("button", { name }));

test("a double click does the work once, and a failed try can be repeated", async () => {
  const { result } = renderHook(() => useWork());
  let fail = (_: Error) => {};
  const work = vi.fn(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  // Both land before React has drawn anything, as a real double click does.
  let first: Promise<boolean> | undefined;
  await act(async () => {
    first = result.current.run(work, "Not saved.");
    expect(await result.current.run(work, "Not saved.")).toBe(false);
  });
  expect(work).toHaveBeenCalledTimes(1);
  expect(result.current.busy).toBe(true);

  await act(async () => {
    fail(new Error("socket closed"));
    expect(await first).toBe(false);
  });
  expect(result.current).toMatchObject({ busy: false, error: "Not saved." });
  await act(async () => {
    expect(await result.current.run(async () => {}, "Not saved.")).toBe(true);
  });
  expect(result.current.error).toBe("");
});

test("text typed while a save runs still counts as not saved", () => {
  const { result, unmount } = renderHook(() => useUnsavedChanges());
  expect(hasUnsaved()).toBe(false);

  act(() => result.current.markEdited());
  const finishFirst = result.current.startSave();
  act(() => result.current.markEdited());
  act(() => finishFirst());
  expect(result.current.saved).toBe(false);
  expect(hasUnsaved()).toBe(true);

  const finishSecond = result.current.startSave();
  act(() => finishSecond());
  expect(result.current.saved).toBe(true);
  expect(hasUnsaved()).toBe(false);

  act(() => result.current.markEdited());
  unmount();
  expect(hasUnsaved()).toBe(false);
});

test("saving one form does not forget the edits in the other", () => {
  const details = renderHook(() => useUnsavedChanges());
  const contact = renderHook(() => useUnsavedChanges());
  act(() => details.result.current.markEdited());
  act(() => contact.result.current.markEdited());
  act(() => contact.result.current.startSave()());
  contact.unmount();
  expect(hasUnsaved()).toBe(true);
});

test("Back goes to the last screen, unless there are edits to keep", async () => {
  render(<Questions />);
  const { result } = renderHook(() => useScreens("me"));
  const form = renderHook(() => useUnsavedChanges());
  const shows = (view: object) =>
    waitFor(() => expect(result.current.view).toEqual(view));
  const job: View = { name: "job", id: "j1" as Id<"jobs"> };

  act(() => result.current.go({ name: "jobs" }));
  act(() => result.current.go({ name: "customers" }));
  act(() => result.current.go(job));
  window.history.back();
  await shows({ name: "customers" });
  act(() => result.current.go(job));

  act(() => form.result.current.markEdited());
  act(() => result.current.go({ name: "people" }));
  answer("Keep editing");
  window.history.back();
  await screen.findByRole("alertdialog");
  answer("Keep editing");
  await waitFor(() => expect(viewIn(window.location.search)).toEqual(job));
  expect(result.current.view).toEqual(job);

  // Asking twice for the same thing still leaves one question to answer.
  window.history.back();
  await screen.findByRole("alertdialog");
  act(() => result.current.go({ name: "people" }));
  answer("Keep editing");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(viewIn(window.location.search)).toEqual(job));

  window.history.back();
  await screen.findByRole("alertdialog");
  answer("Leave without saving");
  await shows({ name: "customers" });
  expect(viewIn(window.location.search)).toEqual({ name: "customers" });

  // One yes is for one move: edits made after it are asked about again.
  act(() => form.result.current.markEdited());
  window.history.back();
  await screen.findByRole("alertdialog");
  answer("Keep editing");
  expect(result.current.view).toEqual({ name: "customers" });
});

test("staying after Back or Forward leaves the history as it was", async () => {
  render(<Questions />);
  const { result } = renderHook(() => useScreens("me"));
  const form = renderHook(() => useUnsavedChanges());
  const at = (view: object) =>
    waitFor(() => expect(viewIn(window.location.search)).toEqual(view));
  const job: View = { name: "job", id: "j1" as Id<"jobs"> };
  act(() => result.current.go({ name: "jobs" }));
  act(() => result.current.go(job));
  act(() => result.current.go({ name: "invoices" }));
  window.history.back();
  await waitFor(() => expect(result.current.view).toEqual(job));
  act(() => form.result.current.markEdited());

  // Forward asks each time, so the entry ahead is still there.
  for (const _ of [1, 2]) {
    window.history.forward();
    await screen.findByRole("alertdialog");
    answer("Keep editing");
    await at(job);
    expect(result.current.view).toEqual(job);
  }
  window.history.back();
  await screen.findByRole("alertdialog");
  answer("Leave without saving");
  await waitFor(() => expect(result.current.view).toEqual({ name: "jobs" }));
  await at({ name: "jobs" });
});

test("Back, then Forward to the same screen, takes the question away", async () => {
  render(<Questions />);
  const { result } = renderHook(() => useScreens("me"));
  const form = renderHook(() => useUnsavedChanges());
  const job: View = { name: "job", id: "j1" as Id<"jobs"> };
  act(() => result.current.go({ name: "jobs" }));
  act(() => result.current.go(job));
  act(() => form.result.current.markEdited());

  for (const _ of [1, 2]) {
    window.history.back();
    await screen.findByRole("alertdialog");
    window.history.forward();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(viewIn(window.location.search)).toEqual(job);
    expect(result.current.view).toEqual(job);
  }
});

test("asking again just after an answer still shows the question", async () => {
  render(<Questions />);
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  const leave = vi.fn();
  // The dialog's close event comes after the second question is asked.
  const closeEvent = () =>
    act(() => new Promise((resolve) => setTimeout(resolve, 5)));

  act(() => leaveSafely(leave));
  answer("Keep editing");
  act(() => leaveSafely(leave));
  await closeEvent();
  const dialog = screen.getByRole<HTMLDialogElement>("alertdialog");
  expect(dialog).toHaveProperty("open", true);

  // Escape closes the dialog without a button.
  act(() => {
    dialog.close();
    leaveSafely(leave);
  });
  await closeEvent();
  expect(screen.getByRole("alertdialog")).toHaveProperty("open", true);
  act(() => dialog.close());
  await closeEvent();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(leave).not.toHaveBeenCalled();
});

test("a question goes away once the save it warned about is done", () => {
  render(<Questions />);
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  const finish = form.result.current.startSave();
  const leave = vi.fn();
  const stay = vi.fn();
  act(() => leaveSafely(leave, { stay }));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  act(() => finish());
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(leave).not.toHaveBeenCalled();
  expect(stay).toHaveBeenCalledTimes(1);
});

test("a question puts the focus on the answer that loses nothing", () => {
  render(<Questions />);
  act(() => ask({ text: "Leave?", yes: "Leave", no: "Keep editing" }));
  expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  answer("Keep editing");
});

test("a notice takes the focus on its words, so a stray Enter can't close it", () => {
  render(<Questions />);
  act(() => ask({ text: "It was not saved.", yes: "OK" }));
  expect(screen.getByText("It was not saved.")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("a new session drops the questions and keeps the notices, in general words", () => {
  render(<Questions />);
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  const leave = vi.fn();
  act(() => leaveSafely(leave));
  act(() =>
    ask({ text: "Yours failed.", yes: "OK", afterwards: "One failed." }),
  );
  act(() => startSession());
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName("One failed.");
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(leave).not.toHaveBeenCalled();
});

test("Sign out asks about a punch and then about edits, and leaves after both", async () => {
  render(<Questions />);
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  let saved = () => {};
  const punch = trackPunch(
    () =>
      new Promise<void>((resolve) => {
        saved = resolve;
      }),
  );
  const leave = vi.fn();
  act(() => signOutSafely(leave));
  fireEvent.click(screen.getByRole("button", { name: "Sign out anyway" }));
  expect(leave).not.toHaveBeenCalled();
  answer("Leave without saving");
  expect(leave).toHaveBeenCalledTimes(1);
  saved();
  await punch;
});

test("the focus goes back to the button after two questions in a row", async () => {
  render(
    <>
      <button type="button">Sign out</button>
      <Questions />
    </>,
  );
  const button = screen.getByRole("button", { name: "Sign out" });
  button.focus();
  const second = () => ask({ text: "Second?", yes: "Yes", no: "No" });
  act(() => ask({ text: "First?", yes: "Go on", no: "Stay", onYes: second }));
  fireEvent.click(screen.getByRole("button", { name: "Go on" }));
  fireEvent.click(await screen.findByRole("button", { name: "No" }));
  await waitFor(() => expect(button).toHaveFocus());
});

test("a question about a form goes away when the form closes", async () => {
  render(<Questions />);
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  act(() => leaveSafely(() => {}));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  form.unmount();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test("a reload keeps the screen, but only for the person who opened it", () => {
  const open = (viewer: string) => renderHook(() => useScreens(viewer)).result;
  const first = open("owner");
  act(() => first.current.go({ name: "quotes" }));

  expect(open("owner").current.view).toEqual({ name: "quotes" });
  const next = open("manager");
  expect(next.current.view).toBeNull();
  act(() => {
    window.dispatchEvent(
      new PopStateEvent("popstate", { state: window.history.state }),
    );
  });
  expect(next.current.view).toBeNull();
});
