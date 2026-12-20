import { describe, expect, it } from "vitest";
import {
  type Permission,
  ROLE_PERMISSIONS,
  type Role,
} from "../../../convex/lib/permissions";
import { groupSections, type Section, visibleSections } from "./nav";

const labelsFor = (role: Role) => {
  const held = new Set<Permission>(ROLE_PERMISSIONS[role]);
  return visibleSections((p) => held.has(p)).map((s) => s.label);
};

describe("visibleSections", () => {
  it("never shows a reserved section, even to someone allowed everything", () => {
    const labels = visibleSections(() => true).map((s) => s.label);
    expect(labels).not.toContain("Jobs");
    expect(labels).not.toContain("Time");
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
      "Quotes",
      "Invoices",
      "Packing slips",
      "Customers",
      "People",
    ]);
  });

  it("gives HR customers and People, with no money screens", () => {
    expect(labelsFor("hr")).toEqual(["Customers", "People"]);
  });

  it("gives a manager customers, whose pages leave money out", () => {
    expect(labelsFor("manager")).toEqual(["Customers"]);
  });

  it("gives an employee no section until jobs and time ship", () => {
    expect(labelsFor("employee")).toEqual([]);
  });
});

describe("groupSections", () => {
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
