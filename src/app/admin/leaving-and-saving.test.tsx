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
  trackUpload,
  useUnsavedChanges,
} from "./unsaved-changes";
import { listsBefore, useScreens } from "./use-screens";
import { useWork } from "./use-work";

afterEach(() => {
  cleanup();
  startSession();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A save that waits to be told how it ends. */
function pendingSave() {
  let done = (_: boolean) => {};
  const answered = new Promise<boolean>((resolve) => {
    done = resolve;
  });
  return {
    save: () => answered,
    end: (ok: boolean) => act(async () => done(ok)),
  };
}

const answer = (
  name:
    | "Keep editing"
    | "Leave without saving"
    | "Leave anyway"
    | "Stay here"
    | "Sign out anyway",
) => fireEvent.click(screen.getByRole("button", { name }));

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

test("text typed while a save runs still counts as not saved", async () => {
  const { result, unmount } = renderHook(() => useUnsavedChanges());
  expect(hasUnsaved()).toBe(false);

  act(() => result.current.markEdited());
  const first = pendingSave();
  act(() => void result.current.sendEdits(first.save));
  act(() => result.current.markEdited());
  await first.end(true);
  expect(result.current.saved).toBe(false);
  expect(hasUnsaved()).toBe(true);

  await act(() => result.current.sendEdits(async () => false));
  expect(result.current.saved).toBe(false);

  await act(() => result.current.sendEdits(async () => {}));
  expect(result.current.saved).toBe(true);
  expect(hasUnsaved()).toBe(false);

  act(() => result.current.markEdited());
  unmount();
  expect(hasUnsaved()).toBe(false);
});

test("saving one form does not forget the edits in the other", async () => {
  const details = renderHook(() => useUnsavedChanges());
  const contact = renderHook(() => useUnsavedChanges());
  act(() => details.result.current.markEdited());
  act(() => contact.result.current.markEdited());
  await act(() => contact.result.current.sendEdits(async () => {}));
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

test("a question goes away once the save it warned about is done", async () => {
  render(<Questions />);
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  const sent = pendingSave();
  act(() => void form.result.current.sendEdits(sent.save));
  const leave = vi.fn();
  const stay = vi.fn();
  act(() => leaveSafely(leave, { stay }));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  await sent.end(true);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(leave).not.toHaveBeenCalled();
  expect(stay).toHaveBeenCalledTimes(1);
});

test("leaving while a save runs says so, and asks anew once it failed", async () => {
  render(<Questions />);
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  const sent = pendingSave();
  act(() => void form.result.current.sendEdits(sent.save));
  const leave = vi.fn();
  act(() => leaveSafely(leave));
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /still being sent/,
  );
  answer("Stay here");

  act(() => leaveSafely(leave));
  await sent.end(false);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  act(() => leaveSafely(leave));
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(/not saved/);
  answer("Leave without saving");
  expect(leave).toHaveBeenCalledTimes(1);
});

test("leaving during an upload says it stops, and the question goes once it is done", async () => {
  render(<Questions />);
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  const { save, end } = pendingSave();
  const sent = trackUpload(save);
  const leave = vi.fn();
  act(() => leaveSafely(leave));
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /still uploading.*the upload is cancelled and nothing is saved/,
  );
  await end(true);
  await sent;
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(leave).not.toHaveBeenCalled();
});

test("typing on while a save runs says that only some of it is on its way", () => {
  render(<Questions />);
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  act(() => void form.result.current.sendEdits(pendingSave().save));
  act(() => form.result.current.markEdited());
  act(() => leaveSafely(() => {}));
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /^Some of your changes are not saved, and others are still being sent/,
  );
  answer("Stay here");
});

test("undoing the typing leaves nothing to ask about, except while a save runs", async () => {
  const { result, rerender } = renderHook(
    ({ text }) => useUnsavedChanges({ same: text.trim() === "" }),
    { initialProps: { text: "" } },
  );
  const type = (text: string) => {
    act(() => result.current.markEdited());
    rerender({ text });
  };
  type("a");
  expect(hasUnsaved()).toBe(true);
  type(" ");
  expect(hasUnsaved()).toBe(false);
  expect(result.current.saved).toBe(true);

  type("b");
  const sent = pendingSave();
  act(() => void result.current.sendEdits(sent.save));
  type("");
  expect(hasUnsaved()).toBe(true);
  await sent.end(false);
  expect(hasUnsaved()).toBe(false);
});

test("a save that ends after they left does not pull them to its record", () => {
  window.history.replaceState(null, "", "/admin?screen=jobs");
  const { result, unmount } = renderHook(() => useScreens("me"));
  const openRecord = result.current.go;
  act(() => result.current.go({ name: "customers" }));
  act(() => openRecord({ name: "job", id: "j1" as Id<"jobs"> }));
  expect(result.current.view).toEqual({ name: "customers" });
  expect(viewIn(window.location.search)).toEqual({ name: "customers" });

  const lateAgain = result.current.go;
  unmount();
  lateAgain({ name: "people" });
  expect(viewIn(window.location.search)).toEqual({ name: "customers" });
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

/** A form with something typed in it, and its save on its way. */
function formBeingSaved() {
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  const { save, end } = pendingSave();
  act(() => void form.result.current.sendEdits(save));
  return { ...form, end };
}

test("Sign out waits for every save, and one that failed stops it for good", async () => {
  render(<Questions />);
  const leave = vi.fn();
  const [one, two] = [formBeingSaved(), formBeingSaved()];
  act(() => signOutSafely(leave));
  await one.end(true);
  expect(leave).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /^Your changes are still being sent/,
  );
  await two.end(true);
  expect(leave).toHaveBeenCalledTimes(1);

  const [bad, good] = [formBeingSaved(), formBeingSaved()];
  act(() => signOutSafely(leave));
  await bad.end(false);
  await good.end(true);
  // Even when what failed is saved after all.
  await act(() => bad.result.current.sendEdits(async () => {}));
  expect(hasUnsaved()).toBe(false);
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    "Some of your changes were not saved. Sign out anyway?",
  );
  expect(leave).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
});

test("a punch that fails after they agreed to leave it is told before they go", async () => {
  render(<Questions />);
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  let fail = (_: Error) => {};
  const punch = trackPunch(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  const leave = vi.fn();
  act(() => signOutSafely(leave));
  fireEvent.click(screen.getByRole("button", { name: "Sign out anyway" }));
  await act(async () => {
    fail(new Error("offline"));
    await punch.catch(() => {});
  });
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /^Your time clock change was not saved/,
  );
  fireEvent.click(screen.getByRole("button", { name: "Sign out anyway" }));
  expect(leave).not.toHaveBeenCalled();
  answer("Leave without saving");
  expect(leave).toHaveBeenCalledTimes(1);
});

test("Sign out asks about text that the save did not have", async () => {
  render(<Questions />);
  const leave = vi.fn();
  const form = formBeingSaved();
  act(() => signOutSafely(leave));
  act(() => form.result.current.markEdited());
  await form.end(true);
  expect(leave).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    "Some of your changes were not saved. Sign out anyway?",
  );
  expect(screen.getByRole("button", { name: "Stay signed in" })).toHaveFocus();
  answer("Sign out anyway");
  expect(leave).toHaveBeenCalledTimes(1);
});

