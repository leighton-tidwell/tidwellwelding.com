import { formatMoney } from "@/lib/invoice-format";
import {
  addDays,
  dayInput,
  dayOf,
  dayToInstant,
} from "../../../convex/lib/dates";
import { LATENESS, type Lateness } from "../../../convex/lib/documentStatus";
import { JOB_STATUS_LABELS } from "../../../convex/lib/jobStatus";
import {
  ARCHIVE_NEEDS,
  type ArchiveKind,
  NO_ROLE_LABEL,
  type Permission,
  ROLE_LABELS,
} from "../../../convex/lib/permissions";
import {
  RESOURCE_KIND_LABELS,
  RESOURCE_TOPICS,
  searchable,
} from "../../../convex/lib/resources";
import { formatDay } from "./figures";

/**
 * What the lists can be searched, filtered and sorted by, and the doing of it.
 * Pure: the address (links.tsx) and the bar over a list (filter-bar.tsx) both
 * go by it. The rows are all in the browser, so nothing is asked of the server.
 */

/** What a list can be narrowed to several of at once. Each is also the name of
 * its part of the address. */
export type PickKey = "status" | "customer" | "role" | "topic" | "type";

export const SORTS = [
  "newest",
  "oldest",
  "due",
  "highest",
  "name",
  "role",
] as const;
export type Sort = (typeof SORTS)[number];

/** What is picked in a list. What is left out is not picked. */
export type Filters = Partial<Record<PickKey, string[]>> & {
  q?: string;
  /** Narrows the status "overdue". */
  late?: Lateness;
  /** Only what is late, in place of the two days. */
  past?: true;
  /** The first and last day, "YYYY-MM-DD". Either can stand alone. An end
   * before the start is kept, to be put right, and hides nothing. */
  from?: string;
  to?: string;
  sort?: Sort;
  /** Archived records only, in place of the live ones. */
  archived?: true;
};

export type Choice<T extends string = string> = {
  value: T;
  label: string;
};

/** Left out for an account without `needs`. */
type Needing = { needs?: Permission };

export type ListPick = Needing & {
  key: PickKey;
  label: string;
  choices: readonly Choice[];
  /** There can be others than `choices`: the ones the records have. */
  open?: true;
};

export type ListConfig = {
  /** One of them, and more. */
  one: string;
  many: string;
  /** What the search box says it takes. */
  finds: string;
  /** In the order they stand. */
  picks: readonly ListPick[];
  /** The date that matters in this list. */
  date?: string;
  /** That date is mostly still to come, so its ranges look ahead. */
  ahead?: true;
  /** The first is how the list stands when none is picked. */
  sorts: readonly (Choice<Sort> & Needing)[];
  /** Whose permission shows the archived ones. */
  archive?: ArchiveKind;
  /** The status that is kept out until it is picked. */
  heldBack?: string;
  /** Overdue ones can be narrowed by how late they are. */
  lateness?: true;
  /** What the total of the amounts is called. */
  money?: string;
};

const NEWEST = { value: "newest", label: "Newest first" } as const;
const OLDEST = { value: "oldest", label: "Oldest first" } as const;
const LARGEST = { value: "highest", label: "Largest total" } as const;
const BY_CUSTOMER = { value: "name", label: "Customer A to Z" } as const;

const CUSTOMER: ListPick = {
  key: "customer",
  label: "Customer",
  choices: [],
  open: true,
};

const choices = (labels: Record<string, string>): Choice[] =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));

/** A proposal is a quote for a big job, so it stands the same ways. */
const QUOTE_STATUS: ListPick = {
  key: "status",
  label: "Status",
  choices: choices({
    draft: "Draft",
    sent: "Sent",
    accepted: "Accepted",
    declined: "Declined",
    expired: "Expired",
  }),
};
const QUOTE_SORTS = [
  NEWEST,
  OLDEST,
  LARGEST,
  { value: "due", label: "Expires soonest" },
] as const;

