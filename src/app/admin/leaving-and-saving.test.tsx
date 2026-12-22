import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { mayLeave, useUnsavedChanges } from "./unsaved-changes";
import { useScreens } from "./use-screens";
import { useWork } from "./use-work";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const answer = (leave: boolean) =>
  vi.spyOn(window, "confirm").mockReturnValue(leave);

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
  const confirm = answer(false);
  const { result, unmount } = renderHook(() => useUnsavedChanges());
  expect(mayLeave()).toBe(true);
  expect(confirm).not.toHaveBeenCalled();

  act(() => result.current.markEdited());
  const finishFirst = result.current.startSave();
  act(() => result.current.markEdited());
  act(() => finishFirst());
  expect(result.current.saved).toBe(false);
  expect(mayLeave()).toBe(false);

  const finishSecond = result.current.startSave();
  act(() => finishSecond());
  expect(result.current.saved).toBe(true);
  expect(mayLeave()).toBe(true);

  act(() => result.current.markEdited());
  unmount();
  expect(mayLeave()).toBe(true);
});

test("saving one form does not forget the edits in the other", () => {
  answer(false);
  const details = renderHook(() => useUnsavedChanges());
  const contact = renderHook(() => useUnsavedChanges());
  act(() => details.result.current.markEdited());
  act(() => contact.result.current.markEdited());
  act(() => contact.result.current.startSave()());
  contact.unmount();
  expect(mayLeave()).toBe(false);
});

test("Back goes to the last screen, unless there are edits to keep", () => {
  const { result } = renderHook(() =>
    useScreens<{ name: string; id?: string }>("me"),
  );
  const form = renderHook(() => useUnsavedChanges());
  const back = (to: unknown) =>
    act(() => {
      window.dispatchEvent(
        new PopStateEvent("popstate", {
          state: { adminView: to, adminViewer: "me" },
        }),
      );
    });

  act(() => result.current.go({ name: "jobs" }));
  act(() => result.current.go({ name: "job", id: "j1" }));
  expect(window.history.state.adminView).toEqual({ name: "job", id: "j1" });
  back({ name: "jobs" });
  expect(result.current.view).toEqual({ name: "jobs" });

  act(() => form.result.current.markEdited());
  const confirm = answer(false);
  act(() => result.current.go({ name: "people" }));
  back(null);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(result.current.view).toEqual({ name: "jobs" });
  expect(window.history.state.adminView).toEqual({ name: "jobs" });

  confirm.mockReturnValue(true);
  back(null);
  expect(result.current.view).toBeNull();
});

test("a reload keeps the screen, but only for the person who opened it", () => {
  const open = (viewer: string) =>
    renderHook(() => useScreens<{ name: string }>(viewer)).result;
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
