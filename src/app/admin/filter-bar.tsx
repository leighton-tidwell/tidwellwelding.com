"use client";

import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { Button, Icon, Input } from "@/components/ds";
import type { PutAway } from "../../../convex/lib/putAway";
import { formatDay } from "./figures";
import {
  type FilterSection,
  filterSections,
  sortSection,
} from "./filter-options";
import { focusScreenHeading } from "./focus";
import {
  type Active,
  activeFilters,
  cleared,
  type Facts,
  type Filters,
  heldBack,
  type ListConfig,
  resultsLine,
  settled,
  shownRows,
  tidy,
} from "./list-filters";
import { reasonText } from "./record-history";
import { EmptyState, LoadingState, PageHeader, StatusMark } from "./shell";

/**
 * A list screen: its heading, figures, search, filters, sort and archived
 * switch, and the rows that are left. One for every list. What a list can do is
 * in list-filters.ts, and what is picked is kept by the caller, in the address
 * (links.tsx).
 */

/** What the console gives a list so that its filters stay in the address. */
export type FilterProps = {
  /** What the list can do for the person signed in, from `configOf`. */
  config: ListConfig;
  filters: Filters;
  /** `typing` for a change on each key, which can come in bursts. */
  onFilters: (filters: Filters, how?: { typing: boolean }) => void;
};

/** Where the filters move from a sheet to a row of buttons. As in admin.css. */
const WIDE = "(min-width: 900px)";

/** More than anybody types to find one record. */
const SEARCH_MAX = 200;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Gives the focus to the first of these that can take it: which ones show
 * depends on the width. */
function focusFirst(...places: (HTMLElement | null | undefined)[]) {
  for (const place of places) {
    place?.focus();
    if (place && document.activeElement === place) return;
  }
}

export function FilteredList<Row>({
  config,
  filters: asked,
  onFilters,
  rows,
  facts,
  meta,
  aside,
  stats,
  side,
  empty,
  children,
}: FilterProps & {
  /** Undefined while they load. The newest first. */
  rows: readonly Row[] | undefined;
  /** What to search and filter a row by. Declare it outside the component:
   * every row is read again when it changes, or `rows` does. */
  facts: (row: Row) => Omit<Facts, "row">;
  /** Under the heading, and what goes at the end of it. */
  meta?: ReactNode;
  aside?: ReactNode;
  /** The figures of the whole list. They stay as they are under a filter. */
  stats?: ReactNode;
  /** The panel to start a new one with. It waits for the rows: what loads over
   * it would push it out from under a press. */
  side?: ReactNode;
  /** In place of the list when there never was one. */
  empty: ReactNode;
  children: (shown: Row[]) => ReactNode;
}) {
  const { many } = config;
  // Read once per mount: a range only has to be right to the day.
  const [now] = useState(() => Date.now());
  const all = useMemo(
    () => (rows ?? []).map((row): Facts<Row> => ({ row, ...facts(row) })),
    [rows, facts],
  );
  const loading = rows === undefined;
  const filters = loading ? asked : settled(config, all, asked);
  const stale = JSON.stringify(filters) !== JSON.stringify(asked);
  useEffect(() => {
    if (stale) onFilters(filters);
  }, [stale, filters, onFilters]);

  const archived = filters.archived === true;
  const shown = shownRows(config, all, filters);
  /** Changes the whole screen, so the focus starts over at its heading. */
  const showArchived = (on: boolean) => {
    flushSync(() =>
      onFilters(tidy(config, { ...filters, archived: on || undefined })),
    );
    focusScreenHeading();
  };

  return (
    <>
      <PageHeader
        title={archived ? `Archived ${many}` : capital(many)}
        meta={meta}
        aside={aside}
      />
      {archived ? (
        <div className="adm-archive-note">
          <Icon name="archive" size={20} strokeWidth={1.75} />
          <p>
            <strong>You are looking at archived {many}.</strong> They are left
            out of the normal lists, totals and charts.{" "}
            <button
              type="button"
              className="admin-linkish"
              data-harmless
              onClick={() => showArchived(false)}
            >
              Back to {many}
            </button>
          </p>
        </div>
      ) : (
        stats
      )}
      {loading || (all.length === 0 && !archived) ? null : (
        <FilterBar
          config={config}
          rows={all}
          shown={shown}
          filters={filters}
          onFilters={onFilters}
          now={now}
        />
      )}
      <div
        className={
          side ? `adm-split${archived ? " adm-split--alone" : ""}` : undefined
        }
      >
        <div className="adm-split__main">
          {loading ? (
            <LoadingState />
          ) : shown.length > 0 ? (
            <div className={archived ? "adm-put-away" : undefined}>
              {children(shown.map(({ row }) => row))}
            </div>
          ) : all.length === 0 && !archived ? (
            empty
          ) : (
            <Nothing
              config={config}
              rows={all}
              filters={filters}
              onOther={() => showArchived(!archived)}
              onClear={() => {
                flushSync(() => onFilters(cleared(filters)));
                focusScreenHeading();
              }}
            />
          )}
        </div>
        {loading ? null : side}
      </div>
    </>
  );
}

