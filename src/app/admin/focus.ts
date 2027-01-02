"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";

/** For something that opens in place, such as a form's heading: it takes the
 * focus, so a keyboard or screen reader starts there and not at the button
 * that is gone. The element needs tabIndex -1. With `onElsewhere` it leaves
 * the focus where the person has gone on, such as a box they are typing in, and
 * calls that instead, for a status message. It must stay the same function. */
export function useFocusOnOpen<T extends HTMLElement>(
  onElsewhere?: (elsewhere: true) => void,
) {
  const opened = useRef<T>(null);
  useEffect(() => {
    const at = document.activeElement;
    // React's strict mode runs this twice, and then it has the focus already.
    const isFree = at === opened.current || cannotFocus(at);
    if (onElsewhere && !isFree) onElsewhere(true);
    else opened.current?.focus();
  }, [onElsewhere]);
  return opened;
}

/** Whether this can no longer hold the focus. A browser lets go of a hidden or
 * disabled control only when it next draws the page, so until then it still
 * counts as focused. */
export const cannotFocus = (at: Element | null) =>
  !at?.isConnected ||
  at === document.body ||
  at.matches(":disabled") ||
  at.closest("[hidden]") !== null;

/** For when the page around the focus has changed size: brings what has it
 * back from behind the bars at the top and bottom (scroll-padding, admin.css). */
export function keepFocusInView() {
  const at = document.activeElement;
  if (at && at !== document.body) at.scrollIntoView({ block: "nearest" });
}

/** For what can go away by itself, such as a row of a list. If the focus was in it
 * then, `next` gives it another place. */
export function useFocusPassedOn<T extends HTMLElement>(next: () => void) {
  const box = useRef<T>(null);
  const latest = useRef(next);
  useLayoutEffect(() => {
    latest.current = next;
  });
  useLayoutEffect(() => {
    const at = box.current;
    return () => {
      // It is still on the page now, and gone in a moment.
      if (!at?.contains(document.activeElement)) return;
      queueMicrotask(() => {
        if (cannotFocus(document.activeElement)) latest.current();
      });
    };
  }, []);
  return box;
}

/** Closes such a form and gives the focus back to the button that opened it,
 * which is drawn again only once the form is gone. `id` is what holds it. */
export function closeAndFocus(close: () => void, id: string) {
  flushSync(close);
  document.getElementById(id)?.querySelector("button")?.focus();
}

/** For after such a form closes: back to the top of the screen, whose heading
 * says where the person is. */
export function focusScreenHeading() {
  document
    .querySelector<HTMLElement>(".adm :is(.admin-title, .admin-gate__title)")
    ?.focus();
}

/** Whether any of this shows between the bars at the top and bottom, or at
 * least this `part` of it. */
function onScreen(it: Element, part = 0) {
  const { top, bottom } = it.getBoundingClientRect();
  const page = getComputedStyle(document.documentElement);
  const first = Number.parseFloat(page.scrollPaddingTop) || 0;
  const last =
    window.innerHeight - (Number.parseFloat(page.scrollPaddingBottom) || 0);
  // Browsers scroll to whole pixels, so one or two can stay hidden.
  return (
    Math.min(bottom, last) - Math.max(top, first) + 2 >=
    Math.min(bottom - top, last - first) * part
  );
}

const valueIn = (at: Element | null) =>
  at && "value" in at ? at.value : undefined;

/**
 * For the element that says why something failed, or the block around it: brings it into view, since
 * the button pressed can be at the edge of the screen. `notes` is what the page
 * says about somebody else's changes. Those can come after the failure, and the
 * ones under the lines push it down, so it is brought back then, unless the
 * person had scrolled away from it. A button, link or slider that this takes off
 * the screen, or the box Enter was pressed in, gives its focus to that block. A
 * block that stays on the page gives it back once neither is left.
 */
export function useFailureInView<T extends HTMLElement>(
  failure: string,
  notes = "",
  block: ScrollLogicalPosition = "nearest",
) {
  const box = useRef<T>(null);
  const shown = useRef("");
  // Where the person was when it failed, and what that box held.
  const failedAt = useRef<{ at: Element | null; value: unknown }>(null);
  // The button last pressed, or the box Enter was pressed in, which keeps the
  // focus. Later, what the reason took the focus from.
  const started = useRef<{ at: Element; value: unknown }>(null);
  const seen = useRef(true);
  useEffect(() => {
    const onKey = ({ key, target }: KeyboardEvent) => {
      if (key === "Enter" && target instanceof HTMLInputElement)
        started.current = { at: target, value: target.value };
    };
    // Enter in a form's box also clicks its button, but the focus is not there.
    const onClick = ({ target }: MouseEvent) => {
      const at = document.activeElement;
      if (at instanceof HTMLButtonElement && at.contains(target as Node))
        started.current = { at, value: at.value };
    };
    // Taken to be the person's own: a note pushing it away is not a scroll by
    // itself. With less than half of it left (half a screenful if it is taller
    // than that), they have moved on.
    const onScroll = () => {
      if (box.current) seen.current = onScreen(box.current, 0.5);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("click", onClick, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  useEffect(() => {
    const isNew = failure !== shown.current;
    shown.current = failure;
    const at = document.activeElement;
    const value = valueIn(at);
    if (isNew) failedAt.current = { at, value };
    // It must not pull the page from under somebody who is typing again by
    // then. Enter in a box leaves the focus there: that is not typing.
    const typing =
      at?.matches("input, textarea, select") &&
      (at !== failedAt.current?.at || value !== failedAt.current?.value);
    if (!failure || !(isNew || (notes && !typing && seen.current))) return;
    // Once the notes have their place on the page.
    setTimeout(() => {
      const reason = box.current;
      // It can be gone by now, and an empty block is no place for the focus.
      if (!reason || shown.current !== failure) return;
      const at = document.activeElement;
      // Somebody who types in a box keeps it.
      const wasSeen =
        at?.matches("a, button, [type=range]") && onScreen(at, 0.5);
      reason.scrollIntoView({ block });
      seen.current = true;
      // What has the focus may be off the screen now, or partly, and the next
      // key would jump back to it.
      if (!isNew || !at) return;
      const from = started.current;
      const isPressed = from?.at === at && from.value === valueIn(at);
      if ((isPressed && !onScreen(at, 1)) || (wasSeen && !onScreen(at, 0.5))) {
        started.current = { at, value: valueIn(at) };
        reason.tabIndex = -1;
        reason.focus({ preventScroll: true });
      }
    }, 50);
  }, [failure, notes, block]);
  useEffect(() => {
    if (failure || notes || document.activeElement !== box.current) return;
    const from = started.current?.at;
    if (!(from instanceof HTMLElement)) return;
    from.focus({ preventScroll: true });
    // Somebody who has scrolled away is reading something else.
    if (seen.current) keepFocusInView();
  }, [failure, notes]);
  return box;
}
