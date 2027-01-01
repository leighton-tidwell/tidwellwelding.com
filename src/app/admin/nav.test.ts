import { describe, expect, it } from "vitest";
import {
  type Permission,
  ROLE_PERMISSIONS,
  type Role,
} from "../../../convex/lib/permissions";
import {
  groupSections,
  openingSection,
  type Section,
  visibleSections,
} from "./nav";

const labelsFor = (role: Role) => {
  const held = new Set<Permission>(ROLE_PERMISSIONS[role]);
  return visibleSections((p) => held.has(p)).map((s) => s.label);
};

describe("visibleSections", () => {
  it("never shows a reserved section, even to someone allowed everything", () => {
    const labels = visibleSections(() => true).map((s) => s.label);
    expect(labels).not.toContain("Today");
  });

  it("shows a section only when every permission it needs is held", () => {
    const sections: Section[] = [
      {
        id: "slips",
        label: "Packing slips",
        icon: "truck",
        group: "billing",
        ready: true,
        needs: ["jobs.read.all", "jobs.write"],
      },
      {
        id: "people",
        label: "People",
        icon: "users",
        group: "team",
        ready: true,
        needs: ["users.read"],
      },
    ];
    const held = new Set<Permission>(["jobs.read.all", "users.read"]);
    expect(
      visibleSections((p) => held.has(p), sections).map((s) => s.label),
    ).toEqual(["People"]);
  });

  it("gives the owner every built section", () => {
    expect(labelsFor("owner")).toEqual([
      "Overview",
      "Jobs",
      "Quote requests",
      "Quotes",
      "Invoices",
      "Packing slips",
      "Proposals",
      "Customers",
      "People",
      "Onboarding",
      "Time",
      "Settings",
      "Resources",
    ]);
  });

  it("gives HR the overview for its hours, jobs, customers, People, Onboarding and the time clock, with no money screens", () => {
    expect(labelsFor("hr")).toEqual([
      "Overview",
      "Jobs",
      "Customers",
      "People",
      "Onboarding",
      "Time",
      "Resources",
    ]);
  });

  it("gives a manager jobs, customers and the time clock, with money left out", () => {
    expect(labelsFor("manager")).toEqual([
      "Jobs",
      "Customers",
      "Time",
      "Resources",
    ]);
  });

  it("gives an employee the jobs they are on and their own time clock", () => {
    expect(labelsFor("employee")).toEqual(["Jobs", "Time", "Resources"]);
  });

  it("shows a section with needsAny when any one of those is held", () => {
    const sections: Section[] = [
      {
        id: "jobs",
        label: "Jobs",
        icon: "wrench",
        group: "work",
        ready: true,
        needs: [],
        needsAny: ["jobs.read.all", "jobs.read.assigned"],
      },
    ];
    const label = (held: Permission[]) =>
      visibleSections((p) => held.includes(p), sections).map((s) => s.label);
    expect(label(["jobs.read.assigned"])).toEqual(["Jobs"]);
    expect(label(["time.own"])).toEqual([]);
  });
});

describe("the Time section", () => {
  const timeShown = (held: Permission[]) =>
    visibleSections((p) => held.includes(p)).some((s) => s.id === "time");

  it("opens for anyone who punches or reads timesheets, and no one else", () => {
    expect(timeShown(["time.read.all"])).toBe(true);
    expect(timeShown(["time.read.team"])).toBe(true);
    expect(timeShown(["jobs.read.all", "users.read"])).toBe(false);
  });
});

describe("groupSections", () => {
  it("ends Billing with Proposals, and the nav with Help", () => {
    const groups = groupSections(visibleSections(() => true));
    const billing = groups.find((g) => g.id === "billing");
    expect(billing?.sections.at(-1)?.id).toBe("proposals");
    expect(groups.at(-1)?.id).toBe("help");
  });

  it("drops a heading when none of its sections are visible", () => {
    const sections: Section[] = [
      {
        id: "jobs",
        label: "Jobs",
        icon: "wrench",
        group: "work",
        ready: true,
        needs: [],
      },
      {
        id: "time",
        label: "Time",
        icon: "clock",
        group: "team",
        ready: true,
        needs: [],
      },
    ];
    expect(groupSections(sections).map((g) => g.label)).toEqual([
      "Work",
      "Team",
    ]);
  });
});

describe("openingSection", () => {
  const opensOn = (role: Role, denied: Permission[] = []) => {
    const held = new Set<Permission>(ROLE_PERMISSIONS[role]);
    for (const p of denied) held.delete(p);
    return openingSection(
      role,
      visibleSections((p) => held.has(p)),
    );
  };

  it.each([
    ["employee", "time"],
    ["manager", "jobs"],
    ["hr", "time"],
    ["owner", "overview"],
    ["developer", "jobs"],
  ] as const)("opens %s on %s", (role, section) => {
    expect(opensOn(role)).toBe(section);
  });

  it("falls back to the first section in the nav when an override hides the usual one", () => {
    expect(opensOn("employee", ["time.own"])).toBe("jobs");
  });

  it("keeps the owner on Overview while one of its cards is left", () => {
    expect(opensOn("owner", ["financials.read"])).toBe("overview");
    expect(opensOn("owner", ["financials.read", "time.read.all"])).toBe("jobs");
  });

  it("stands Overview in only when there is nothing else", () => {
    const only = (...ids: string[]) =>
      visibleSections(() => true).filter(({ id }) => ids.includes(id));
    expect(openingSection("employee", only("overview", "invoices"))).toBe(
      "invoices",
    );
    expect(openingSection("employee", only("overview"))).toBe("overview");
  });

  it("opens on nothing when no section is visible", () => {
    expect(openingSection("employee", [])).toBeUndefined();
  });
});