test("Sign out does not finish over text that went with its form", async () => {
  render(<Questions />);
  const leave = vi.fn();
  const saving = formBeingSaved();
  const other = renderHook(() => useUnsavedChanges());
  act(() => other.result.current.markEdited());
  act(() => signOutSafely(leave));
  other.unmount();
  await saving.end(true);
  expect(leave).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /^Some of your changes were not saved/,
  );
  fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
});

test("no save starts while Sign out waits, nor as it finishes", async () => {
  render(<Questions />);
  const other = renderHook(() => useWork());
  const work = vi.fn(async () => {});
  const start = () => other.result.current.run(work, "Not saved.");
  const form = formBeingSaved();
  const leave = vi.fn();
  act(() => signOutSafely(leave));
  await act(async () => expect(await start()).toBe(false));
  expect(other.result.current.error).toBe("Not saved.");

  await act(async () => {
    void form.end(true);
    // At every turn a click or a timer could get.
    for (let turn = 0; turn < 50 && !leave.mock.calls.length; turn++) {
      void start();
      await Promise.resolve();
    }
  });
  expect(leave).toHaveBeenCalledTimes(1);
  expect(work).not.toHaveBeenCalled();
});

test("a step that has to ask first does not run while Sign out waits", async () => {
  render(<Questions />);
  const form = formBeingSaved();
  const [signOut, openInvoice, stay] = [vi.fn(), vi.fn(), vi.fn()];
  act(() => signOutSafely(signOut));
  act(() => form.result.current.markEdited());
  act(() => leaveSafely(openInvoice, { stay }));
  expect(stay).toHaveBeenCalledTimes(1);
  await form.end(true);
  answer("Sign out anyway");
  expect(signOut).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(openInvoice).not.toHaveBeenCalled();
});