/** A row's own status, and beside it that it is put away. */
export function RowMarks({
  archived,
  children,
}: {
  archived: boolean;
  children?: ReactNode;
}) {
  return (
    <span className="admin-row__marks">
      {children}
      {archived ? <StatusMark status="archived" /> : null}
    </span>
  );
}

/** When a row was put away, by whom and why, under what it is. */
export function ArchivedOn({ away }: { away: PutAway | undefined }) {
  if (!away) return null;
  const { at, by, reason } = away;
  return (
    <>
      <span className="admin-row__meta admin-row__put-away">
        <Icon name="archive" size={14} />{" "}
        <span>
          <span className="adm-nowrap">
            {at === null
              ? "Archived, date not recorded"
              : `Archived ${formatDay(at)}`}
          </span>
          {by ? ` by ${by}` : ""}
        </span>
      </span>
      {reason === null ? null : (
        <span className="admin-row__meta">Reason: {reasonText(reason)}</span>
      )}
    </>
  );
}

/** A search as the empty list repeats it: a pasted page of text would fill the
 * screen. */
function briefly(search: string) {
  const text = search.trim();
  return text.length > 60 ? `${text.slice(0, 60).trimEnd()}…` : text;
}

/** Says what hid every row, with the ways out: no filters, or the records on
 * the other side of the archived switch. */
function Nothing({
  config,
  rows,
  filters,
  onOther,
  onClear,
}: {
  config: ListConfig;
  rows: readonly Facts[];
  filters: Filters;
  onOther: () => void;
  onClear: () => void;
}) {
  const { many } = config;
  const { q, sort: _, archived, ...picked } = filters;
  const kind = archived ? `archived ${many}` : many;
  const narrowed = Object.keys(picked).length > 0;
  if (!q && !narrowed) {
    return archived ? (
      <EmptyState title={`No ${kind}`}>
        When somebody archives one, it moves here and can be brought back.
      </EmptyState>
    ) : (
      <EmptyState title={`No ${many} in use`}>
        Every one is archived{config.heldBack ? ` or ${config.heldBack}` : ""}.
      </EmptyState>
    );
  }
  const others = config.archive
    ? shownRows(config, rows, {
        ...filters,
        archived: archived ? undefined : true,
      }).length
    : 0;
  return (
    <EmptyState title={`No ${kind} match`}>
      <p>
        {q ? `Nothing for “${briefly(q)}”` : "These filters hide everything"}
        {q && narrowed ? " with these filters" : ""}.
      </p>
      <Button variant="secondary" size="sm" onClick={onClear} harmless>
        Clear all
      </Button>{" "}
      {others > 0 ? (
        <Button variant="secondary" size="sm" onClick={onOther} harmless>
          Show {others} {archived ? "not archived" : "archived"}{" "}
          {others === 1 ? "match" : "matches"}
        </Button>
      ) : null}
    </EmptyState>
  );
}

