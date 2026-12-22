"use client";

import { useRef, useState } from "react";
import { Button, Checkbox, Icon, Input, Select } from "@/components/ds";
import {
  formatMoney,
  type LineUnit,
  parseMoneyToCents,
} from "@/lib/invoice-format";

/** A line as the form holds it: every numeric field stays a string while the
 * owner is typing, so a half-typed "1." is never coerced into nonsense. */
export type EditorLine = {
  key: string;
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

export function emptyLine(key: string): EditorLine {
  return {
    key,
    qty: "1",
    unit: "ea",
    description: "",
    rate: "",
    taxable: true,
  };
}

/** A row with neither words nor a rate is a blank, and is not saved. */
export function isBlankLine(line: EditorLine): boolean {
  return line.description.trim() === "" && line.rate.trim() === "";
}

/** Never the same twice, even for two lines added in the same instant. */
export const newLineKey = () => `line-${crypto.randomUUID()}`;

const boxId = (line: EditorLine, box: "qty" | "desc" | "rate") =>
  `line-${line.key}-${box}`;

/** Why this line cannot be saved, and the id of the box to fix, or null. */
export function lineProblem(
  line: EditorLine,
): { id: string; problem: string } | null {
  if (isBlankLine(line)) return null;
  const qty = Number(line.qty);
  if (!Number.isFinite(qty) || qty < 0) {
    return {
      id: boxId(line, "qty"),
      problem: "Enter a quantity of zero or more.",
    };
  }
  if (line.description.trim() === "") {
    return {
      id: boxId(line, "desc"),
      problem: "Say what this price is for, or remove the line.",
    };
  }
  if (line.rate.trim() !== "" && parseMoneyToCents(line.rate) === null) {
    return { id: boxId(line, "rate"), problem: "Enter a price, like 95.00." };
  }
  return null;
}

/** The amount for a line, or null when the numbers are not yet usable. */
function lineAmountCentsOrNull(line: EditorLine): number | null {
  const qty = Number(line.qty);
  const rateCents = parseMoneyToCents(line.rate);
  if (!Number.isFinite(qty) || qty < 0 || rateCents === null) return null;
  return Math.round(qty * rateCents);
}

export type LineItemEditorProps = {
  lines: EditorLine[];
  /** Gets how to change the lines, not the new lines: two quick presses must
   * each work on what the one before left, not on what was last drawn. */
  onChange: (change: (lines: EditorLine[]) => EditorLine[]) => void;
  /** The configured shop rate, used only to prefill a new hourly line. */
  laborRate: number | null;
  /** Above 0 once a save was refused, so each line shows what is wrong. */
  reveal?: number;
};

export default function LineItemEditor({
  lines,
  onChange,
  laborRate,
  reveal = 0,
}: LineItemEditorProps) {
  const addButton = useRef<HTMLSpanElement>(null);

  const [said, setSaid] = useState("");

  const remove = (key: string, number: number) => {
    setSaid(`Line ${number} removed.`);
    onChange((now) =>
      now.length > 1 ? now.filter((line) => line.key !== key) : now,
    );
    // The button that was pressed goes with its line.
    addButton.current?.querySelector("button")?.focus();
  };

  const update = (index: number, patch: Partial<EditorLine>) => {
    const key = lines[index]?.key;
    onChange((now) =>
      now.map((line) => (line.key === key ? { ...line, ...patch } : line)),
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
    <div className="admin-lines">
      {lines.map((line, index) => {
        const amount = lineAmountCentsOrNull(line);
        const problem = reveal > 0 ? lineProblem(line) : null;
        const errorIn = (id: string) =>
          problem?.id === id ? problem.problem : undefined;
        return (
          // biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks to the grid.
          <div
            key={line.key}
            role="group"
            aria-label={`Line item ${index + 1}`}
            className="admin-line"
          >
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
                id={`line-${line.key}-unit`}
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
                value={line.rate}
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
              {lines.length > 1 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => remove(line.key, index + 1)}
                  ariaLabel={`Remove line ${index + 1}`}
                >
                  <Icon name="x" /> Remove
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}

      <span ref={addButton}>
        <Button
          variant="secondary"
          onClick={() => {
            setSaid("");
            onChange((now) => [...now, emptyLine(newLineKey())]);
          }}
        >
          <Icon name="plus" /> Add line
        </Button>
      </span>
      <p className="admin-sr-only" role="status">
        {said}
      </p>
    </div>
  );
}
