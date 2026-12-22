"use client";

import {
  type FocusEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Clash } from "../../../convex/lib/mergeLines";
import { type EditedLines, lineClashes } from "./edited-lines";
import { cannotFocus } from "./focus";

/** What a person is told when somebody else changes what they are editing. The
 * last save wins, so they have to see it before they press Save. */

const listed = new Intl.ListFormat("en-US", { type: "conjunction" });

/** "Qty to 5", or only the name for a value too long to read in a sentence. */
function changedTo(name: string, value: string | boolean) {
  if (typeof value === "boolean") return `${name} to ${value ? "on" : "off"}`;
  const text = value
    .trim()
    .replace(/^(\d{4})-(\d\d)-(\d\d)$/, (_, year, month, day) =>
      [month, day, year].join("/"),
    );
  if (text === "") return `${name} to empty`;
  return text.length > 40 || text.includes("\n") ? name : `${name} to ${text}`;
}

/** Names the boxes that both changed. Goes in a `role="status"`. */
export function ClashNote<T extends Record<string, string | boolean>>({
  clashes,
  stored,
  names,
  say = {},
}: {
  clashes: (keyof T & string)[];
  stored: T;
  names: Record<keyof T & string, string>;
  /** For a box that holds an id or a code: how its value reads. */
  say?: { [Box in keyof T]?: (value: T[Box]) => string | undefined };
}) {
  if (clashes.length === 0) return null;
  const boxes = clashes.map((box) =>
    changedTo(names[box], say[box]?.(stored[box]) ?? stored[box] ?? ""),
  );
  return (
    <p className="admin-note">
      Someone else changed {listed.format(boxes)} while you were editing. Saving
      puts yours in {boxes.length > 1 ? "their" : "its"} place.
    </p>
  );
}

const LINE_BOXES: Record<string, string> = {
  partNumber: "Part / stock #",
  description: "Description",
  qty: "Qty",
  unit: "Unit",
  rate: "Rate",
  taxable: "Tax",
};

type AnyLine = { id: string };

/**
 * For the lines of a quote, invoice or packing slip: a note under each line
 * that somebody else changed or removed too, and word of lines that came or
 * went. If the line with the focus went, the one now in its place takes it.
 * `list` holds the line groups, and `holder` goes on the same element.
 */
export function useLineNews<Line extends AnyLine>({
  lines,
  stored,
  edited,
  list,
}: {
  /** As shown. */
  lines: Line[];
  /** Undefined until they are loaded. */
  stored: Line[] | undefined;
  edited: EditedLines<Line> | undefined;
  list: RefObject<HTMLElement | null>;
}) {
  const [moved, setMoved] = useState(false);
  const focused = useRef<string | null>(null);
  const drawn = useRef({ stored, ids: lines.map(({ id }) => id), text: "" });
  const text = JSON.stringify(lines);
  useLayoutEffect(() => {
    const before = drawn.current;
    const ids = lines.map(({ id }) => id);
    drawn.current = { stored, ids, text };
    if (before.stored === stored) {
      // Their own next change: this is old news.
      if (before.text !== text && before.text !== "") setMoved(false);
      return;
    }
    if (!before.stored || !stored) return;
    // Lines of their own, added or removed here, were shown so before a save.
    const known = [...before.stored.map(({ id }) => id), ...before.ids];
    const saved = stored.map(({ id }) => id);
    const came = saved.some((id) => !known.includes(id));
    const went = before.stored.some(
      ({ id }) =>
        before.ids.includes(id) && !ids.includes(id) && !saved.includes(id),
    );
    if (came || went) setMoved(true);
    const at = before.ids.indexOf(focused.current ?? "");
    if (at < 0 || !cannotFocus(document.activeElement)) return;
    const groups = list.current?.querySelectorAll<HTMLElement>(
      ":scope > [role=group]",
    );
    groups?.[Math.min(at, groups.length - 1)]?.focus({ preventScroll: true });
  });

  const clashes =
    edited && stored
      ? lineClashes(edited, stored, lines)
      : new Map<string, Clash>();
  const clashed = lines.flatMap(({ id }, i) =>
    clashes.has(id) ? [i + 1] : [],
  );
  const noteId = (id: string) => `line-${id}-clash`;

  return {
    holder: {
      onFocus: ({ target }: FocusEvent<HTMLElement>) => {
        const at = [...(list.current?.children ?? [])].findIndex((group) =>
          group.contains(target),
        );
        focused.current = drawn.current.ids[at] ?? null;
      },
      onBlur: () => {
        focused.current = null;
      },
    },
    describedBy: (id: string) => (clashes.has(id) ? noteId(id) : undefined),
    under: (id: string) => {
      const clash = clashes.get(id);
      if (!clash) return null;
      const theirs = stored?.find((line) => line.id === id);
      const boxes = Object.entries(theirs ?? {}).flatMap(([box, value]) =>
        clash.includes(box) ? [changedTo(LINE_BOXES[box] ?? box, value)] : [],
      );
      return (
        <p className="admin-note admin-line-clash" id={noteId(id)}>
          {clash === "removed"
            ? "Someone else removed this line. Saving puts it back. To leave it out, press Remove."
            : `Someone else changed ${listed.format(boxes)} here. Saving puts yours in ${boxes.length > 1 ? "their" : "its"} place.`}
        </p>
      );
    },
    status: (
      <p
        className={
          moved || clashed.length > 0
            ? "admin-note admin-lines__news"
            : "admin-sr-only"
        }
        role="status"
      >
        {[
          moved ? "Someone else added or removed lines." : "",
          clashed.length > 0
            ? `Someone else also changed ${clashed.length > 1 ? "lines" : "line"} ${listed.format(clashed.map(String))}, which you are editing. The note under ${clashed.length > 1 ? "each" : "it"} says what they did.`
            : "",
        ]
          .filter(Boolean)
          .join(" ")}
      </p>
    ),
  };
}