function FilterBar({
  config,
  rows,
  shown,
  filters,
  onFilters,
  now,
}: FilterProps & {
  rows: readonly Facts[];
  shown: readonly Facts[];
  now: number;
}) {
  const { many, finds, heldBack: held } = config;
  const bar = useRef<HTMLElement>(null);
  const [sheet, setSheet] = useState(false);
  const change = (next: Filters) => onFilters(tidy(config, next));
  const options = { config, rows, filters, onChange: change };
  const sections = filterSections({ ...options, now });
  const sort = sortSection(options);
  const active = activeFilters(config, rows, filters, now);
  const missing = heldBack(config, rows, filters);
  const said = resultsLine(config, rows, shown, filters);
  const clearable = active.length + (filters.q ? 1 : 0);

  const searchBox = () => bar.current?.querySelector("input");
  const sheetButton = () =>
    bar.current?.querySelector<HTMLElement>(".adm-filters__open");
  const clear = () => {
    onFilters(cleared(filters));
    // On a phone the search box would bring the keyboard up.
    focusFirst(sheetButton(), searchBox());
  };
  const archivedSwitch = config.archive ? (
    <button
      type="button"
      role="switch"
      aria-checked={filters.archived === true}
      className="adm-filter__button adm-switch"
      data-harmless
      onClick={() =>
        change({ ...filters, archived: filters.archived ? undefined : true })
      }
    >
      <span className="adm-switch__track" aria-hidden="true" />
      Archived{" "}
      <span className="adm-option__count">
        {rows.filter((row) => row.archived).length}
      </span>
    </button>
  ) : null;

  return (
    <search className="adm-filters" aria-label={`Find ${many}`} ref={bar}>
      <div className="adm-filters__bar">
        <div className="adm-filters__search adm-label-hidden">
          <Input
            label={`Search ${many}`}
            placeholder={finds}
            adornment={<Icon name="search" size={18} />}
            autoComplete="off"
            maxLength={SEARCH_MAX}
            value={filters.q ?? ""}
            onChange={(q) =>
              onFilters(tidy(config, { ...filters, q }), { typing: true })
            }
          />
          {filters.q ? (
            <button
              type="button"
              className="adm-filters__x"
              aria-label="Clear search"
              data-harmless
              onClick={() => {
                change({ ...filters, q: undefined });
                searchBox()?.focus();
              }}
            >
              <Icon name="x" size={18} />
            </button>
          ) : null}
        </div>
        <div className="adm-filters__row">
          {sections.map((section) => (
            <Menu key={section.key} section={section} />
          ))}
          <div className="adm-filters__end">
            {sort ? <Menu section={sort} /> : null}
            {archivedSwitch}
          </div>
        </div>
      </div>
      <div className="adm-filters__foot">
        {sections.length > 0 || sort || archivedSwitch ? (
          <button
            type="button"
            className="adm-filter__button adm-filters__open"
            aria-haspopup="dialog"
            data-harmless
            onClick={() => setSheet(true)}
          >
            <Icon name="sliders-horizontal" size={18} /> Filters
            {active.length > 0 ? (
              <>
                {" "}
                <span className="adm-filters__badge">{active.length}</span>{" "}
                <span className="admin-sr-only">on</span>
              </>
            ) : null}
          </button>
        ) : null}
        <div className="adm-filters__count">
          <p role="status">
            {said}
            {missing > 0 ? (
              <>
                <span className="adm-filters__and"> · </span>
                <span className="adm-nowrap">
                  {missing} {held} not shown
                </span>
              </>
            ) : null}
          </p>
          {held && missing > 0 ? (
            <>
              {"\u00a0"}
              <button
                type="button"
                className="admin-linkish"
                aria-label={`Show ${held} ${many}`}
                data-harmless
                onClick={() => {
                  change({ ...filters, status: [held] });
                  focusFirst(sheetButton(), firstMenu(bar.current));
                }}
              >
                Show
              </button>
            </>
          ) : null}
        </div>
        <Chips
          active={active}
          onRemove={onFilters}
          onLast={() => focusFirst(sheetButton(), firstMenu(bar.current))}
        >
          {/* An empty list has its own, in the middle of the screen. */}
          {clearable > 0 && shown.length > 0 ? (
            <li className={clearable === 1 ? "adm-filters__one" : undefined}>
              <button
                type="button"
                className="admin-linkish"
                data-harmless
                onClick={clear}
              >
                Clear all
              </button>
            </li>
          ) : null}
        </Chips>
      </div>
      {sheet ? (
        <Sheet
          title={`Filter ${filters.archived ? "archived " : ""}${many}`}
          sections={sort ? [...sections, sort] : sections}
          opened={[
            ...sections.filter((section) => section.active),
            ...(sort && filters.sort ? [sort] : []),
          ].map(({ key }) => key)}
          found={
            shown.length === 0
              ? "None match, close"
              : `Show ${shown.length} ${lastWord(shown.length === 1 ? config.one : many)}`
          }
          said={said}
          onClear={() => onFilters(cleared(filters))}
          onClose={() => {
            setSheet(false);
            // The button that had the focus before is not there any more.
            if (window.matchMedia(WIDE).matches)
              firstMenu(bar.current)?.focus();
          }}
        >
          {archivedSwitch}
        </Sheet>
      ) : null}
    </search>
  );
}

/** "requests" of "quote requests", so that a button fits a small phone. */
const lastWord = (noun: string) => noun.slice(noun.lastIndexOf(" ") + 1);

const firstMenu = (bar: HTMLElement | null) =>
  bar?.querySelector<HTMLElement>(".adm-filters__row button");

/** The filters that are on, each with a press to take it off. */
function Chips({
  active,
  onRemove,
  onLast,
  children,
}: {
  active: Active[];
  onRemove: (without: Filters) => void;
  /** Finds the focus a place once no chip is left. */
  onLast: () => void;
  /** The way to take them all off. */
  children: ReactNode;
}) {
  if (active.length === 0 && !children) return null;
  return (
    <ul aria-label="Filters on">
      {active.map(({ key, label, without }) => (
        <li key={key}>
          <button
            type="button"
            className="adm-filters__chip"
            data-harmless
            aria-label={`Remove filter: ${label}`}
            onClick={({ currentTarget }) => {
              // This one is gone once the list has changed.
              const item = currentTarget.closest("li");
              const next = [
                item?.nextElementSibling,
                item?.previousElementSibling,
              ]
                .map((near) =>
                  near?.querySelector<HTMLElement>(".adm-filters__chip"),
                )
                .find(Boolean);
              if (next) next.focus();
              else onLast();
              onRemove(without);
            }}
          >
            {label} <Icon name="x" size={14} />
          </button>
        </li>
      ))}
      {children}
    </ul>
  );
}

