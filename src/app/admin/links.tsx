"use client";

import {
  createLoader,
  createParser,
  createSerializer,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs/server";
import type { ComponentProps } from "react";
import { fromDateInputValue, toDateInputValue } from "@/lib/invoice-dates";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  INVOICE_STATUSES,
  QUOTE_STATUSES,
} from "../../../convex/lib/documentStatus";
import { JOB_STATUSES } from "../../../convex/lib/jobStatus";
import { shopWeekStart } from "../../../convex/lib/timesheet";
import type { SectionId } from "./nav";

/** A list's `show` is the filter picked in it; left out, it shows all but the
 * archived and void ones. */
type List = { show?: string };

export type View =
  | ({ name: "jobs" } & List)
  | { name: "job"; id: Id<"jobs"> }
  | ({ name: "invoices" } & List)
  | { name: "invoice"; id: Id<"invoices"> }
  | ({ name: "requests" } & List)
  | { name: "request"; id: Id<"quoteRequests"> }
  | ({ name: "quotes" } & List)
  | { name: "quote"; id: Id<"shopQuotes"> }
  | ({ name: "proposals" } & List)
  | { name: "proposal"; id: Id<"shopQuotes"> }
  | ({ name: "customers" } & List)
  | { name: "customer"; id: Id<"customers"> }
  | ({ name: "slips" } & List)
  | { name: "slip"; id: Id<"packingSlips"> }
  | { name: "people"; id?: Id<"adminUsers"> }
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
  invoices: "invoices",
  invoice: "invoices",
  requests: "requests",
  request: "requests",
  quotes: "quotes",
  quote: "quotes",
  proposals: "proposals",
  proposal: "proposals",
  customers: "customers",
  customer: "customers",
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
  "invoice",
  "request",
  "quote",
  "proposal",
  "customer",
  "slip",
  "resource",
  "editResource",
] satisfies View["name"][]);

/** What each list can be filtered by; anything else goes from the address. A
 * website request's status is free text, so any is let through here, and that
 * list drops one that no unarchived request has, except "new" and "archived". */
const FILTERS: Partial<Record<View["name"], readonly string[] | "any">> = {
  jobs: [...JOB_STATUSES, "archived"],
  invoices: [...INVOICE_STATUSES, "overdue", "archived"],
  quotes: [...QUOTE_STATUSES, "archived"],
  proposals: [...QUOTE_STATUSES, "archived"],
  requests: "any",
  customers: ["archived"],
  slips: ["archived"],
};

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
  show: parseAsString,
  week: parseAsWeek,
  /** What the Resources list is searched for. */
  q: parseAsString,
};
const load = createLoader(params);
const serialize = createSerializer(params);

/** The screen an address asks for, or null when it names none. What that screen
 * does not use is left out. Whether this person may open it is for the caller
 * to check. */
export function viewIn(search: string): View | null {
  const { screen, id, show, week, q } = load(new URLSearchParams(search));
  if (screen === null || (RECORDS.has(screen) && !id)) return null;
  const opensOne =
    RECORDS.has(screen) || screen === "people" || screen === "time";
  const filters = FILTERS[screen];
  // The address holds plain text. The server checks that an id is a real one.
  return {
    name: screen,
    ...(id && opensOne ? { id } : {}),
    ...(show && (filters === "any" || filters?.includes(show)) ? { show } : {}),
    ...(week !== null && screen === "time" ? { week } : {}),
    ...(q && screen === "resources" ? { q } : {}),
  } as View;
}

/** The address of a screen. It keeps what else is in the address now, such as
 * the access key that a preview asks for. Render it in the browser only. */
export function hrefOf(view: View): string {
  return serialize(window.location.pathname + window.location.search, {
    screen: view.name,
    id: "id" in view ? (view.id ?? null) : null,
    show: "show" in view ? (view.show ?? null) : null,
    week: "week" in view ? (view.week ?? null) : null,
    q: "q" in view ? (view.q ?? null) : null,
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
