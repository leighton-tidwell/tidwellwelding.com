"use client";

import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button, Checkbox, Icon, Input, Select } from "@/components/ds";
import { dayProblem, MAX_DAY, MIN_DAY } from "../../../convex/lib/dates";
import DateField from "./date-field";
import {
  activeFilters,
  configOf,
  customerChoices,
  type Facts,
  type Filters,
  type ListName,
  quickRanges,
  type Sort,
  settled,
  shownRows,
  statusChoices,
  tidy,
  totalOf,
} from "./list-filters";
import { countOf, EmptyState } from "./shell";

/**
 * A list with its search, filters, sort and archived switch over it: one bar
 * for every list, which shows what list-filters.ts says that list can do. What
 * is picked is kept by the caller, in the address (links.tsx).
 */

/** What the console gives a list so that its filters stay in the address. */
export type FilterProps = {
  filters: Filters;
  /** `typing` for a change on each key, which can come in bursts. */
  onFilters: (filters: Filters, how?: { typing: boolean }) => void;
  /** Only who may archive these finds the archived ones. */
  canArchive: boolean;
};

export function FilteredList<Row>({
  list,
  rows,
  facts,
  filters: asked,
  onFilters,
  canArchive,
  children,
}: FilterProps & {
  list: ListName;
  rows: readonly Row[];
  /** What to search and filter a row by. Declare it outside the component:
   * every row is read again when it changes, or `rows` does. */
  facts: (row: Row) => Omit<Facts, "row">;
  children: (shown: Row[]) => ReactNode;
}) {
  const { one, many, finds, statuses, byCustomer, date, sorts } =
    configOf(list);
  const all = useMemo(
    () => rows.map((row): Facts<Row> => ({ row, ...facts(row) })),
    [rows, facts],
  );
  const filters = settled(list, all, asked);
  const stale = JSON.stringify(filters) !== JSON.stringify(asked);
  useEffect(() => {
    if (stale) onFilters(filters);
  }, [stale, filters, onFilters]);

  const shown = shownRows(list, all, filters);
  const active = activeFilters(list, all, filters);
  const total = totalOf(all, filters);
  const narrowed = active.length > 0 || filters.q !== undefined;
  const [open, setOpen] = useState(false);
  const barId = useId();
  const result = useRef<HTMLParagraphElement>(null);
  const change = (next: Filters) => onFilters(tidy(list, next));
  /** For a button that is gone once pressed: the count of what is left takes
   * the focus, and is read out. */
  const takeOff = (next: Filters) => {
    onFilters(next);
    result.current?.focus();
  };
  const kind = filters.archived ? `archived ${one}` : one;
  const behindButton = active.length + (filters.archived ? 1 : 0);

  return (
    <div className="adm-finder">
      <search className="adm-finder__bar" aria-label={`Find ${many}`}>
        <Input
          label={`Search ${many}`}
          placeholder={finds}
          adornment={<Icon name="search" size={16} />}
          autoComplete="off"
          value={filters.q ?? ""}
          onChange={(q) =>
            onFilters(tidy(list, { ...filters, q }), { typing: true })
          }
        />
        <span className="adm-finder__toggle">
          <Button
            variant="secondary"
            ariaExpanded={open}
            ariaControls={barId}
            onClick={() => setOpen(!open)}
            harmless
          >
            <Icon name="filter" size={16} /> Filters
            {behindButton > 0 ? ` (${behindButton})` : ""}
          </Button>
        </span>
        <div
          id={barId}
          className={
            open
              ? "adm-finder__more adm-finder__more--open"
              : "adm-finder__more"
          }
        >
          {statuses ? (
            <Menu label="Status" picked={filters.status?.length ?? 0}>
              {statusChoices(list, all, filters).map(
                ({ value, label, count }) => (
                  <Checkbox
                    key={value}
                    label={
                      <>
                        {label}{" "}
                        <span className="adm-finder__count">{count}</span>
                      </>
                    }
                    checked={filters.status?.includes(value) ?? false}
                    onChange={(on) => {
                      const others = (filters.status ?? []).filter(
                        (picked) => picked !== value,
                      );
                      change({
                        ...filters,
                        status: on ? [...others, value] : others,
                      });
                    }}
                  />
                ),
              )}
            </Menu>
          ) : null}
          {byCustomer ? (
            <Select
              label="Customer"
              value={filters.customer ?? ""}
              options={[
                { value: "", label: "All customers" },
                ...customerChoices(all),
              ]}
              onChange={(customer) => change({ ...filters, customer })}
            />
          ) : null}
          {date ? (
            <Menu label={date} picked={filters.from || filters.to ? 1 : 0}>
              <Dates filters={filters} onChange={change} />
            </Menu>
          ) : null}
          <Select
            label="Sort"
            value={filters.sort ?? sorts[0]?.value}
            options={[...sorts]}
            onChange={(sort) => change({ ...filters, sort: sort as Sort })}
          />
          {canArchive ? (
            <Checkbox
              label="Archived only"
              checked={filters.archived ?? false}
              onChange={(on) =>
                change({ ...filters, archived: on || undefined })
              }
            />
          ) : null}
        </div>
      </search>
      {filters.archived ? (
        <p className="adm-archived">
          These are archived {many}, not the ones in use.{" "}
          <button
            type="button"
            className="admin-linkish"
            data-harmless
            onClick={() =>
              takeOff(tidy(list, { ...filters, archived: undefined }))
            }
          >
            Back to {many} in use
          </button>
        </p>
      ) : null}
      <div className="adm-finder__state">
        <p role="status" ref={result} tabIndex={-1}>
          {narrowed
            ? `${shown.length} of ${countOf(total, kind)}`
            : countOf(total, kind)}
        </p>
        {active.length > 0 ? (
          <ul aria-label="Filters on">
            {active.map(({ key, label, without }) => (
              <li key={key}>
                <button
                  type="button"
                  className="adm-finder__chip"
                  data-harmless
                  aria-label={`Remove filter: ${label}`}
                  onClick={() => takeOff(without)}
                >
                  {label} <Icon name="x" size={14} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {Object.keys(filters).length > 0 && shown.length > 0 ? (
          <button
            type="button"
            className="admin-linkish"
            data-harmless
            onClick={() => takeOff({})}
          >
            Clear
          </button>
        ) : null}
      </div>
      {shown.length > 0 ? (
        children(shown.map(({ row }) => row))
      ) : (
        <Nothing
          list={list}
          filters={filters}
          by={active.map(({ label }) => label)}
          onClear={() => takeOff({})}
        />
      )}
    </div>
  );
}

/** Says what hid every row, with the way out. */
function Nothing({
  list,
  filters,
  by,
  onClear,
}: {
  list: ListName;
  filters: Filters;
  by: string[];
  onClear: () => void;
}) {
  const { many } = configOf(list);
  const kind = filters.archived ? `archived ${many}` : many;
  const why = [...(filters.q ? [`“${filters.q.trim()}”`] : []), ...by];
  if (why.length === 0) {
    return filters.archived ? (
      <EmptyState title="Nothing archived">
        <Button variant="secondary" size="sm" onClick={onClear} harmless>
          Show the {many} in use
        </Button>
      </EmptyState>
    ) : (
      <EmptyState title={`No ${many} in use`}>
        {list === "invoices"
          ? "Every one is archived or void. Pick the Void status to see the void ones."
          : "Every one is archived."}
      </EmptyState>
    );
  }
  return (
    <EmptyState title={`No ${kind} match`}>
      <p>You are looking for: {why.join(", ")}.</p>
      <Button variant="secondary" size="sm" onClick={onClear} harmless>
        Clear search and filters
      </Button>
    </EmptyState>
  );
}

/** A button that opens a small panel of choices under it. Escape, or a press
 * or a Tab outside it, closes it. */
function Menu({
  label,
  picked,
  children,
}: {
  label: string;
  /** How many are picked in it. */
  picked: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onAway = ({ target }: Event) => {
      if (target instanceof Node && !box.current?.contains(target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", onAway);
    document.addEventListener("focusin", onAway);
    return () => {
      document.removeEventListener("pointerdown", onAway);
      document.removeEventListener("focusin", onAway);
    };
  }, [open]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape is heard here from whichever control inside has the focus.
    <div
      className="adm-menu"
      ref={box}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        box.current?.querySelector("button")?.focus();
      }}
    >
      <Button
        variant="secondary"
        ariaExpanded={open}
        ariaControls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        harmless
      >
        {label}
        {picked > 0 ? ` (${picked})` : ""}{" "}
        <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />
      </Button>
      {open ? (
        // biome-ignore lint/a11y/useSemanticElements: role=group is valid; <fieldset> brings UA layout quirks to the panel.
        <div
          className="adm-menu__panel"
          id={id}
          role="group"
          aria-label={label}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

function Dates({
  filters,
  onChange,
}: {
  filters: Filters;
  onChange: (filters: Filters) => void;
}) {
  const { from, to } = filters;
  return (
    <>
      <div className="adm-menu__quick">
        {quickRanges(Date.now()).map((range) => (
          <Button
            key={range.label}
            size="sm"
            variant="secondary"
            ariaPressed={from === range.from && to === range.to}
            onClick={() =>
              onChange({ ...filters, from: range.from, to: range.to })
            }
            harmless
          >
            {range.label}
          </Button>
        ))}
      </div>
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
  // Picked with a quick choice, or taken off, since.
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
