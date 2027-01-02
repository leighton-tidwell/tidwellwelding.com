import type { IconName } from "@/components/ds/icon";
import {
  JOB_READ,
  type Permission,
  type Role,
} from "../../../convex/lib/permissions";

/**
 * Every section the console will have, in the order the nav shows them. This
 * is the one list the sidebar and the phone drawer both render from.
 *
 * `ready: false` reserves a slot for a section that is planned but not built
 * yet (docs/admin-rbac-jobs.md); it never renders. `visibleSections` shows an
 * item only when the viewer holds every permission in `needs` and, if it has
 * `needsAny`, at least one of those. Hiding is a convenience: the server refuses the data
 * regardless (convex/lib/access.ts).
 */
export type SectionId =
  | "overview"
  | "today"
  | "jobs"
  | "requests"
  | "quotes"
  | "proposals"
  | "invoices"
  | "slips"
  | "customers"
  | "people"
  | "onboarding"
  | "time"
  | "settings"
  | "resources";

/** Headings the sidebar and the drawer group sections under, in order. The
 * first group needs none: Overview stands above them all. */
export const GROUPS = [
  { id: "top", label: null },
  { id: "work", label: "Work" },
  { id: "billing", label: "Billing" },
  { id: "contacts", label: "Contacts" },
  { id: "team", label: "Team" },
  // Never seen as a group: Settings, all there is in it, is in the account menu
  // (shell.tsx).
  { id: "admin", label: "Admin" },
  { id: "help", label: "Help" },
] as const;

export type GroupId = (typeof GROUPS)[number]["id"];

export type Section = {
  id: SectionId;
  label: string;
  icon: IconName;
  group: GroupId;
  ready: boolean;
  /** Every permission the section needs; all of them must be held. */
  needs: readonly Permission[];
  /** Permissions of which the viewer needs at least one. */
  needsAny?: readonly Permission[];
};

export const SECTIONS: readonly Section[] = [
  {
    id: "overview",
    label: "Overview",
    icon: "chart-column",
    group: "top",
    ready: true,
    needs: [],
    // The money cards need the first, team hours the second. Each card shows
    // to those who hold its own.
    needsAny: ["financials.read", "time.read.all"],
  },
  {
    // A worker's own day, which is not what Overview is for.
    id: "today",
    label: "Today",
    icon: "sun",
    group: "work",
    ready: false,
    needs: ["time.own"],
  },
  {
    id: "jobs",
    label: "Jobs",
    icon: "wrench",
    group: "work",
    ready: true,
    // Any one of the three read scopes; the list shows only what it covers.
    needs: [],
    needsAny: JOB_READ,
  },
  {
    id: "requests",
    label: "Quote requests",
    icon: "inbox",
    group: "work",
    ready: true,
    needs: ["quotes.inbox"],
  },
  {
    id: "quotes",
    label: "Quotes",
    icon: "file-text",
    group: "billing",
    ready: true,
    needs: ["financials.read"],
  },
  {
    id: "invoices",
    label: "Invoices",
    icon: "receipt",
    group: "billing",
    ready: true,
    needs: ["financials.read"],
  },
  {
    id: "slips",
    label: "Packing slips",
    icon: "truck",
    group: "billing",
    ready: true,
    // The screen is mostly a creation form, so reading alone isn't enough.
    needs: ["jobs.read.all", "jobs.write"],
  },
  {
    id: "proposals",
    label: "Proposals",
    icon: "list-checks",
    group: "billing",
    ready: true,
    needs: ["financials.read"],
  },
  {
    id: "customers",
    label: "Customers",
    icon: "book-user",
    group: "contacts",
    ready: true,
    // The customer page leaves out quotes, invoices and totals without
    // financials.read, so reading customers is enough.
    needs: ["businesses.read"],
  },
  {
    id: "people",
    label: "People",
    icon: "users",
    group: "team",
    ready: true,
    needs: ["users.read"],
  },
  {
    id: "onboarding",
    label: "Onboarding",
    icon: "user-check",
    group: "team",
    ready: true,
    needs: ["onboarding.manage"],
  },
  {
    id: "time",
    label: "Time",
    icon: "clock",
    group: "team",
    ready: true,
    needs: [],
    // The screen shows the punch card to people who punch and timesheets to
    // people who read them, so either is reason enough to open it.
    needsAny: ["time.own", "time.read.team", "time.read.all"],
  },
  {
    id: "settings",
    label: "Settings",
    icon: "settings",
    group: "admin",
    ready: true,
    needs: ["settings.shop"],
  },
  {
    // The console leaves it out for someone with nothing in it to see.
    id: "resources",
    label: "Resources",
    icon: "play",
    group: "help",
    ready: true,
    needs: [],
  },
];

/** The sections this viewer should see: built ones whose every permission
 * they hold. A reserved section's `needs` is provisional until its screen is
 * built; the spec decides it then. */
export function visibleSections(
  can: (permission: Permission) => boolean,
  sections: readonly Section[] = SECTIONS,
): Section[] {
  return sections.filter(
    (section) =>
      section.ready &&
      section.needs.every(can) &&
      (section.needsAny === undefined || section.needsAny.some(can)),
  );
}

/** Visible sections under their sidebar headings, empty groups dropped. */
export function groupSections(
  sections: readonly Section[],
): { id: GroupId; label: string | null; sections: Section[] }[] {
  return GROUPS.map((group) => ({
    ...group,
    sections: sections.filter((section) => section.group === group.id),
  })).filter((group) => group.sections.length > 0);
}

/** The section each role's console opens on: the one that role works in most.
 * Employees clock in, HR looks after hours, managers and developers start from
 * the work, and the owner looks over the money and the hours. */
const OPENS_ON: Record<Role, SectionId> = {
  employee: "time",
  manager: "jobs",
  hr: "time",
  owner: "overview",
  developer: "jobs",
};

/** Where this viewer's console opens. An override can hide a role's usual
 * section; the first one in nav order stands in, and Overview only when there
 * is nothing else. Undefined when the account can see no section at all. */
export function openingSection(
  role: Role,
  sections: readonly Section[],
): SectionId | undefined {
  const ids = groupSections(sections).flatMap((g) =>
    g.sections.map((s) => s.id),
  );
  if (ids.includes(OPENS_ON[role])) return OPENS_ON[role];
  return ids.find((id) => id !== "overview") ?? ids[0];
}
