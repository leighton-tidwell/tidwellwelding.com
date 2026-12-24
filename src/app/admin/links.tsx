"use client";

import {
  createLoader,
  createParser,
  createSerializer,
  parseAsArrayOf,
  parseAsBoolean,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs/server";
import type { ComponentProps } from "react";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import type { Id } from "../../../convex/_generated/dataModel";
import { shopWeekStart } from "../../../convex/lib/timesheet";
import {
  type Filters,
  LISTS,
  type ListName,
  SORTS,
  tidy,
} from "./list-filters";
import type { SectionId } from "./nav";

export type View =
  | ({ name: "jobs" } & Filters)
  | { name: "job"; id: Id<"jobs"> }
  | { name: "archiveJob"; id: Id<"jobs"> }
  | ({ name: "invoices" } & Filters)
  | { name: "invoice"; id: Id<"invoices"> }
  | ({ name: "requests" } & Filters)
  | { name: "request"; id: Id<"quoteRequests"> }
  | ({ name: "quotes" } & Filters)
  | { name: "quote"; id: Id<"shopQuotes"> }
  | ({ name: "customers" } & Filters)
  | { name: "customer"; id: Id<"customers"> }
  | { name: "archiveCustomer"; id: Id<"customers"> }
  | ({ name: "slips" } & Filters)
  | { name: "slip"; id: Id<"packingSlips"> }
  | ({ name: "people"; id?: Id<"adminUsers"> } & Filters)
  | { name: "time"; id?: Id<"adminUsers">; week?: number }
  | { name: "resources"; q?: string }
  | { name: "resource"; id: Id<"resources"> }
  | { name: "newResource" }
  | { name: "editResource"; id: Id<"resources"> };

/** Which nav section a screen belongs to, so detail screens keep their
 * section lit. */
export const SECTION_OF: Record<View["name"], SectionId> = {
  jobs: "jobs",
  job: "jobs",
  archiveJob: "jobs",
  invoices: "invoices",
  invoice: "invoices",
  requests: "requests",
  request: "requests",
  quotes: "quotes",
  quote: "quotes",
  customers: "customers",
  customer: "customers",
  archiveCustomer: "customers",
  slips: "slips",
  slip: "slips",
  people: "people",
  time: "time",
  resources: "resources",
  resource: "resources",
  newResource: "resources",
  editResource: "resources",
};

/** Screens that show one record, and nothing without it. */
const RECORDS: ReadonlySet<string> = new Set([
  "job",
  "archiveJob",
  "invoice",
  "request",
  "quote",
  "customer",
  "archiveCustomer",
  "slip",
  "resource",
  "editResource",
] satisfies View["name"][]);

/** Whether a screen is a list with a filter bar. */
export const isList = (view: View): view is View & { name: ListName } =>
  view.name in LISTS && !("id" in view && view.id);

/** What a list is searched and filtered by. Resources has the search alone. */
export function filtersOf(view: View): Filters {
  if (view.name === "resources") return view.q ? { q: view.q } : {};
  return isList(view) ? tidy(view.name, view) : {};
}

/** A week as the date of its first day. Any day in it finds the same week. */
const parseAsWeek = createParser({
  parse: (value) => {
    const day = fromDateInputValue(value);
    return day === null ? null : shopWeekStart(day);
  },
  serialize: toDateInputValue,
});

const params = {
  screen: parseAsStringLiteral(Object.keys(SECTION_OF) as View["name"][]),
  id: parseAsString,
  week: parseAsWeek,
  // The filters of a list, which `tidy` checks: what one list allows, another
  // does not. Resources has the search alone.
  q: parseAsString,
  status: parseAsArrayOf(parseAsString),
  customer: parseAsString,
  from: parseAsString,
  to: parseAsString,
  sort: parseAsStringLiteral(SORTS),
  archived: parseAsBoolean,
  /** One status or "archived", in links from before there was more to pick.
   * Read, and never written. */
  show: parseAsString,
};
const load = createLoader(params);
const serialize = createSerializer(params);

/** The screen an address asks for, or null when it names none. What that screen
 * does not use is left out. Whether this person may open it is for the caller
 * to check. */
export function viewIn(search: string): View | null {
  const { screen, id, week, show, ...asked } = load(
    new URLSearchParams(search),
  );
  if (screen === null || (RECORDS.has(screen) && !id)) return null;
  const opensOne =
    RECORDS.has(screen) || screen === "people" || screen === "time";
  // The address holds plain text. The server checks that an id is a real one.
  const view = {
    name: screen,
    ...(id && opensOne ? { id } : {}),
    ...(week !== null && screen === "time" ? { week } : {}),
    ...(asked.q && screen === "resources" ? { q: asked.q } : {}),
  } as View;
  if (!isList(view)) return view;
  const old: Filters =
    show === null
      ? {}
      : show === "archived"
        ? { archived: true }
        : { status: [show] };
  const filters: Filters = {
    q: asked.q ?? undefined,
    status: asked.status ?? undefined,
    customer: asked.customer ?? undefined,
    from: asked.from ?? undefined,
    to: asked.to ?? undefined,
    sort: asked.sort ?? undefined,
    archived: asked.archived || undefined,
  };
  return { ...view, ...tidy(view.name, { ...filters, ...old }) };
}

/** The address of a screen. It keeps what else is in the address now, such as
 * the access key that a preview asks for. Render it in the browser only. */
export function hrefOf(view: View): string {
  const filters = filtersOf(view);
  return serialize(window.location.pathname + window.location.search, {
    screen: view.name,
    id: "id" in view ? (view.id ?? null) : null,
    week: "week" in view ? (view.week ?? null) : null,
    q: filters.q ?? null,
    status: filters.status ?? null,
    customer: filters.customer ?? null,
    from: filters.from ?? null,
    to: filters.to ?? null,
    sort: filters.sort ?? null,
    archived: filters.archived ?? null,
    show: null,
  });
}

/** Opens a screen in place, and is a real link: it can be copied, or opened in
 * a new tab with the keys the browser has for that. Without `onOpen` it is
 * plain text, for a screen this person may not open. */
export function ScreenLink({
  to,
  onOpen,
  ...rest
}: { to: View; onOpen?: () => void } & Omit<
  ComponentProps<"a">,
  "href" | "onClick"
>) {
  if (!onOpen) return rest.children;
  return (
    <a
      {...rest}
      href={hrefOf(to)}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
          return;
        }
        event.preventDefault();
        onOpen();
      }}
    />
  );
}
