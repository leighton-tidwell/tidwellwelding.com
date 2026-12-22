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
