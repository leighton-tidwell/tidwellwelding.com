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
import { LATENESS } from "../../../convex/lib/documentStatus";
import { shopWeekStart } from "../../../convex/lib/timesheet";
import {
  configOf,
  type Filters,
  LISTS,
  type ListName,
  SORTS,
  tidy,
} from "./list-filters";
import type { SectionId } from "./nav";

export type View =
  | { name: "overview" }
  | ({ name: "jobs" } & Filters)
  | { name: "job"; id: Id<"jobs"> }
  | { name: "archiveJob"; id: Id<"jobs"> }
  | ({ name: "invoices" } & Filters)
  | { name: "invoice"; id: Id<"invoices"> }
  | ({ name: "requests" } & Filters)
  | { name: "request"; id: Id<"quoteRequests"> }
  | ({ name: "quotes" } & Filters)
  | { name: "quote"; id: Id<"shopQuotes"> }
  | ({ name: "proposals" } & Filters)
  | { name: "proposal"; id: Id<"shopQuotes"> }
  | ({ name: "customers" } & Filters)
  | { name: "customer"; id: Id<"customers"> }
  | { name: "archiveCustomer"; id: Id<"customers"> }
  | ({ name: "slips" } & Filters)
  | { name: "slip"; id: Id<"packingSlips"> }
  | ({ name: "people"; id?: Id<"adminUsers"> } & Filters)
  /** With "not-given" it opens at the tasks that weren't given. */
  | { name: "onboarding"; id?: "not-given" }
  | { name: "onboarding-give" }
  /** With the list that is open, such as "hr.employee". */
  | { name: "onboarding-lists"; id?: string }
  | { name: "task-list" }
  | {
      name: "person-task";
      id: Id<"onboardingAssignments">;
      /** Whose task it is. The server gives tasks only by person. */
      person: Id<"adminUsers">;
    }
  | { name: "papers" }
  | { name: "paper"; id: string }
  /** With the SHA-256 of the document whose words change. */
  | { name: "paper-add"; id?: string }
  | { name: "time"; id?: Id<"adminUsers">; week?: number }
  | { name: "settings" }
  | { name: "profile" }
  /** With the part of the page it opens at. */
  | { name: "tasks"; id?: "optional-videos" }
  | { name: "task"; id: Id<"onboardingAssignments"> }
  | ({ name: "resources" } & Filters)
  | { name: "resource"; id: Id<"resources"> }
  | { name: "newResource" }
  | { name: "editResource"; id: Id<"resources"> };

/** Which nav section a screen belongs to, so detail screens keep their
 * section lit. The profile is in none of them. Null: none, and open to
 * everybody signed in. */
export const SECTION_OF: Record<View["name"], SectionId | "profile" | null> = {
  overview: "overview",
  jobs: "jobs",
  job: "jobs",
  archiveJob: "jobs",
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
  archiveCustomer: "customers",
  slips: "slips",
  slip: "slips",
  people: "people",
  "person-task": "people",
  onboarding: "onboarding",
  "onboarding-give": "onboarding",
  "onboarding-lists": "onboarding",
  "task-list": "onboarding",
  papers: "onboarding",
  paper: "onboarding",
  "paper-add": "onboarding",
  time: "time",
  settings: "settings",
  profile: "profile",
  tasks: null,
  task: null,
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
  "proposal",
  "customer",
  "archiveCustomer",
  "slip",
  "task",
  "person-task",
  "paper",
  "resource",
  "editResource",
] satisfies View["name"][]);

/** Whether a screen is a list with a filter bar. */
export const isList = (view: View): view is View & { name: ListName } =>
  view.name in LISTS && !("id" in view && view.id);

/** What a list is searched and filtered by. */
export const filtersOf = (view: View): Filters =>
  isList(view) ? tidy(configOf(view.name), view) : {};

/** A week as the date of its first day. Any day in it finds the same week. */
const parseAsWeek = createParser({
  parse: (value) => {
    const day = fromDateInputValue(value);
    return day === null ? null : shopWeekStart(day);
  },
  serialize: toDateInputValue,
});

/** The filters of a list, which `tidy` checks: what one list allows, another
 * does not. Links to filtered lists are kept and sent around, so a name or a
 * value here stays what it is. */
const picks = parseAsArrayOf(parseAsString);
const filterParams = {
  q: parseAsString,
  status: picks,
  late: parseAsStringLiteral(LATENESS.map(({ value }) => value)),
  customer: picks,
  role: picks,
  topic: picks,
  type: picks,
  past: parseAsBoolean,
  from: parseAsString,
  to: parseAsString,
  sort: parseAsStringLiteral(SORTS),
  archived: parseAsBoolean,
} satisfies Record<keyof Filters, unknown>;
const FILTER_KEYS = Object.keys(filterParams) as (keyof Filters)[];

const params = {
  screen: parseAsStringLiteral(Object.keys(SECTION_OF) as View["name"][]),
  id: parseAsString,
  person: parseAsString,
  week: parseAsWeek,
  ...filterParams,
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
  const { screen, id, person, week, show, ...asked } = load(
    new URLSearchParams(search),
  );
  if (screen === null || (RECORDS.has(screen) && !id)) return null;
  const ofPerson = screen === "person-task";
  if (ofPerson && !person) return null;
  const opensOne =
    RECORDS.has(screen) ||
    screen === "people" ||
    screen === "time" ||
    screen === "onboarding-lists" ||
    screen === "paper-add" ||
    (screen === "onboarding" && id === "not-given") ||
    (screen === "tasks" && id === "optional-videos");
  // The address holds plain text. The server checks that an id is a real one.
  const view = {
    name: screen,
    ...(id && opensOne ? { id } : {}),
    ...(ofPerson ? { person } : {}),
    ...(week !== null && screen === "time" ? { week } : {}),
  } as View;
  if (!isList(view)) return view;
  // "Sent" took in the late ones too, back then.
  const sentAndLate = view.name === "invoices" && show === "sent";
  const old: Filters = !show
    ? {}
    : show === "archived"
      ? { archived: true }
      : { status: sentAndLate ? ["sent", "overdue"] : [show] };
  const filters = Object.fromEntries(
    Object.entries(asked).filter(([, value]) => value !== null),
  ) as Filters;
  return { ...view, ...tidy(configOf(view.name), { ...old, ...filters }) };
}

/** The address of a screen. It keeps what else is in the address now, such as
 * the access key that a preview asks for. Render it in the browser only. */
export function hrefOf(view: View): string {
  const filters = filtersOf(view);
  return serialize(window.location.pathname + window.location.search, {
    screen: view.name,
    id: "id" in view ? (view.id ?? null) : null,
    person: "person" in view ? view.person : null,
    week: "week" in view ? (view.week ?? null) : null,
    ...Object.fromEntries(
      FILTER_KEYS.map((key) => [key, filters[key] ?? null]),
    ),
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
