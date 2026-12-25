"use client";

import { Input } from "@/components/ds";
import {
  clipNote,
  type NoteBox,
  noteFits,
  printableNote,
  wrapNote,
} from "../../../convex/noteLines";
import { useLeftOut } from "./left-out";
import { leftOutOf, putAccepted } from "./printable-text";

/**
 * The notes box of a printed document. It takes only what fits on the ruled
 * lines of the PDF, the way `maxLength` caps a plain field, and the hint counts
 * lines as they fill. Text that is refused, and characters that the PDF font
 * cannot draw, are left out, and that is said. The card's heading shows the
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
  const leftOut = useLeftOut();
  const full = `The note is full: ${box.lines} lines print. Text past that was not added.`;
  return (
    <>
      <Input
        className="adm-label-hidden"
        label={label}
        describedBy={
          [describedBy, leftOut.describedBy].filter(Boolean).join(" ") ||
          undefined
        }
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
        onChange={(typed, { target }) => {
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
          leftOut.tell(accepted !== next ? full : leftOutOf(typed));
          putAccepted(target, typed, accepted);
          if (accepted !== value) onChange(accepted);
        }}
      />
      {leftOut.note}
    </>
  );
}
