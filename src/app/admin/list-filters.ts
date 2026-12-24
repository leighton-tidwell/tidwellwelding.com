import {
  addDays,
  dayInput,
  dayOf,
  dayToInstant,
} from "../../../convex/lib/dates";
import { JOB_STATUS_LABELS } from "../../../convex/lib/jobStatus";
import {
  type ArchiveKind,
  NO_ROLE_LABEL,
} from "../../../convex/lib/permissions";
import { searchable } from "../../../convex/lib/resources";
import { formatDay } from "./figures";

/**
 * What the lists can be searched, filtered and sorted by, and the doing of it.
 * Pure: the address (links.tsx) and the bar over a list (filter-bar.tsx) both
 * go by it. The rows are all in the browser, so nothing is asked of the server.
 */

/** What is picked in a list. What is left out is not picked. */
export type Filters = {
  q?: string;
  /** Any of these. */
  status?: string[];
  /** The customer's id. */
  customer?: string;
  /** The first and last day, "YYYY-MM-DD". Either can stand alone. */
  from?: string;
  to?: string;
  sort?: Sort;
  /** Archived records only, in place of the live ones. */
  archived?: true;
};

export const SORTS = [
  "newest",
  "oldest",
  "due",
  "highest",
  "lowest",
  "name",
  "name_desc",
] as const;
export type Sort = (typeof SORTS)[number];

export type Choice<T extends string = string> = { value: T; label: string };

export type ListConfig = {
  /** One of them, and more. */
  one: string;
  many: string;
  /** What the search looks in. */
  finds: string;
  /** "any" for a status that is free text: the choices are the ones in use. */
  statuses?: readonly Choice[] | "any";
  byCustomer?: true;
  /** The date that matters in this list. */
  date?: string;
  /** The first is how the list stands when none is picked. */
  sorts: readonly Choice<Sort>[];
  /** Whose permission shows the archived ones. */
  archive?: ArchiveKind;
};

const NEWEST = { value: "newest", label: "Newest first" } as const;
const OLDEST = { value: "oldest", label: "Oldest first" } as const;
const HIGHEST = { value: "highest", label: "Amount, high to low" } as const;
const LOWEST = { value: "lowest", label: "Amount, low to high" } as const;
const NAME = { value: "name", label: "Name, A to Z" } as const;

const choices = (labels: Record<string, string>): Choice[] =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));

/** A proposal is a quote for a big job, so it stands the same ways. */
const QUOTE_STATUSES = choices({
  draft: "Draft",
  sent: "Sent",
  accepted: "Accepted",
  declined: "Declined",
  expired: "Expired",
});

export const LISTS = {
  jobs: {
    one: "job",
    many: "jobs",
    finds: "Number, title, customer, crew or address",
    statuses: choices(JOB_STATUS_LABELS),
    byCustomer: true,
    date: "Due date",
    sorts: [
      NEWEST,
      OLDEST,
      { value: "due", label: "Due soonest" },
      { value: "name", label: "Customer, A to Z" },
    ],
    archive: "job",
  },
  requests: {
    one: "request",
    many: "requests",
    finds: "Name, company, phone, email or job",
    statuses: "any",
    date: "Date it came in",
    sorts: [NEWEST, OLDEST],
    archive: "request",
  },
  quotes: {
    one: "quote",
    many: "quotes",
    finds: "Number, customer, job or PO",
    statuses: QUOTE_STATUSES,
    byCustomer: true,
    date: "Quote date",
    sorts: [
      NEWEST,
      OLDEST,
      { value: "due", label: "Runs out soonest" },
      HIGHEST,
      LOWEST,
    ],
    archive: "quote",
  },
  proposals: {
    one: "proposal",
    many: "proposals",
    finds: "Number, customer or job",
    statuses: QUOTE_STATUSES,
    byCustomer: true,
    date: "Proposal date",
    sorts: [
      NEWEST,
      OLDEST,
      { value: "highest", label: "Largest total" },
      { value: "due", label: "Expires soonest" },
    ],
    archive: "quote",
  },
  invoices: {
    one: "invoice",
    many: "invoices",
    finds: "Number, customer, job or PO",
    statuses: choices({
      draft: "Draft",
      sent: "Sent",
      overdue: "Overdue",
      paid: "Paid",
      void: "Void",
    }),
    byCustomer: true,
    date: "Invoice date",
    sorts: [
      NEWEST,
      OLDEST,
      { value: "due", label: "Due soonest" },
      HIGHEST,
      LOWEST,
    ],
    archive: "invoice",
  },
  slips: {
    one: "packing slip",
    many: "packing slips",
    finds: "Number, customer, project, PO or tracking",
    byCustomer: true,
    date: "Ship date",
    sorts: [NEWEST, OLDEST],
    archive: "slip",
  },
  customers: {
    one: "customer",
    many: "customers",
    finds: "Name, contact, phone, email or address",
    sorts: [NAME, { value: "name_desc", label: "Name, Z to A" }],
    archive: "customer",
  },
  people: {
    one: "account",
    many: "accounts",
    finds: "Name, email, title or role",
    statuses: choices({
      active: "Active",
      invited: "Invited",
      deactivated: "Deactivated",
      no_role: NO_ROLE_LABEL,
    }),
    sorts: [NAME, NEWEST],
  },
} satisfies Record<string, ListConfig>;
export type ListName = keyof typeof LISTS;

