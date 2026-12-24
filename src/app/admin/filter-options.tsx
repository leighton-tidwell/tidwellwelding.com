"use client";

import { type ReactNode, useId, useState } from "react";
import { Checkbox, Icon, Input } from "@/components/ds";
import { dayProblem, MAX_DAY, MIN_DAY } from "../../../convex/lib/dates";
import DateField from "./date-field";
import {
  type Choice,
  choicesOf,
  daysLabel,
  type Facts,
  type Filters,
  LATENESS,
  type Lateness,
  type ListConfig,
  type ListPick,
  matcher,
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
    const value = daysLabel(filters, now);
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
      {shown.length === 0 ? (
        <p className="adm-options__none">
          No {label.toLowerCase()} by that name.
        </p>
      ) : null}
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

function Dates({
  config,
  filters,
  now,
  onChange,
}: OptionsProps & { now: number }) {
  const { from, to } = filters;
  const ranges = quickRanges(now);
  const named = ranges.find((r) => r.from === from && r.to === to)?.label;
  // Kept, so the boxes stay while a day in them is cleared or typed again, or
  // when the two happen to be one of the ranges. Clearing the filters closes
  // the panel or starts it over (filter-bar.tsx), which forgets this.
  const [own, setOwn] = useState(named === undefined && Boolean(from || to));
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
          setOwn(value === OWN);
          if (value === OWN) return;
          const range = ranges.find(({ label }) => label === value);
          onChange({ ...filters, from: range?.from, to: range?.to });
        }}
      />
      {picked === OWN ? (
        <div className="adm-options__days">
          <Day
            label="From"
            value={from}
            onChange={(day) => onChange({ ...filters, from: day })}
          />
          <Day
            label="To"
            value={to}
            notBefore={from}
            onChange={(day) => onChange({ ...filters, to: day })}
          />
        </div>
      ) : null}
    </>
  );
}

/** One end of the range. What is typed stays in the box, and the list follows
 * once it is a date it can use. */
function Day({
  label,
  value = "",
  notBefore,
  onChange,
}: {
  label: string;
  value?: string;
  notBefore?: string;
  onChange: (day: string | undefined) => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState(value);
  const [was, setWas] = useState(value);
  // Taken off since, with its chip.
  if (was !== value) {
    setWas(value);
    setTyped(value);
  }
  const problemOf = (day: string) =>
    dayProblem(day, {
      notBefore: notBefore
        ? { day: notBefore, message: "Pick the first day or a later one." }
        : undefined,
    });
  return (
    <DateField
      id={id}
      label={label}
      value={typed}
      min={notBefore ?? MIN_DAY}
      max={MAX_DAY}
      problem={problemOf(typed)}
      onChange={(day) => {
        setTyped(day);
        if (problemOf(day) === null) onChange(day || undefined);
      }}
    />
  );
}
