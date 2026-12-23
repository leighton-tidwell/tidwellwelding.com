"use client";

import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";

/** For something that opens in place, such as a form's heading: it takes the
 * focus, so a keyboard or screen reader starts there and not at the button
 * that is gone. The element needs tabIndex -1. */
export function useFocusOnOpen<T extends HTMLElement>() {
  const opened = useRef<T>(null);
  useEffect(() => opened.current?.focus(), []);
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
  return (
    Math.min(bottom, last) - Math.max(top, first) >=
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
 * person had scrolled away from it.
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
  // The box that Enter was last pressed in, which leaves the focus there.
  const enterIn = useRef<{ at: Element | null; value: unknown }>(null);
  const seen = useRef(true);
  useEffect(() => {
    const onKey = ({ key, target }: KeyboardEvent) => {
      if (!(target instanceof HTMLInputElement)) return;
      if (key === "Enter")
        enterIn.current = { at: target, value: target.value };
    };
    // Taken to be the person's own: a note pushing it away is not a scroll by
    // itself. With less than half of it left, they have moved on.
    const onScroll = () => {
      if (box.current) seen.current = onScreen(box.current, 0.5);
    };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("keydown", onKey, true);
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
      if (!reason) return;
      reason.scrollIntoView({ block });
      seen.current = true;
      // The box Enter was pressed in may be off the screen now, and the next
      // key would jump back to it.
      const from = enterIn.current;
      if (
        isNew &&
        from?.at &&
        from.at === document.activeElement &&
        from.value === valueIn(from.at) &&
        !onScreen(from.at)
      ) {
        reason.tabIndex = -1;
        reason.focus({ preventScroll: true });
      }
    }, 50);
  }, [failure, notes, block]);
  return box;
}
