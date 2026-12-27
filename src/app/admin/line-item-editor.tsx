"use client";

import { useContext, useEffect } from "react";
import {
  Button,
  Checkbox,
  Icon,
  Input,
  ReadOnlyFields,
  Select,
} from "@/components/ds";
import {
  formatMoney,
  type LineUnit,
  parseMoneyToCents,
} from "@/lib/invoice-format";
import { lineAmountCents } from "../../../convex/invoiceMath";
import { quantityOf, quantityProblem } from "../../../convex/lib/quantity";
import { useLineNews } from "./clashes";
import type { EditedLines } from "./edited-lines";
import { newLineId, useRemovedLines } from "./removed-lines";

/** A line as the form holds it: every numeric field stays a string while the
 * owner is typing, so a half-typed "1." is never coerced into nonsense. */
export type EditorLine = {
  id: string;
  qty: string;
  unit: LineUnit;
  description: string;
  rate: string;
  taxable: boolean;
};

const UNIT_OPTIONS: { value: LineUnit; label: string }[] = [
  { value: "hr", label: "hr (hours)" },
  { value: "ea", label: "ea (each)" },
  { value: "ft", label: "ft (feet)" },
  { value: "lb", label: "lb (pounds)" },
  { value: "lot", label: "lot (flat)" },
];

export function emptyLine(id: string): EditorLine {
  return {
    id,
    qty: "1",
    unit: "ea",
    description: "",
    rate: "",
    taxable: true,
  };
}

/** A row nobody has filled in is a blank, and is not saved. One with only a
 * quantity or a unit is not blank: `lineProblem` asks what it is for, so it is
 * not dropped without a word. */
export function isBlankLine(line: EditorLine): boolean {
  const { qty, unit, taxable } = emptyLine(line.id);
  return (
    line.description.trim() === "" &&
    line.rate.trim() === "" &&
    ["", qty].includes(line.qty.trim()) &&
    line.unit === unit &&
    line.taxable === taxable
  );
}

const boxId = (line: EditorLine, box: "qty" | "desc" | "rate") =>
  `line-${line.id}-${box}`;

/** What is typed as a price in cents, or null when it can't be used. An empty one
 * is no price yet. */
function priceOf(text: string): number | null {
  const cents = text.trim() === "" ? 0 : parseMoneyToCents(text);
  return cents === null || cents < 0 ? null : cents;
}

/** A price nobody can change now, as prices read elsewhere. The box has the $. */
function rateToRead(rate: string) {
  const cents = parseMoneyToCents(rate);
  return cents === null ? rate : formatMoney(cents).replace("$", "");
}

/** Whether the total leaves this line out, as its numbers can't be used. */
export const isUncounted = (line: EditorLine) =>
  !isBlankLine(line) &&
  (quantityProblem(line.qty) !== null || priceOf(line.rate) === null);

/** The lines worth saving. One that is not counted has 0 for the number that
 * can't be used: the form refuses to save it (`lineProblem`). */
export const toSavedLines = (lines: EditorLine[]) =>
  lines
    .filter((line) => !isBlankLine(line))
    .map((line) => ({
      id: line.id,
      qty: quantityOf(line.qty),
      unit: line.unit,
      description: line.description.trim(),
      rateCents: priceOf(line.rate) ?? 0,
      taxable: line.taxable,
    }));

/** Why this line cannot be saved, and the id of the box to fix, or null. */
export function lineProblem(
  line: EditorLine,
): { id: string; problem: string } | null {
  if (isBlankLine(line)) return null;
  const qty = quantityProblem(line.qty);
  if (qty) return { id: boxId(line, "qty"), problem: qty };
  if (line.description.trim() === "") {
    return {
      id: boxId(line, "desc"),
      problem: "Say what this line is for, or remove the line.",
    };
  }
  if (priceOf(line.rate) === null) {
    return { id: boxId(line, "rate"), problem: "Enter a price, like 95.00." };
  }
  return null;
}

/** The amount for a line, or null when the numbers are not yet usable. A saved
 * one counts as it is, also when it breaks a later rule. */
function lineAmountCentsOrNull(line: EditorLine, asSaved: boolean) {
  const rateCents = parseMoneyToCents(line.rate);
  if (rateCents === null || (!asSaved && isUncounted(line))) return null;
  return lineAmountCents({ ...line, qty: Number(line.qty), rateCents });
}

export type LineItemEditorProps = {
  lines: EditorLine[];
  /** The lines as they are saved, and what was changed in them. */
  stored: EditorLine[];
  edited: EditedLines<EditorLine> | undefined;
  /** The total is from the saved lines, and `lines` are those. Not the same as
   * read-only: when a price locks, what was typed is here for one more draw. */
  asSaved?: boolean;
  /** Gets how to change the lines, not the new lines: two quick presses must
   * each work on what the one before left, not on what was last drawn. */
  onChange: (change: (lines: EditorLine[]) => EditorLine[]) => void;
  /** The configured shop rate, used only to prefill a new hourly line. */
  laborRate: number | null;
  /** Above 0 once a save was refused, so each line shows what is wrong. */
  reveal?: number;
  /** Told what somebody else did to the lines being edited, null for nothing. */
  onNews?: (summary: string | null) => void;
  /** Runs when the focus goes from one box, and when a line was removed or put
   * back. */
  onLeaveBox?: () => void;
  /** Runs when the focus goes from all of the lines. */
  onLeave?: () => void;
};