test("Sign out names the worst of several failures, and asks once", async () => {
  render(<Questions />);
  const button = renderHook(() => useWork());
  const status = renderHook(() => useUnsavedChanges());
  const page = renderHook(() => useUnsavedChanges());
  act(() => page.result.current.markEdited());
  const [form, first, second] = [
    formBeingSaved(),
    pendingSave(),
    pendingSave(),
  ];
  act(
    () =>
      void button.result.current.run(async () => {
        // A step in a step, as a new status with its reason is.
        await status.result.current.sendEdits(async () => {
          await page.result.current.sendEdits(first.save);
          if (!(await second.save())) throw new Error("offline");
        });
      }, "Not done."),
  );
  const leave = vi.fn();
  act(() => signOutSafely(leave));
  // Its save goes on, and can still fail.
  form.unmount();
  await first.end(true);
  for (const { end } of [second, form]) {
    await end(false);
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      /^Some of your changes were not saved/,
    );
  }
  fireEvent.click(screen.getByRole("button", { name: "Sign out anyway" }));
  expect(leave).toHaveBeenCalledTimes(1);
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

test("the router hears of Back once the screen has changed, and not while it asks", () => {
  render(<Questions />);
  // Next adds its listener before the console opens.
  const heard: (string | undefined)[] = [];
  const router = () => heard.push(opened.result.current.view?.name);
  window.addEventListener("popstate", router);
  const opened = renderHook(() => useScreens("owner"));
  act(() => opened.result.current.go({ name: "quotes" }));
  const back = () => {
    const state = { adminViewer: "owner", adminAt: 0 };
    window.history.replaceState(state, "", "/admin?screen=jobs");
    window.dispatchEvent(new PopStateEvent("popstate", { state }));
  };

  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  act(back);
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(heard).toEqual([]);

  form.unmount();
  // Not in `act`, which would hold the screen until it ends.
  back();
  expect(heard).toEqual(["jobs"]);
  window.removeEventListener("popstate", router);
});

test("leaving during a save of typing already undone says it is still being sent", () => {
  render(<Questions />);
  const { result, rerender } = renderHook(
    ({ same }) => useUnsavedChanges({ same }),
    { initialProps: { same: false } },
  );
  act(() => result.current.markEdited());
  rerender({ same: true });
  act(() => void result.current.sendEdits(pendingSave().save));
  act(() => leaveSafely(() => {}));
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    /still being sent/,
  );
});

