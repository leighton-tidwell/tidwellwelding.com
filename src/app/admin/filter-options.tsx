"use client";

import { type ReactNode, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Checkbox, Icon, Input } from "@/components/ds";
import {
  type DayRule,
  dayProblem,
  dayToInstant,
  MAX_DAY,
  MIN_DAY,
} from "../../../convex/lib/dates";
import { LATENESS, type Lateness } from "../../../convex/lib/documentStatus";
import DateField from "./date-field";
import { formatDay } from "./figures";
import {
  type Choice,
  choicesOf,
  daysLabel,
  type Facts,
  type Filters,
  isBackwards,
  type ListConfig,
  type ListPick,
  matcher,
  namedRange,
  pickedLabel,
  quickRanges,
  type Sort,
  saysHowLate,
  textOf,
} from "./list-filters";

/** What there is to pick in one filter: the same in a panel under its button
 * as in the sheet a phone gets (filter-bar.tsx). */
export type FilterSection = {
  key: string;
  label: string;
  /** What is picked, in words. */
  value?: string;
  /** Whether it hides rows now. */
  active: boolean;
  body: () => ReactNode;
};

/** Up to this many are found faster by looking. */
const LOOK_THROUGH = 8;

type OptionsProps = {
  config: ListConfig;
  rows: readonly Facts[];
  filters: Filters;
  onChange: (filters: Filters) => void;
};

/** The filters of a list, in the order they stand. */
export function filterSections(
  props: OptionsProps & { now: number },
): FilterSection[] {
  const { config, rows, filters, now } = props;
  const sections = config.picks.map((pick): FilterSection => {
    const value = pickedLabel(pick, rows, filters);
    return {
      key: pick.key,
      label: pick.label,
      value,
      active: value !== undefined,
      body: () => <Picks {...props} pick={pick} />,
    };
  });
  if (config.date) {
    const value = daysLabel(config, filters, now);
    sections.push({
      key: "date",
      label: config.date,
      value,
      active: value !== undefined,
      body: () => <Dates {...props} />,
    });
  }
  return sections;
}

/** The order. It hides nothing, so it is never "active". Nothing to pick from
 * is no section. */
export function sortSection({
  config: { sorts },
  filters,
  onChange,
}: OptionsProps): FilterSection | undefined {
  const [first] = sorts;
  if (!first || sorts.length < 2) return undefined;
  const picked = filters.sort ?? first.value;
  return {
    key: "sort",
    label: "Sort",
    value: sorts.find(({ value }) => value === picked)?.label,
    active: false,
    body: () => (
      <Radios
        label="Sort"
        choices={sorts}
        picked={picked}
        onPick={(sort) => onChange({ ...filters, sort: sort as Sort })}
      />
    ),
  };
}

/** Several at once, each with how many it would show. */
function Picks({
  config,
  pick,
  rows,
  filters,
  onChange,
}: OptionsProps & { pick: ListPick }) {
  const { key, label } = pick;
  const [typed, setTyped] = useState("");
  const all = choicesOf(config, pick, rows, filters);
  const found = matcher(typed);
  const shown = all.filter((choice) => found(textOf([choice.label])));
  const picked = filters[key] ?? [];
  return (
    // biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks to the panel.
    <div role="group" aria-label={label} className="adm-options">
      {all.length > LOOK_THROUGH ? (
        <div className="adm-options__find adm-label-hidden">
          <Input
            label={`Find a ${label.toLowerCase()}`}
            placeholder={`Find a ${label.toLowerCase()}`}
            adornment={<Icon name="search" size={16} />}
            autoComplete="off"
            value={typed}
            onChange={setTyped}
          />
        </div>
      ) : null}
      {shown.map(({ value, label, count }) => {
        const on = picked.includes(value);
        return (
          <div key={value}>
            <Checkbox
              className={
                count === 0 && !on
                  ? "adm-option adm-option--none"
                  : "adm-option"
              }
              label={
                <>
                  <span className="adm-option__label">{label}</span>{" "}
                  <span className="adm-option__count">{count}</span>
                </>
              }
              checked={on}
              onChange={(now) =>
                onChange({
                  ...filters,
                  [key]: now
                    ? [...picked, value]
                    : picked.filter((one) => one !== value),
                })
              }
            />
            {key === "status" &&
            value === "overdue" &&
            saysHowLate(config, filters) ? (
              <div className="adm-options__sub">
                <Radios
                  label="How late"
                  choices={[{ value: "", label: "Any time late" }, ...LATENESS]}
                  picked={filters.late ?? ""}
                  onPick={(late) =>
                    onChange({
                      ...filters,
                      late: (late || undefined) as Lateness | undefined,
                    })
                  }
                />
              </div>
            ) : null}
          </div>
        );
      })}
      <p className="adm-options__none" role="status">
        {shown.length === 0 ? `No ${label.toLowerCase()} by that name.` : ""}
      </p>
    </div>
  );
}

