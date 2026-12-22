"use client";

import { useEffect } from "react";

/** The usual longest gap between the two clicks of a double click. */
const GAP_MS = 500;
/** How far a hand drifts between them. */
const DRIFT_PX = 8;

const buttonAt = (event: MouseEvent) =>
  event.target instanceof Element ? event.target.closest("button") : null;

/**
 * Drops the second click of a double click when a different button has slid
 * under the pointer. "Make invoice" opens the invoice, whose "Make packing
 * slip" sits in the same spot, so one double click would press both. Pressing
 * the same button twice is left to that button; `useWork` covers the screens
 * that use it.
 */
export function useDoubleClickGuard() {
  useEffect(() => {
    let last: {
      button: Element;
      label: string;
      x: number;
      y: number;
      at: number;
    } | null = null;
    const onClick = (event: MouseEvent) => {
      const button = buttonAt(event);
      // Keyboards and screen readers report no click count and no position.
      if (!button || event.detail === 0) return;
      const label = button.textContent ?? "";
      if (
        last &&
        // React may reuse one element for both, so its words count too.
        (last.button !== button || last.label !== label) &&
        event.timeStamp - last.at < GAP_MS &&
        Math.abs(event.clientX - last.x) <= DRIFT_PX &&
        Math.abs(event.clientY - last.y) <= DRIFT_PX
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      last = {
        button,
        label,
        x: event.clientX,
        y: event.clientY,
        at: event.timeStamp,
      };
    };
    // On the way down from the document, so it runs before React's handlers.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
}
