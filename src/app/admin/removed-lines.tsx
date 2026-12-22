"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ds";

/** A line's identity on screen only; the server stores none. Never the same
 * twice, even for two lines added in the same instant. */
export const newLineKey = () => `line-${crypto.randomUUID()}`;

/**
 * Removing a line from a quote, invoice or packing slip, with a way back. The
 * next line's Remove slides under the pointer, so a double click takes two
 * lines. Undo puts back one at a time, the last one first.
 *
 * `change` gets how to change the lines, not the new lines, so that quick
 * presses each work on what the one before left.
 */
export function useRemovedLines<Line extends { key: string }>(
  change: (next: (lines: Line[]) => Line[]) => void,
) {
  const [removed, setRemoved] = useState<{ line: Line; index: number }[]>([]);
  const [back, setBack] = useState("");
  /** Goes around "Add line", which takes the focus of a button that is gone. */
  const addButton = useRef<HTMLSpanElement>(null);
  const focusAdd = () => addButton.current?.querySelector("button")?.focus();

  const remove = (line: Line, index: number) => {
    setBack("");
    setRemoved((now) => [...now, { line, index }]);
    change((now) => now.filter(({ key }) => key !== line.key));
    focusAdd();
  };

  const undo = () => {
    const last = removed.at(-1);
    if (!last) return;
    setRemoved(removed.slice(0, -1));
    setBack(`Line ${last.index + 1} is back.`);
    // A new key: a save may have numbered the lines afresh.
    const line = { ...last.line, key: newLineKey() };
    change((now) => now.toSpliced(last.index, 0, line));
    if (removed.length === 1) focusAdd();
  };

  const last = removed.at(-1);
  const count = removed.length > 1 ? ` ${removed.length} removed so far.` : "";
  const note = (
    <div className="admin-lines__removed">
      <p
        className={last || back ? "admin-note" : "admin-sr-only"}
        role="status"
      >
        {back || (last ? `Line ${last.index + 1} removed.${count}` : null)}
      </p>
      {last ? (
        <Button variant="quiet" size="sm" onClick={undo}>
          Undo remove
        </Button>
      ) : null}
    </div>
  );
  return { remove, addButton, note };
}
