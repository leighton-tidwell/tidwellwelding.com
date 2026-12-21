import type { IconName } from "@/components/ds/icon";
import { JOB_READ, type Permission } from "../../../convex/lib/permissions";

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
  | "today"
  | "jobs"
  | "businesses"
  | "quotes"
  | "invoices"
  | "slips"
  | "customers"
  | "people"
  | "time"
  | "settings";

/** Headings the sidebar and the drawer group sections under, in order. */
export const GROUPS = [
  { id: "work", label: "Work" },
  { id: "billing", label: "Billing" },
  { id: "contacts", label: "Contacts" },
  { id: "team", label: "Team" },
  { id: "admin", label: "Admin" },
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
    id: "businesses",
    label: "Businesses",
    icon: "building",
    group: "contacts",
    ready: false,
    needs: ["businesses.read"],
  },
  {
    id: "quotes",
    label: "Quotes",
    icon: "inbox",
    group: "work",
    ready: true,
    needs: ["quotes.inbox"],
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
  // Each customer opens its business page (docs/admin-rbac-jobs.md, PR 2).
  // Retire this slot when the Businesses list replaces it, not alongside.
  {
    id: "customers",
    label: "Customers",
    icon: "book-user",
    group: "contacts",
    ready: true,
    // The business page leaves out invoices and totals without
    // financials.read, so reading businesses is enough.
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
    ready: false,
    needs: ["settings.shop"],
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
): { id: GroupId; label: string; sections: Section[] }[] {
  return GROUPS.map((group) => ({
    ...group,
    sections: sections.filter((section) => section.group === group.id),
  })).filter((group) => group.sections.length > 0);
}