test("the address follows a search at every key, and a long burst once it pauses", () => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/admin?view=resources");
  const { result } = renderHook(() => useScreens("me"));
  const written = vi.spyOn(window.history, "replaceState");
  const type = (q: string) =>
    act(() =>
      result.current.settle({ name: "resources", q }, { typing: true }),
    );
  for (const q of ["w", "we", "weld"]) {
    type(q);
    expect(viewIn(window.location.search)).toEqual({ name: "resources", q });
  }
  // More than Safari allows in ten seconds.
  for (let i = 1; i <= 150; i++) type("x".repeat((i % 9) + 1));
  type("clock in");
  expect(result.current.view).toEqual({ name: "resources", q: "clock in" });
  expect(written).toHaveBeenCalledTimes(50);
  act(() => vi.advanceTimersByTime(300));
  expect(written).toHaveBeenCalledTimes(51);
  expect(viewIn(window.location.search)).toEqual(result.current.view);

  // Opening one before the pause still leaves the last search to go Back to.
  type("clock out");
  const pushed = vi.spyOn(window.history, "pushState");
  pushed.mockImplementationOnce(() => {
    expect(viewIn(window.location.search)).toEqual({
      name: "resources",
      q: "clock out",
    });
  });
  act(() => result.current.go({ name: "newResource" }));
  expect(pushed).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(300));
  expect(written).toHaveBeenCalledTimes(52);
});

test("the next person on this tab does not get how the last one left a list", () => {
  const adminLists = { jobs: { name: "jobs", q: "gate" } };
  window.history.replaceState({ adminViewer: "a", adminLists }, "");
  expect(listsBefore("a")).toEqual(adminLists);
  expect(listsBefore("b")).toEqual({});
});

/** Nothing in this entry says what the last person searched for. */
const expectNoSearch = () => {
  expect(JSON.stringify(window.history.state)).not.toContain("gate");
  expect(window.location.search).not.toContain("gate");
};

test("Back keeps your own searches, and none of the last person's", async () => {
  window.history.replaceState(null, "", "/admin");
  const open = (viewer: string) => renderHook(() => useScreens(viewer)).result;
  const back = async (screens: ReturnType<typeof open>, view: View | null) => {
    window.history.back();
    await waitFor(() => expect(screens.current.view).toEqual(view));
  };
  const searched: View = { name: "jobs", q: "gate" };
  const job: View = { name: "job", id: "j1" as Id<"jobs"> };
  const first = open("a");
  act(() => first.current.settle(searched));
  act(() => first.current.go(job));
  act(() => first.current.go({ name: "customers" }));
  await back(first, job);
  cleanup();

  const reloaded = open("a");
  expect(listsBefore("a")).toEqual({ jobs: searched });
  await back(reloaded, searched);
  act(() => reloaded.current.go(job));
  act(() => reloaded.current.go(searched));
  // Their session ends by itself, so Sign out has not cleaned this entry.
  cleanup();

  const next = open("b");
  // The console then opens a screen of its own, if the account has any.
  const overview: View = { name: "overview" };
  const opens = () => {
    act(() => next.current.settle(overview));
    expect(window.history.state).toMatchObject({ adminViewer: "b" });
    expectNoSearch();
  };
  expectNoSearch();
  opens();
  await back(next, null);
  expectNoSearch();
  opens();
  act(() => next.current.go({ name: "jobs" }));
  expect(listsBefore("b")).toEqual({});
  await back(next, overview);
  await back(next, null);
  expectNoSearch();
  opens();
});

test("a question about unsaved edits does not show the last person's search", async () => {
  render(<Questions />);
  const adminLists = { jobs: { name: "jobs", q: "gate" } };
  window.history.replaceState(
    { adminViewer: "a", adminAt: 0, adminLists },
    "",
    "/admin?screen=jobs&q=gate",
  );
  window.history.pushState({ adminViewer: "b", adminAt: 1 }, "", "/admin");
  const { result } = renderHook(() => useScreens("b"));
  const own: View = { name: "newResource" };
  act(() => result.current.settle(own));
  const form = renderHook(() => useUnsavedChanges());
  act(() => form.result.current.markEdited());
  window.history.back();
  await screen.findByRole("alertdialog");
  expect(window.history.state).toMatchObject({ adminViewer: "a", adminAt: 0 });
  expectNoSearch();
  answer("Keep editing");
  await waitFor(() => expect(viewIn(window.location.search)).toEqual(own));
  expect(result.current.view).toEqual(own);
});
