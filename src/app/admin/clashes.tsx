"use client";

import {
  type FocusEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { formatMoney, parseMoneyToCents } from "@/lib/invoice-format";
import { type Clash, nameOf } from "../../../convex/lib/mergeLines";
import { type EditedLines, lineClashes, removedClashes } from "./edited-lines";
import { cannotFocus, useFailureInView } from "./focus";

/** What a person is told when somebody else changes what they are editing. A
 * save sent before they could see that is refused. The next one puts theirs in
 * its place, so the note has to be in view at the Save button. */

export const listed = new Intl.ListFormat("en-US", { type: "conjunction" });

type Change = {
  name: string;
  value: string | boolean;
  /** Not typed by anyone, such as a pick from a list: no quotation marks. */
  plain?: boolean;
};

/** Too long to read in a sentence. */
const isLong = (text: string) => text.length > 40 || text.includes("\n");

/** What was done to one box, or only its name for a value too long to read in a
 * sentence. */
function done({ name, value, plain }: Change) {
  if (typeof value === "boolean") {
    const box = name.includes(" ") ? `“${name}”` : name;
    return `turned ${box} ${value ? "on" : "off"}`;
  }
  const text = value
    .trim()
    .replace(/^(\d{4})-(\d\d)-(\d\d)$/, (_, year, month, day) =>
      [month, day, year].join("/"),
    );
  if (text === "") return `cleared ${name}`;
  if (isLong(text)) return `changed ${name}`;
  const bare = plain || /^[\d$.,/() -]+$/.test(text);
  return `changed ${name} to ${bare ? text : `“${text}”`}`;
}

/** "changed Qty to 5 and Rate to $90.00", or "turned Tax on and cleared Notes". */
function allDone(changes: Change[]) {
  const parts = changes.map(done);
  const verb = "changed ";
  return listed.format(
    parts.every((part) => part.startsWith(verb))
      ? parts.map((part, i) => (i === 0 ? part : part.slice(verb.length)))
      : parts,
  );
}

function Changed({ changes }: { changes: Change[] }) {
  return (
    <>
      <strong>Someone else {allDone(changes)} while you were editing.</strong>{" "}
      Saving puts yours in {changes.length > 1 ? "their" : "its"} place.
    </>
  );
}

/** What they wrote, for the boxes that `Changed` only names. It goes outside of
 * what is read out. `where` is for boxes that are not on the page. */
function Written({
  changes,
  where = "",
}: {
  changes: Change[];
  where?: string;
}) {
  return changes.map(({ name, value }) =>
    typeof value === "string" && isLong(value.trim()) ? (
      <details className="admin-written" key={name}>
        <summary>
          See what they wrote in {name}
          {where}
        </summary>
        <p>{value.trim()}</p>
      </details>
    ) : null,
  );
}

/**
 * Goes by the Save button: why a save failed, then what somebody else did to
 * the same boxes. It comes into view when a save fails (`useFailureInView`).
 * In a form that Enter saves it goes above the button: the focus can move here,
 * and Save is the next stop then.
 */
export function SaveNews<T extends Record<string, string | boolean>>({
  error,
  noteId,
  clashes,
  stored,
  names,
  say = {},
  lines,
}: {
  error: string;
  /** From `useClashes`, whose `describedBy` points the boxes at the note. */
  noteId: string;
  clashes: (keyof T & string)[];
  stored: T;
  names: Record<keyof T & string, string>;
  /** For a box that holds an id or a code: how its value reads. */
  say?: { [Box in keyof T]?: (value: T[Box]) => string | undefined };
  /** `summary` from `useLineNews`. */
  lines?: string | null;
}) {
  const box = useFailureInView<HTMLDivElement>(
    error,
    clashes.join() + (lines ?? ""),
  );
  const changes = clashes.map((box) => {
    const said = say[box]?.(stored[box]);
    return {
      name: names[box],
      value: said ?? stored[box] ?? "",
      plain: said !== undefined,
    };
  });

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for boxes, and this holds messages
    <div
      className="adm-save-news"
      ref={box}
      role="group"
      aria-label="About this save"
    >
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="admin-live" role="status">
        {clashes.length > 0 ? (
          <p className="admin-clash" id={noteId}>
            <Changed changes={changes} />
          </p>
        ) : null}
      </div>
      <Written changes={changes} />
      {/* Read out by the lines already. */}
      {lines ? <p className="admin-clash">{lines}</p> : null}
    </div>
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

/** As a price reads elsewhere, unless it is none. */
function rateSaid(rate: string) {
  const cents = parseMoneyToCents(rate);
  return cents === null ? `$${rate}` : formatMoney(cents);
}

type AnyLine = { id: string; description: string };

/** What somebody else did to these boxes of a line. */
const lineChanges = (line: AnyLine, boxes: string[]): Change[] =>
  Object.entries(line).flatMap(([box, value]) =>
    boxes.includes(box)
      ? [
          {
            name: LINE_BOXES[box] ?? box,
            value: box === "rate" && value ? rateSaid(String(value)) : value,
            plain: box === "unit",
          },
        ]
      : [],
  );

const lineNumbers = (at: number[]) =>
  `${at.length > 1 ? "lines" : "line"} ${listed.format(at.map(String))}`;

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
  onLeaveBox,
  onLeave,
}: {
  /** As shown. */
  lines: Line[];
  /** Undefined until they are loaded. */
  stored: Line[] | undefined;
  edited: EditedLines<Line> | undefined;
  list: RefObject<HTMLElement | null>;
  /** Runs when the focus goes from any box or button of the lines. */
  onLeaveBox?: () => void;
  /** Runs when the focus goes from the lines to something else. */
  onLeave?: () => void;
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
    const group = groups?.[Math.min(at, groups.length - 1)];
    group?.focus({ preventScroll: true });
    group?.scrollIntoView({ block: "nearest" });
  });

  const clashes =
    edited && stored
      ? lineClashes(edited, stored, lines)
      : new Map<string, Clash>();
  const removed = edited && stored ? removedClashes(edited, stored, lines) : [];
  const numbersOf = (wanted: (clash: Clash) => boolean) =>
    lines.flatMap(({ id }, i) => {
      const clash = clashes.get(id);
      return clash && wanted(clash) ? [i + 1] : [];
    });
  const [changedAt, removedAt] = [
    numbersOf((clash) => clash !== "removed"),
    numbersOf((clash) => clash === "removed"),
  ];
  /** A removed line by its words. The numbers on screen have moved up since, so
   * one without words gets its number among the saved ones, and says so. It gets
   * that number too when they removed another line with the same words. */
  const removedName = (line: Line) => {
    const name = nameOf(line);
    const at = `saved line ${(stored?.findIndex(({ id }) => id === line.id) ?? 0) + 1}`;
    if (!name) return at;
    const same = (edited?.was ?? []).filter(
      (one) => !lines.some(({ id }) => id === one.id) && nameOf(one) === name,
    );
    return same.length > 1 ? `${name} (${at})` : name;
  };
  const what = [
    changedAt.length > 0 ? `changed ${lineNumbers(changedAt)}` : "",
    removedAt.length > 0 ? `removed ${lineNumbers(removedAt)}` : "",
    removed.length > 0
      ? `changed ${listed.format(removed.map(({ line }) => removedName(line)))}, which you removed`
      : "",
  ].filter(Boolean);
  const summary =
    what.length > 0
      ? `Someone else also ${listed.format(what)}. Check that before you save.`
      : null;
  const noteId = (id: string) => `line-${id}-clash`;
  const gone = (line: Line) => `${removedName(line)}, which you removed`;

  return {
    holder: {
      onFocus: ({ target }: FocusEvent<HTMLElement>) => {
        const at = [...(list.current?.children ?? [])].findIndex((group) =>
          group.contains(target),
        );
        focused.current = drawn.current.ids[at] ?? null;
      },
      onBlur: ({ currentTarget, relatedTarget }: FocusEvent<HTMLElement>) => {
        focused.current = null;
        onLeaveBox?.();
        if (!currentTarget.contains(relatedTarget)) onLeave?.();
      },
    },
    describedBy: (id: string) => (clashes.has(id) ? noteId(id) : undefined),
    under: (id: string) => {
      const clash = clashes.get(id);
      if (!clash) return null;
      const theirs = stored?.find((line) => line.id === id);
      if (clash === "removed" || !theirs) {
        return (
          <p className="admin-clash" id={noteId(id)}>
            <strong>Someone else removed this line.</strong> Saving puts it
            back. To leave it out, press Remove.
          </p>
        );
      }
      const changes = lineChanges(theirs, clash);
      return (
        <>
          <p className="admin-clash" id={noteId(id)}>
            <Changed changes={changes} />
          </p>
          <Written changes={changes} />
        </>
      );
    },
    /** For `SaveNews`: the lines can be far above the Save button. */
    summary,
    status: (
      <>
        <div className="admin-live" role="status">
          {removed.map(({ line, saved, boxes }) => (
            <p className="admin-clash" key={line.id}>
              <strong>
                Someone else {allDone(lineChanges(saved, boxes))} on{" "}
                {gone(line)}.
              </strong>{" "}
              Saving still removes it. To keep it, press Undo remove until it is
              back.
            </p>
          ))}
        </div>
        {removed.map(({ line, saved, boxes }) => (
          <Written
            changes={lineChanges(saved, boxes)}
            where={` on ${gone(line)}`}
            key={line.id}
          />
        ))}
        <div className="admin-live" role="status">
          {moved || changedAt.length + removedAt.length > 0 ? (
            <p className="admin-note">
              {[
                moved ? "Someone else added or removed lines." : "",
                changedAt.length + removedAt.length > 0 ? summary : "",
              ]
                .filter(Boolean)
                .join(" ")}
            </p>
          ) : null}
        </div>
      </>
    ),
  };
}