/** Another list is one more entry here. */
export const LISTS = {
  jobs: {
    one: "job",
    many: "jobs",
    finds: "Number, job or customer",
    picks: [
      { key: "status", label: "Status", choices: choices(JOB_STATUS_LABELS) },
      CUSTOMER,
    ],
    date: "Due date",
    ahead: true,
    sorts: [NEWEST, { value: "due", label: "Due soonest" }, BY_CUSTOMER],
    archive: "job",
  },
  requests: {
    one: "quote request",
    many: "quote requests",
    finds: "Name, company or job",
    picks: [
      {
        key: "status",
        label: "Status",
        choices: [{ value: "new", label: "New" }],
        open: true,
      },
    ],
    date: "Came in",
    sorts: [NEWEST, OLDEST],
    archive: "request",
  },
  quotes: {
    one: "quote",
    many: "quotes",
    finds: "Number, customer or job",
    picks: [QUOTE_STATUS, CUSTOMER],
    date: "Quote date",
    sorts: QUOTE_SORTS,
    archive: "quote",
    money: "quoted",
  },
  proposals: {
    one: "proposal",
    many: "proposals",
    finds: "Number, customer or job",
    picks: [QUOTE_STATUS, CUSTOMER],
    date: "Proposal date",
    sorts: QUOTE_SORTS,
    archive: "quote",
    money: "quoted",
  },
  invoices: {
    one: "invoice",
    many: "invoices",
    finds: "Number, customer or job",
    picks: [
      {
        key: "status",
        label: "Status",
        choices: choices({
          draft: "Draft",
          sent: "Sent",
          overdue: "Overdue",
          paid: "Paid",
          void: "Void",
        }),
      },
      CUSTOMER,
    ],
    date: "Invoice date",
    sorts: [NEWEST, OLDEST, { value: "due", label: "Due soonest" }, LARGEST],
    archive: "invoice",
    heldBack: "void",
    lateness: true,
    money: "billed",
  },
  slips: {
    one: "packing slip",
    many: "packing slips",
    finds: "Number or customer",
    picks: [CUSTOMER],
    date: "Slip date",
    sorts: [NEWEST, OLDEST, BY_CUSTOMER],
    archive: "slip",
  },
  customers: {
    one: "customer",
    many: "customers",
    finds: "Name or contact",
    picks: [
      {
        key: "status",
        label: "Balance",
        choices: choices({
          overdue: "Overdue",
          owes: "Owes but not late",
          clear: "Owes nothing",
        }),
        needs: "financials.read",
      },
    ],
    sorts: [
      { value: "name", label: "Name A to Z" },
      { value: "highest", label: "Owes the most", needs: "financials.read" },
    ],
    archive: "customer",
  },
  resources: {
    one: "resource",
    many: "resources",
    finds: "What do you need to do?",
    picks: [
      {
        key: "topic",
        label: "Topic",
        choices: RESOURCE_TOPICS.map((topic) => ({
          value: topic,
          label: topic,
        })),
      },
      { key: "type", label: "Type", choices: choices(RESOURCE_KIND_LABELS) },
    ],
    // It stays grouped by topic.
    sorts: [],
  },
  people: {
    one: "person",
    many: "people",
    finds: "Name or email",
    picks: [
      {
        key: "role",
        label: "Role",
        choices: choices({ ...ROLE_LABELS, no_role: NO_ROLE_LABEL }),
      },
      {
        key: "status",
        label: "Status",
        choices: choices({
          active: "Active",
          invited: "Invited",
          deactivated: "Deactivated",
        }),
      },
    ],
    sorts: [
      { value: "name", label: "Name A to Z" },
      { value: "role", label: "Role" },
    ],
  },
} satisfies Record<string, ListConfig>;
export type ListName = keyof typeof LISTS;

/** What a list can do for someone who holds what `can` says. Without `can`,
 * all of it: what an address may ask for before anybody is known. */
export function configOf(
  list: ListName,
  can: (permission: Permission) => boolean = () => true,
): ListConfig {
  const config: ListConfig = LISTS[list];
  const theirs = ({ needs }: Needing) => needs === undefined || can(needs);
  return {
    ...config,
    picks: config.picks.filter(theirs),
    sorts: config.sorts.filter(theirs),
    archive:
      config.archive && can(ARCHIVE_NEEDS[config.archive])
        ? config.archive
        : undefined,
  };
}