/** One of a few. */
function Radios({
  label,
  choices,
  picked,
  onPick,
}: {
  label: string;
  choices: readonly Choice[];
  picked: string;
  onPick: (value: string) => void;
}) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label}>
      {choices.map(({ value, label }) => (
        <label className="adm-option adm-radio" key={value}>
          <input
            type="radio"
            name={name}
            value={value}
            checked={value === picked}
            onChange={() => onPick(value)}
          />
          <span className="adm-option__label">{label}</span>
        </label>
      ))}
    </div>
  );
}

const ANY = "any";
const OWN = "own";

type End = "from" | "to";

const say = (day: string) => formatDay(dayToInstant(day) as number);

const good = (day: string) =>
  day !== "" && dayProblem(day) === null ? day : undefined;

/** What is typed in the two boxes stays there, and the list follows once it is
 * a range it can use. */
function Dates({
  config,
  filters,
  now,
  onChange,
}: OptionsProps & { now: number }) {
  const id = useId();
  const { from, to } = filters;
  const ranges = quickRanges(config, now);
  const named = namedRange(ranges, filters)?.label;
  // Kept, so the boxes stay while a day in them is cleared or typed again, or
  // when the two happen to be one of the ranges. Clearing the filters closes
  // the panel or starts it over (filter-bar.tsx), which forgets this.
  const [own, setOwn] = useState(named === undefined && Boolean(from || to));
  const boxes = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState({ from: from ?? "", to: to ?? "" });
  /** The box that says so when the two are not in order. */
  const [last, setLast] = useState<End>("from");
  const [was, setWas] = useState({ from, to });
  /** The days the list goes back to when one is refused: those on the way into
   * the box, or the last ones noted since (see `type`). */
  const entered = useRef({ from, to });
  // Taken off since, with its chip.
  if (was.from !== from || was.to !== to) {
    setWas({ from, to });
    setTyped({ from: from ?? "", to: to ?? "" });
  }

  const type = (end: End, day: string) => {
    const days = { ...typed, [end]: day };
    setTyped(days);
    setLast(end);
    // A day is typed a digit at a time, so the "2" of "20" was used already.
    // One that is refused goes back to what was there before the first digit.
    const usable = (one: End) =>
      dayProblem(days[one]) === null
        ? days[one] || undefined
        : entered.current[one];
    const range = { from: usable("from"), to: usable("to") };
    const next = isBackwards(range) ? entered.current : range;
    // A day is noted when its year differs from the one the box held a key
    // before. A box with no day, or one that does not exist, has no year, so
    // the next value is not noted. That can include February 29 typed by its
    // year, when the year one digit short has none (202, for 2028).
    const before = /^\d{4}(?=-)/.exec(typed[end])?.[0];
    if (good(day) && before && before !== day.slice(0, 4)) {
      entered.current = next;
    }
    setWas(next);
    onChange({ ...filters, past: undefined, ...next });
  };
  const box = (end: End, label: string) => {
    const first = end === "to" ? good(typed.from) : undefined;
    const final = end === "from" ? good(typed.to) : undefined;
    const order: DayRule = {};
    if (first) {
      const message = `Pick ${say(first)} or a later day.`;
      order.notBefore = { day: first, message };
    }
    if (final) {
      const message = `Pick ${say(final)} or an earlier day.`;
      order.notAfter = { day: final, message };
    }
    return (
      <DateField
        id={`${id}-${end}`}
        label={label}
        value={typed[end]}
        min={first ?? MIN_DAY}
        max={final ?? MAX_DAY}
        problem={dayProblem(typed[end], end === last ? order : {})}
        // A link can hold two that are not in order.
        reveal={isBackwards(filters) ? 1 : 0}
        onChange={(day) => type(end, day)}
      />
    );
  };

  const picked = own ? OWN : (named ?? ANY);
  return (
    <>
      <Radios
        label={config.date ?? ""}
        choices={[
          { value: ANY, label: "Any time" },
          ...ranges.map(({ label }) => ({ value: label, label })),
          { value: OWN, label: "Pick dates" },
        ]}
        picked={picked}
        onPick={(value) => {
          if (value === OWN) {
            flushSync(() => setOwn(true));
            // They open below the fold on a short phone. The focus stays, so
            // that no keyboard comes up.
            boxes.current?.scrollIntoView({ block: "nearest" });
            // The boxes are empty, so the list can't stay at the late ones.
            if (filters.past) onChange({ ...filters, past: undefined });
            return;
          }
          setOwn(false);
          const range = ranges.find(({ label }) => label === value);
          // Nothing refused is kept, or it would come back unexplained.
          setTyped({ from: range?.from ?? "", to: range?.to ?? "" });
          onChange({
            ...filters,
            past: range?.past,
            from: range?.from,
            to: range?.to,
          });
        }}
      />
      {picked === OWN ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: only notes that a box inside took the focus; there is nothing to press.
        <div
          className="adm-options__days"
          ref={boxes}
          onFocus={() => {
            entered.current = { from, to };
          }}
        >
          {box("from", "From")}
          {box("to", "To")}
        </div>
      ) : null}
    </>
  );
}