export default function LineItemEditor({
  lines,
  stored,
  edited,
  asSaved = false,
  onChange,
  laborRate,
  reveal = 0,
  onNews,
  onLeaveBox,
  onLeave,
}: LineItemEditorProps) {
  const { remove, list, note } = useRemovedLines(lines, stored, (change) => {
    onChange(change);
    onLeaveBox?.();
  });
  const news = useLineNews({
    lines,
    stored,
    edited,
    list,
    onLeaveBox,
    onLeave,
  });
  const { summary } = news;
  useEffect(() => onNews?.(summary), [onNews, summary]);
  const closed = useContext(ReadOnlyFields);

  const update = (index: number, patch: Partial<EditorLine>) => {
    const id = lines[index]?.id;
    onChange((now) =>
      now.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  };

  /** Switching a line to hours prefills the rate, but only when the field is
   * empty — a number already typed is the owner's decision and stands. The
   * rate most recently used on this document wins over the shop default, so a
   * job negotiated at a different rate is typed once, not once per line. */
  const handleUnitChange = (index: number, unit: LineUnit) => {
    const line = lines[index];
    if (!line) throw new Error(`No line at index ${index}`);
    if (unit !== "hr" || line.rate.trim() !== "") {
      update(index, { unit });
      return;
    }
    const priorHourly = lines
      .slice(0, index)
      .reverse()
      .find((l) => l.unit === "hr" && l.rate.trim() !== "");
    const prefill =
      priorHourly?.rate ?? (laborRate === null ? "" : String(laborRate));
    update(index, { unit, rate: prefill });
  };

  return (
    <div className="admin-lines" ref={list} {...news.holder}>
      {lines.map((line, index) => {
        const amount = lineAmountCentsOrNull(line, asSaved);
        // One saved before the limits existed says so at once: nobody has typed
        // it, and it is missing from the total.
        const old = stored.find(({ id }) => id === line.id);
        const tell = reveal > 0 || (!closed && old && isUncounted(old));
        const problem = tell ? lineProblem(line) : null;
        const errorIn = (id: string) =>
          problem?.id === id ? problem.problem : undefined;
        return (
          // biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks to the grid.
          <div
            key={line.id}
            role="group"
            tabIndex={-1}
            aria-label={`Line item ${index + 1}`}
            aria-describedby={news.describedBy(line.id)}
            className="admin-line"
          >
            <p className="admin-line__no" aria-hidden="true">
              Line {index + 1}
            </p>
            <div className="admin-line-grid">
              <Input
                label="Qty"
                id={boxId(line, "qty")}
                error={errorIn(boxId(line, "qty"))}
                value={line.qty}
                inputMode="decimal"
                onChange={(value) => update(index, { qty: value })}
                className="admin-line-qty"
              />
              <Select
                label="Unit"
                id={`line-${line.id}-unit`}
                value={line.unit}
                options={UNIT_OPTIONS}
                onChange={(value) => handleUnitChange(index, value as LineUnit)}
                className="admin-line-unit"
              />
              <Input
                label="Description of work / materials"
                id={boxId(line, "desc")}
                error={errorIn(boxId(line, "desc"))}
                value={line.description}
                onChange={(value) => update(index, { description: value })}
                className="admin-line-desc"
              />
              <Input
                label="Rate"
                id={boxId(line, "rate")}
                error={errorIn(boxId(line, "rate"))}
                value={closed ? rateToRead(line.rate) : line.rate}
                inputMode="decimal"
                adornment="$"
                onChange={(value) => update(index, { rate: value })}
                className="admin-line-rate"
              />
            </div>

            <div className="admin-line-foot">
              <Checkbox
                label="Tax"
                checked={line.taxable}
                onChange={(checked) => update(index, { taxable: checked })}
              />
              <span className="admin-line-amount">
                {amount === null ? "—" : formatMoney(amount)}
              </span>
              {!closed && (lines.length > 1 || !isBlankLine(line)) ? (
                <Button
                  variant="ghost"
                  size="sm"
                  harmless
                  onClick={() => remove(line, index)}
                  ariaLabel={`Remove line ${index + 1}`}
                >
                  <Icon name="x" /> Remove
                </Button>
              ) : null}
            </div>
            {news.under(line.id)}
          </div>
        );
      })}

      {closed ? null : note}
      {news.status}
      {closed ? null : (
        <span>
          <Button
            variant="secondary"
            onClick={() => onChange((now) => [...now, emptyLine(newLineId())])}
          >
            <Icon name="plus" /> Add line
          </Button>
        </span>
      )}
    </div>
  );
}