export const configOf = (list: ListName): ListConfig => LISTS[list];

/** What of `filters` this list can do, in one shape: nothing empty, unknown or
 * already so. An address can hold anything. */
export function tidy(list: ListName, filters: Filters): Filters {
  const { statuses, byCustomer, date, sorts, archive } = configOf(list);
  const { q, customer, archived } = filters;
  const status = [...new Set(filters.status)].filter(
    (value) =>
      value !== "" &&
      (statuses === "any" || statuses?.some((s) => s.value === value)),
  );
  const day = (value?: string) =>
    date && dayInput.safeParse(value).success ? value : undefined;
  const from = day(filters.from);
  const last = day(filters.to);
  // Backwards, the two would hide everything.
  const to = from && last && last < from ? undefined : last;
  const sort = sorts.slice(1).find((s) => s.value === filters.sort)?.value;
  return {
    ...(q?.trim() ? { q } : {}),
    ...(status.length > 0 ? { status } : {}),
    ...(byCustomer && customer ? { customer } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(sort ? { sort } : {}),
    ...(archive && archived ? { archived } : {}),
  };
}

/** What a list knows of one row, whatever kind of record it is. */
export type Facts<Row = unknown> = {
  row: Row;
  /** What the search looks in, from `textOf`. */
  text: string;
  /** Everything it counts under: an overdue invoice is also a sent one. */
  statuses: string[];
  customer?: Choice;
  /** The day of the date that matters, "YYYY-MM-DD". */
  day?: string;
  /** When it is due or runs out, in milliseconds. */
  due?: number | null;
  cents?: number;
  name?: string;
  archived?: boolean;
  /** Kept out until its status is picked or it is searched for: a void
   * invoice. */
  setAside?: boolean;
};

export const textOf = (parts: readonly (string | null | undefined)[]): string =>
  searchable(parts.filter(Boolean).join(" "));

const digitsOf = (text: string) => text.replace(/\D/g, "");

/** A phone number for `textOf`, to be found with or without its brackets. */
export const phoneText = (phone: string | null | undefined): string =>
  phone ? `${phone} ${digitsOf(phone)}` : "";

/** Whether a text from `textOf` holds every word typed. A phone number typed
 * with other brackets or dashes than the stored one is still that number. */
export function matcher(typed: string): (text: string) => boolean {
  const words = searchable(typed).split(" ").filter(Boolean);
  const phone = /^[\d\s()+.-]+$/.test(typed)
    ? digitsOf(typed).replace(/^1(?=\d{10}$)/, "")
    : "";
  return (text) =>
    words.every((word) => text.includes(word)) ||
    (phone.length >= 6 && text.includes(phone));
}

function matching<Row>(
  rows: readonly Facts<Row>[],
  { q = "", customer, from, to, archived }: Filters,
): Facts<Row>[] {
  const found = matcher(q);
  return rows.filter((row) => {
    if (Boolean(row.archived) !== Boolean(archived)) return false;
    if (!found(row.text)) return false;
    if (customer && row.customer?.value !== customer) return false;
    if (!from && !to) return true;
    const { day } = row;
    return day !== undefined && (!from || day >= from) && (!to || day <= to);
  });
}

const isAside = (row: Facts, { q, status, archived }: Filters) =>
  row.setAside === true && !q && !status && !archived;

/** How many there are before anything is searched or filtered. */
export const totalOf = (rows: readonly Facts[], filters: Filters): number =>
  matching(rows, { archived: filters.archived }).filter(
    (row) => !isAside(row, filters),
  ).length;

const byName = (a: Facts, b: Facts) =>
  (a.name ?? "").localeCompare(b.name ?? "", undefined, { numeric: true });

/** Lowest first, and what has no figure last either way. */
const by =
  (figure: (row: Facts) => number | null | undefined, direction = 1) =>
  (a: Facts, b: Facts) => {
    const [x, y] = [figure(a), figure(b)];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return (x - y) * direction;
  };

const ORDER: Partial<Record<Sort, (a: Facts, b: Facts) => number>> = {
  due: by((row) => row.due),
  highest: by((row) => row.cents, -1),
  lowest: by((row) => row.cents),
  name: byName,
  name_desc: (a, b) => byName(b, a),
};

/** The rows to show, in order. `rows` come newest first. */
export function shownRows<Row>(
  list: ListName,
  rows: readonly Facts<Row>[],
  filters: Filters,
): Facts<Row>[] {
  const { status } = filters;
  const shown = matching(rows, filters).filter(
    (row) =>
      !isAside(row, filters) &&
      (!status || row.statuses.some((value) => status.includes(value))),
  );
  const sort = filters.sort ?? configOf(list).sorts[0]?.value ?? "newest";
  if (sort === "oldest") return shown.reverse();
  const order = ORDER[sort];
  return order ? shown.sort(order) : shown;
}

/** Each status to pick, with how many picking it would show: the rest of the
 * filters count, the statuses picked do not. */
export function statusChoices(
  list: ListName,
  rows: readonly Facts[],
  filters: Filters,
): (Choice & { count: number })[] {
  const { statuses } = configOf(list);
  if (!statuses) return [];
  const counts = new Map<string, number>();
  for (const row of matching(rows, filters)) {
    for (const value of row.statuses) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  const all =
    statuses === "any"
      ? [...new Set(["new", ...rows.flatMap((row) => row.statuses)])].map(
          (value) => ({ value, label: statusLabel(list, value) }),
        )
      : statuses;
  return all.map((s) => ({ ...s, count: counts.get(s.value) ?? 0 }));
}

export function statusLabel(list: ListName, value: string): string {
  const { statuses } = configOf(list);
  const known =
    statuses === "any" ? undefined : statuses?.find((s) => s.value === value);
  return known?.label ?? value.charAt(0).toUpperCase() + value.slice(1);
}

/** Every customer with a record in the list, A to Z. */
export function customerChoices(rows: readonly Facts[]): Choice[] {
  const byId = new Map<string, Choice>();
  for (const { customer } of rows) {
    if (customer) byId.set(customer.value, customer);
  }
  return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** Drops a customer, or a free-text status, that no row has: an old link, or a
 * record since removed. Without the rows nobody can tell. */
export function settled(
  list: ListName,
  rows: readonly Facts[],
  filters: Filters,
): Filters {
  const known = new Set(
    statusChoices(list, rows, {}).map((choice) => choice.value),
  );
  return tidy(list, {
    ...filters,
    status: filters.status?.filter((value) => known.has(value)),
    customer: rows.some((row) => row.customer?.value === filters.customer)
      ? filters.customer
      : undefined,
  });
}

export type Active = {
  key: string;
  label: string;
  /** The filters with this one taken off. */
  without: Filters;
};

const days = ({ from, to }: Filters) => {
  const say = (day: string) => formatDay(dayToInstant(day) as number);
  if (from && to) {
    return from === to ? say(from) : `${say(from)} to ${say(to)}`;
  }
  return from ? `from ${say(from)}` : to ? `up to ${say(to)}` : "";
};

/** What hides rows now, each in words and with the way to take it off. The
 * search has its own box, and the archived switch its own notice. */
export function activeFilters(
  list: ListName,
  rows: readonly Facts[],
  filters: Filters,
): Active[] {
  const { status = [], customer, from, to } = filters;
  const active: Active[] = status.map((value) => ({
    key: `status-${value}`,
    label: statusLabel(list, value),
    without: {
      ...filters,
      status: status.filter((other) => other !== value),
    },
  }));
  if (customer) {
    active.push({
      key: "customer",
      label:
        rows.find((row) => row.customer?.value === customer)?.customer?.label ??
        "One customer",
      without: { ...filters, customer: undefined },
    });
  }
  if (from || to) {
    active.push({
      key: "date",
      label: `${configOf(list).date} ${days(filters)}`,
      without: { ...filters, from: undefined, to: undefined },
    });
  }
  return active.map((one) => ({ ...one, without: tidy(list, one.without) }));
}

/** The ranges to pick with one press, as whole months or years. */
export function quickRanges(now: number) {
  const today = dayOf(now);
  const first = `${today.slice(0, 8)}01`;
  // The 28th and four days is always in the next month.
  const next = `${addDays(`${today.slice(0, 8)}28`, 4).slice(0, 8)}01`;
  const lastEnd = addDays(first, -1);
  const year = today.slice(0, 4);
  return [
    { label: "This month", from: first, to: addDays(next, -1) },
    { label: "Last month", from: `${lastEnd.slice(0, 8)}01`, to: lastEnd },
    { label: "This year", from: `${year}-01-01`, to: `${year}-12-31` },
  ];
}
