"use client";

import { useState } from "react";
import { Input } from "@/components/ds";
import {
  clipNote,
  type NoteBox,
  noteFits,
  printableNote,
  wrapNote,
} from "../../../convex/noteLines";

/**
 * The notes box of a printed document. It takes only what fits on the ruled
 * lines of the PDF, the way `maxLength` caps a plain field, and the hint counts
 * lines as they fill. Text that is refused is announced, since nobody who
 * cannot see the box would know it stopped.
 * Characters the PDF font cannot draw are dropped. The card's heading shows the
 * same words as `label`, which is therefore only there for screen readers.
 */
export default function NotesField({
  label,
  box,
  value,
  describedBy,
  onChange,
}: {
  label: string;
  box: NoteBox;
  value: string;
  /** The id of a note elsewhere that is about this box too. */
  describedBy?: string;
  onChange: (value: string) => void;
}) {
  const used = wrapNote(value, box.width).length;
  const [refused, setRefused] = useState(false);
  const full = `The note is full: ${box.lines} lines print. Text past that was not added.`;
  return (
    <>
      <Input
        className="adm-label-hidden"
        label={label}
        describedBy={describedBy}
        multiline
        rows={box.lines}
        value={value}
        hint={
          used === box.lines
            ? `On the last of ${box.lines} printed lines`
            : `${used} of ${box.lines} printed lines used`
        }
        error={
          used > box.lines
            ? `Too long: ${used} lines, and ${box.lines} print. Shorten it to save.`
            : undefined
        }
        onChange={(typed) => {
          const next = printableNote(typed);
          // Deleting is always allowed, so an older over-long note can be cut
          // down. Text added at the end is cut where the lines run out. Text
          // added anywhere else to a full note is refused outright, because
          // clipping it would silently delete the end of what is there.
          const accepted =
            noteFits(next, box) || next.length < value.length
              ? next
              : noteFits(value, box) && next.startsWith(value)
                ? clipNote(next, box)
                : value;
          setRefused(accepted !== next);
          if (accepted !== value) onChange(accepted);
        }}
      />
      <p className={refused ? "admin-note" : "admin-sr-only"} role="status">
        {refused ? full : ""}
      </p>
    </>
  );
}
