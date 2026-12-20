import type { IconName } from "@/components/ds/icon";
import type { Permission } from "../../../convex/lib/permissions";

/**
 * Every section the console will have, in the order the nav shows them. This
 * is the one list the sidebar and the phone drawer both render from.
 *
 * `ready: false` reserves a slot for a section that is planned but not built
 * yet (docs/admin-rbac-jobs.md); it never renders. Each item names every
 * permission it needs and `visibleSections` shows it only when the viewer
 * holds all of them. Hiding is a convenience: the server refuses the data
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
    ready: false,
    needs: ["jobs.read.assigned"],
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
  // Folds into Businesses once that screen ships (docs/admin-rbac-jobs.md,
  // PR 2); retire this slot then rather than showing both.
  {
    id: "customers",
    label: "Customers",
    icon: "book-user",
    group: "contacts",
    ready: true,
    // The detail page shows what each customer was billed.
    needs: ["businesses.read", "financials.read"],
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
    ready: false,
    needs: ["time.own"],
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
    (section) => section.ready && section.needs.every(can),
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
