"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ds";

/** A new line's id, which is saved with it. Never the same twice, even for two
 * lines added in the same instant or on two screens. */
export const newLineId = () => `line-${crypto.randomUUID()}`;

/**
 * Removing a line from a quote, invoice or packing slip, with a way back. The
 * next line's Remove slides under the pointer, so a double click takes two
 * lines. Undo puts back one at a time, the last one first. Goes in a
 * `.admin-lines`, whose line groups take the focus of a button that is gone.
 *
 * `change` gets how to change the lines, not the new lines, so that quick
 * presses each work on what the one before left.
 */
export function useRemovedLines<
  Line extends { id: string; description: string },
>(change: (next: (lines: Line[]) => Line[]) => void) {
  const [removed, setRemoved] = useState<{ line: Line; index: number }[]>([]);
  const [back, setBack] = useState("");
  /** Goes on the element that holds the lines. */
  const list = useRef<HTMLDivElement>(null);
  const groups = () =>
    list.current?.querySelectorAll<HTMLElement>(":scope > [role=group]") ?? [];

  const remove = (line: Line, index: number) => {
    flushSync(() => {
      setBack("");
      setRemoved((now) => [...now, { line, index }]);
      change((now) => now.filter(({ id }) => id !== line.id));
    });
    // The line now in its place, or the last one. The page stays put.
    const left = groups();
    left[Math.min(index, left.length - 1)]?.focus({ preventScroll: true });
  };

  const undo = () => {
    const last = removed.at(-1);
    if (!last) return;
    const left = removed.length - 1;
    flushSync(() => {
      setRemoved(removed.slice(0, -1));
      setBack(
        `Line ${last.index + 1} is back.${left > 0 ? ` ${left} left to undo.` : ""}`,
      );
      change((now) => now.toSpliced(last.index, 0, last.line));
    });
    const lines = groups();
    lines[Math.min(last.index, lines.length - 1)]
      ?.querySelector<HTMLElement>("input, textarea")
      ?.focus();
  };

  const last = removed.at(-1);
  const words = last?.line.description.trim().replace(/\.$/, "");
  const count = removed.length > 1 ? ` ${removed.length} removed so far.` : "";
  const note = (
    <div className="admin-lines__removed">
      <p
        className={last || back ? "admin-note" : "admin-sr-only"}
        role="status"
      >
        {back ||
          (last
            ? `Removed line ${last.index + 1}${words ? `: ${words}` : ""}.${count}`
            : null)}
      </p>
      {last ? (
        <Button variant="quiet" size="sm" onClick={undo}>
          Undo remove
        </Button>
      ) : null}
    </div>
  );
  return { remove, list, note };
}