/** What a filter's button says: its name, and what is picked in it. */
function Words({ section: { label, value } }: { section: FilterSection }) {
  return value ? (
    <>
      <span className="adm-filter__name">{label}:</span>{" "}
      <span className="adm-filter__value">{value}</span>
    </>
  ) : (
    label
  );
}

/** A button that opens a small panel of choices under it. Escape, or a press
 * or a Tab outside it, closes it. */
function Menu({ section }: { section: FilterSection }) {
  const [open, setOpen] = useState(false);
  // Under the end of its button, where it would run off the page.
  const [toEnd, setToEnd] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !panel.current) return setToEnd(false);
    const { right, top } = panel.current.getBoundingClientRect();
    setToEnd(right > document.documentElement.clientWidth - 16);
    // Ends inside the window, unless that leaves too little to choose from.
    const room = window.innerHeight - top - 16;
    panel.current.style.maxHeight = `${Math.min(420, Math.max(240, room))}px`;
    if (room < 240) panel.current.scrollIntoView({ block: "nearest" });
  }, [open]);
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
      className="adm-filter"
      ref={box}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        box.current?.querySelector("button")?.focus();
      }}
    >
      <button
        type="button"
        className={
          section.active
            ? "adm-filter__button adm-filter__button--on"
            : "adm-filter__button"
        }
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-harmless
        onClick={() => setOpen(!open)}
      >
        <Words section={section} />
        <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />
      </button>
      {open ? (
        <div
          className={
            toEnd
              ? "adm-filter__panel adm-filter__panel--end"
              : "adm-filter__panel"
          }
          id={id}
          ref={panel}
        >
          {section.body()}
        </div>
      ) : null}
    </div>
  );
}

/** Every filter in one sheet, for a phone. The list behind it follows at once,
 * so its last button only closes it. */
function Sheet({
  title,
  sections,
  opened,
  found,
  said,
  onClear,
  onClose,
  children,
}: {
  title: string;
  sections: FilterSection[];
  /** The ones to start open: those with something picked. */
  opened: string[];
  /** What the list shows now, short on the button and in full read aloud: the
   * line over the list cannot be heard while this covers it. */
  found: string;
  said: string;
  onClear: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [open, setOpen] = useState<readonly string[]>(opened);
  // Clearing starts the choices over: date boxes and what is half typed go too.
  const [clears, setClears] = useState(0);
  useEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal();
    // A phone turned on its side can be wide enough for the buttons.
    const wide = window.matchMedia(WIDE);
    const onWide = () => dialog.current?.close();
    wide.addEventListener("change", onWide);
    return () => wide.removeEventListener("change", onWide);
  }, []);
  const close = () => dialog.current?.close();
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a press beside the sheet closes it. Escape does the same for a keyboard.
    <dialog
      ref={dialog}
      className="adm-sheet"
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      onClick={({ target }) => {
        if (target === dialog.current) close();
      }}
    >
      <div className="adm-sheet__head">
        <h2 id={`${id}-title`}>{title}</h2>
        <button
          type="button"
          className="adm-filters__x"
          aria-label="Close filters"
          data-harmless
          onClick={close}
        >
          <Icon name="x" size={20} />
        </button>
      </div>
      <div className="adm-sheet__body">
        {sections.map((section) => {
          const { key, body } = section;
          const on = open.includes(key);
          return (
            <section key={key}>
              <h3>
                <button
                  type="button"
                  className="adm-sheet__section"
                  aria-expanded={on}
                  aria-controls={on ? `${id}-${key}` : undefined}
                  data-harmless
                  onClick={() =>
                    setOpen(
                      on ? open.filter((one) => one !== key) : [...open, key],
                    )
                  }
                >
                  <Words section={section} />
                  <Icon name={on ? "chevron-up" : "chevron-down"} size={16} />
                </button>
              </h3>
              {on ? (
                <div
                  className="adm-sheet__options"
                  id={`${id}-${key}`}
                  key={clears}
                >
                  {body()}
                </div>
              ) : null}
            </section>
          );
        })}
        {children}
      </div>
      <p role="status" className="admin-sr-only">
        {said}
      </p>
      <div className="adm-sheet__foot">
        <Button
          variant="secondary"
          onClick={() => {
            setClears(clears + 1);
            onClear();
          }}
          harmless
        >
          Clear all
        </Button>
        <Button onClick={close} harmless>
          {found}
        </Button>
      </div>
    </dialog>
  );
}