/** What of `filters` this list can do, in one shape: nothing empty, unknown or
 * already so. An address can hold anything. */
export function tidy(config: ListConfig, filters: Filters): Filters {
  const { picks, date, ahead, sorts, archive } = config;
  const { q, late, archived } = filters;
  const picked: Filters = {};
  for (const { key, choices, open } of picks) {
    const values = [...new Set(filters[key])].filter(
      (value) => value !== "" && (open || choices.some(is(value))),
    );
    if (values.length > 0) picked[key] = values;
  }
  const day = (value?: string) =>
    date && dayInput.safeParse(value).success ? value : undefined;
  const past = ahead && filters.past;
  const from = past ? undefined : day(filters.from);
  const to = past ? undefined : day(filters.to);
  const sort = sorts.slice(1).find((s) => s.value === filters.sort)?.value;
  return {
    ...(q?.trim() ? { q } : {}),
    ...picked,
    ...(late && saysHowLate(config, picked) ? { late } : {}),
    ...(past ? { past } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(sort ? { sort } : {}),
    ...(archive && archived ? { archived } : {}),
  };
}

/** Whether the range ends before it starts. */
export const isBackwards = ({ from, to }: Pick<Filters, "from" | "to">) =>
  Boolean(from && to && to < from);

const is = (value: string) => (choice: Choice) => choice.value === value;

/** Whether "how late" can be asked now: once Overdue is picked. */
export const saysHowLate = (
  { lateness }: ListConfig,
  { status }: Filters,
): boolean => lateness === true && status?.includes("overdue") === true;

/** What a list knows of one row, whatever kind of record it is. For each pick
 * it has, the row's own value. */
export type Facts<Row = unknown> = Partial<Record<PickKey, string>> & {
  row: Row;
  /** What the search looks in, from `textOf`. */
  text: string;
  /** Whom it is for or who it is. Sorted by, and what `customer` reads as. */
  name?: string;
  /** The day of the date that matters, "YYYY-MM-DD". */
  day?: string;
  /** When it is due or expires, in milliseconds. None once it is settled,
   * finished or closed, so that those sort last. */
  due?: number | null;
  /** How many days a late one is late. None once it is settled or finished. */
  late?: number;
  cents?: number;
  /** What is still to be paid of `cents`, where that can be less. */
  leftCents?: number;
  archived?: boolean;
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

/** Whether a row stays under what is picked, but for the pick `except`. */
function keeps(
  config: ListConfig,
  filters: Filters,
  except?: PickKey,
): (row: Facts) => boolean {
  const { q = "", past, archived } = filters;
  const { from, to } = isBackwards(filters) ? {} : filters;
  const found = matcher(q);
  const late = LATENESS.find(({ value }) => value === filters.late);
  const inPick = (row: Facts, key: PickKey) => {
    const value = row[key];
    const picked = filters[key];
    if (!picked) {
      return archived || value === undefined || value !== config.heldBack;
    }
    if (value === undefined || !picked.includes(value)) return false;
    if (key !== "status" || value !== "overdue" || !late) return true;
    return (
      row.late !== undefined && row.late >= late.from && row.late <= late.to
    );
  };
  return (row) => {
    if (Boolean(row.archived) !== Boolean(archived)) return false;
    if (!found(row.text)) return false;
    if (config.picks.some(({ key }) => key !== except && !inPick(row, key))) {
      return false;
    }
    if (past && !row.late) return false;
    if (!from && !to) return true;
    const { day } = row;
    return day !== undefined && (!from || day >= from) && (!to || day <= to);
  };
}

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

/** In the order of the choices to pick from. */
const byRole =
  ({ picks }: ListConfig) =>
  (a: Facts, b: Facts) => {
    const roles = picks.find(({ key }) => key === "role")?.choices ?? [];
    const place = ({ role = "" }: Facts) => roles.findIndex(is(role));
    return place(a) - place(b) || byName(a, b);
  };

/** The rows to show, in order. `rows` come newest first. */
export function shownRows<Row>(
  config: ListConfig,
  rows: readonly Facts<Row>[],
  filters: Filters,
): Facts<Row>[] {
  const shown = rows.filter(keeps(config, filters));
  switch (filters.sort ?? config.sorts[0]?.value) {
    case "oldest":
      return shown.reverse();
    case "due":
      return shown.sort(by((row) => row.due));
    case "highest":
      return shown.sort(by((row) => row.cents, -1));
    case "name":
      return shown.sort(byName);
    case "role":
      return shown.sort(byRole(config));
    default:
      return shown;
  }
}

/** How many of a status that is kept out would show if it was picked. None
 * once a status is: then it is out like any other. */
export const heldBack = (
  config: ListConfig,
  rows: readonly Facts[],
  filters: Filters,
): number =>
  config.heldBack === undefined || filters.status || filters.archived
    ? 0
    : rows.filter(keeps(config, { ...filters, status: [config.heldBack] }))
        .length;

/** What is on screen, in words: "4 of 10 invoices, $10,390.50 billed". Where
 * some of that is paid, it goes on ", $2,000.00 left to pay". A draft was never billed and a void one never will be, so neither is in the money.
 * An archived one is in no total either. */
export function resultsLine(
  config: ListConfig,
  rows: readonly Facts[],
  shown: readonly Facts[],
  filters: Filters,
): string {
  const { one, many, money } = config;
  const { archived } = filters;
  // Void ones count among them once they are asked for.
  const total = rows.filter(
    (row) =>
      Boolean(row.archived) === Boolean(archived) &&
      (archived ||
        row.status === undefined ||
        row.status !== config.heldBack ||
        filters.status?.includes(row.status)),
  ).length;
  const count = `${shown.length < total ? `${shown.length} of ` : ""}${total} ${
    archived ? "archived " : ""
  }${total === 1 ? one : many}`;
  const counted = shown.filter(
    ({ status }) => status !== "draft" && status !== "void",
  );
  if (!money || archived || counted.length === 0) return count;
  const cents = counted.reduce((sum, row) => sum + (row.cents ?? 0), 0);
  const left = counted.reduce(
    (sum, row) => sum + (row.leftCents ?? row.cents ?? 0),
    0,
  );
  return `${count}, ${formatMoney(cents)} ${money}${
    left === cents ? "" : `, ${formatMoney(left)} left to pay`
  }`;
}

/** A value nobody foresaw reads as it is stored, but for the capital. */
const labelOf = (
  { key, choices }: ListPick,
  rows: readonly Facts[],
  value: string,
): string =>
  choices.find(is(value))?.label ??
  (key === "customer"
    ? rows.find((row) => row.customer === value)?.name
    : undefined) ??
  value.charAt(0).toUpperCase() + value.slice(1);

/** Everything to pick, each with how many picking it alone would show: the
 * other filters count, what is picked here does not. */
export function choicesOf(
  config: ListConfig,
  pick: ListPick,
  rows: readonly Facts[],
  filters: Filters,
): (Choice & { count: number })[] {
  const { key } = pick;
  const counts = new Map(pick.choices.map(({ value }) => [value, 0]));
  const names = new Map(pick.choices.map(({ value, label }) => [value, label]));
  const under = keeps(config, filters, key);
  for (const row of rows) {
    const value = row[key];
    if (value === undefined) continue;
    if (!names.has(value)) {
      names.set(value, labelOf(pick, [row], value));
      counts.set(value, 0);
    }
    if (under(row)) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const all = [...names].map(([value, label]) => ({
    value,
    label,
    count: counts.get(value) ?? 0,
  }));
  return key === "customer"
    ? all.sort((a, b) => a.label.localeCompare(b.label))
    : all;
}

/** Drops a customer, or a status nobody foresaw, that no row has: an old link,
 * or a record since removed. Without the rows nobody can tell. */
export function settled(
  config: ListConfig,
  rows: readonly Facts[],
  filters: Filters,
): Filters {
  const known = { ...filters };
  for (const { key, choices, open } of config.picks) {
    if (!open || !filters[key]) continue;
    const used = new Set(rows.map((row) => row[key]));
    known[key] = filters[key].filter(
      (value) => used.has(value) || choices.some(is(value)),
    );
  }
  return tidy(config, known);
}

/** What is picked, in the words its button shows: one by name, more by how
 * many. Nothing when none is. */
export function pickedLabel(
  pick: ListPick,
  rows: readonly Facts[],
  filters: Filters,
): string | undefined {
  const [first, ...more] = filters[pick.key] ?? [];
  if (first === undefined) return undefined;
  return more.length > 0
    ? `${more.length + 1} picked`
    : labelOf(pick, rows, first);
}

/** The range with a name that is picked now. */
export const namedRange = (
  ranges: readonly Range[],
  { past, from, to }: Filters,
): Range | undefined =>
  ranges.find((r) => r.past === past && r.from === from && r.to === to);

/** The days picked, by name when they are a range with one. */
export function daysLabel(
  config: ListConfig,
  filters: Filters,
  now: number,
): string | undefined {
  const { from, to } = filters;
  const range = namedRange(quickRanges(config, now), filters);
  if (range) return range.label;
  const say = (day: string) => formatDay(dayToInstant(day) as number);
  if (!to) return from && `from ${say(from)}`;
  if (!from) return `up to ${say(to)}`;
  if (from === to) return say(from);
  // It narrows nothing until it is put right.
  const wrong = isBackwards(filters) ? ", not in order" : "";
  return `${say(from)} to ${say(to)}${wrong}`;
}

export type Active = {
  key: string;
  label: string;
  /** The filters with this one taken off. */
  without: Filters;
};

/** What hides rows now, each in words and with the way to take it off. The
 * search has its own box, and the archived switch its own notice. */
export function activeFilters(
  config: ListConfig,
  rows: readonly Facts[],
  filters: Filters,
  now: number,
): Active[] {
  const howLate = LATENESS.find(({ value }) => value === filters.late)?.label;
  const active: Active[] = config.picks.flatMap((pick) =>
    (filters[pick.key] ?? []).map((value, _, all) => ({
      key: `${pick.key}-${value}`,
      label:
        labelOf(pick, rows, value) +
        (howLate && pick.key === "status" && value === "overdue"
          ? `, ${howLate}`
          : ""),
      without: { ...filters, [pick.key]: all.filter((v) => v !== value) },
    })),
  );
  const days = daysLabel(config, filters, now);
  if (days) {
    active.push({
      key: "date",
      label: `${config.date}: ${days}`,
      without: {
        ...filters,
        past: undefined,
        from: undefined,
        to: undefined,
      },
    });
  }
  return active.map((one) => ({ ...one, without: tidy(config, one.without) }));
}

/** Without the search and every filter. The order and the archived switch
 * stay: neither hides a record from the list it is in. */
export const cleared = ({ sort, archived }: Filters): Filters => ({
  ...(sort ? { sort } : {}),
  ...(archived ? { archived } : {}),
});

export type Range = Pick<Filters, "past" | "from" | "to"> & { label: string };

/** The ranges to pick with one press. */
export function quickRanges({ ahead }: ListConfig, now: number): Range[] {
  const today = dayOf(now);
  const first = `${today.slice(0, 8)}01`;
  // The 28th and four days is always in the next month.
  const next = `${addDays(`${today.slice(0, 8)}28`, 4).slice(0, 8)}01`;
  const month = { label: "This month", from: first, to: addDays(next, -1) };
  if (ahead) {
    const after = `${addDays(next, 31).slice(0, 8)}01`;
    return [
      { label: "Past due", past: true },
      { label: "Next 7 days", from: today, to: addDays(today, 6) },
      month,
      { label: "Next month", from: next, to: addDays(after, -1) },
    ];
  }
  const lastEnd = addDays(first, -1);
  const year = today.slice(0, 4);
  return [
    month,
    { label: "Last month", from: `${lastEnd.slice(0, 8)}01`, to: lastEnd },
    { label: "This year", from: `${year}-01-01`, to: `${year}-12-31` },
  ];
}
