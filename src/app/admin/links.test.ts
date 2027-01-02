import { beforeEach, describe, expect, test } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { shopWeekStart } from "../../../convex/lib/timesheet";
import { hrefOf, type View, viewIn } from "./links";

beforeEach(() => window.history.replaceState(null, "", "/admin"));

const search = (view: View) => new URL(hrefOf(view), "https://x.test").search;

describe("a link to a screen", () => {
  const screens: View[] = [
    { name: "jobs" },
    {
      name: "invoices",
      q: "gate & rail",
      status: ["sent", "overdue"],
      late: "31-60",
      customer: ["c1", "c2"],
      from: "2027-01-01",
      to: "2027-01-31",
      sort: "due",
      archived: true,
    },
    { name: "jobs", past: true },
    { name: "quote", id: "q1" as Id<"shopQuotes"> },
    { name: "proposals", status: ["expired"] },
    { name: "proposal", id: "p1" as Id<"shopQuotes"> },
    {
      name: "time",
      id: "eli" as Id<"adminUsers">,
      week: shopWeekStart(Date.UTC(2027, 2, 17, 18)),
    },
    { name: "settings" },
    { name: "profile" },
    { name: "tasks" },
    { name: "tasks", id: "optional-videos" },
    { name: "task", id: "a1" as Id<"onboardingAssignments"> },
    {
      name: "person-task",
      id: "a1" as Id<"onboardingAssignments">,
      person: "eli" as Id<"adminUsers">,
    },
    {
      name: "resources",
      q: "clock in & out",
      topic: ["Time clock", "Other"],
      type: ["pdf"],
    },
    { name: "people", role: ["no_role"], status: ["invited"], sort: "role" },
    { name: "onboarding" },
    { name: "onboarding", id: "not-given" },
    { name: "onboarding-give" },
    { name: "onboarding-lists" },
    { name: "onboarding-lists", id: "hr.employee" },
    { name: "resource", id: "r1" as Id<"resources"> },
    { name: "editResource", id: "r1" as Id<"resources"> },
  ];
  test.each(screens.map((view) => ({ view })))(
    "opens the same screen again: $view.name",
    ({ view }) => {
      expect(viewIn(search(view))).toEqual(view);
    },
  );

  test.each([
    ["invoices", "overdue", { status: ["overdue"] }],
    ["invoices", "paid", { status: ["paid"] }],
    // "Sent" took in the late ones too.
    ["invoices", "sent", { status: ["sent", "overdue"] }],
    ["quotes", "sent", { status: ["sent"] }],
    ["slips", "archived", { archived: true }],
  ])(
    "one from before there was more to pick still works: %s, %s",
    (screen, show, filters) => {
      const view = viewIn(`?screen=${screen}&show=${show}`);
      expect(view).toEqual({ name: screen, ...filters });
      expect(search(view as View)).not.toContain("show=");
    },
  );

  test("keeps the access key of a preview, and drops the last screen's parts", () => {
    window.history.replaceState(
      null,
      "",
      "/admin?key=abc&screen=time&id=eli&week=2027-03-15",
    );
    const link = new URL(hrefOf({ name: "jobs" }), "https://x.test");
    expect(Object.fromEntries(link.searchParams)).toEqual({
      key: "abc",
      screen: "jobs",
    });
  });

  test("any day of a week finds that week", () => {
    expect(viewIn("?screen=time&week=2027-03-18")).toEqual(
      viewIn("?screen=time&week=2027-03-15"),
    );
  });

  test.each(["", "?screen=nope", "?screen=job", "?screen=job&id="])(
    "one that names no screen opens none: %s",
    (bad) => {
      expect(viewIn(bad)).toBeNull();
    },
  );

  test.each([
    ["?screen=invoices&id=i1", { name: "invoices" }],
    ["?screen=invoices&show=nope", { name: "invoices" }],
    [
      "?screen=invoices&show=&status=paid",
      { name: "invoices", status: ["paid"] },
    ],
    [
      "?screen=invoices&show=sent&status=paid",
      { name: "invoices", status: ["paid"] },
    ],
    ["?screen=job&id=j1&show=archived", { name: "job", id: "j1" }],
    [
      "?screen=jobs&sort=highest&status=paid,lead",
      { name: "jobs", status: ["lead"] },
    ],
    [
      "?screen=customers&status=active,owes&from=2027-01-01&customer=c1",
      { name: "customers", status: ["owes"] },
    ],
    [
      "?screen=quotes&from=soon&to=2027-03-31&sort=sideways&archived=maybe",
      { name: "quotes", to: "2027-03-31" },
    ],
    [
      "?screen=people&archived=true&role=hr&q=",
      { name: "people", role: ["hr"] },
    ],
    [
      "?screen=invoices&late=31-60&status=sent",
      { name: "invoices", status: ["sent"] },
    ],
    [
      "?screen=invoices&status=overdue&late=soon",
      { name: "invoices", status: ["overdue"] },
    ],
    ["?screen=jobs&week=2027-03-15", { name: "jobs" }],
  ])("what the screen does not use is left out: %s", (link, view) => {
    expect(viewIn(link)).toEqual(view);
  });

  test("a person's task needs both, and no other screen takes the person", () => {
    const link = "?screen=person-task&id=a1&person=eli";
    expect(viewIn(link)).toEqual({
      name: "person-task",
      id: "a1",
      person: "eli",
    });
    expect(viewIn("?screen=person-task&id=a1")).toBeNull();
    expect(viewIn("?screen=person-task&person=eli")).toBeNull();
    window.history.replaceState(null, "", `/admin${link}`);
    expect(search({ name: "people" })).toBe("?screen=people");
  });

  test("your required tasks open at a part they have, and at no other", () => {
    expect(viewIn("?screen=tasks&id=optional-videos")).toEqual({
      name: "tasks",
      id: "optional-videos",
    });
    expect(viewIn("?screen=tasks&id=a1")).toEqual({ name: "tasks" });
  });

  test("a week that is not a date is left out", () => {
    expect(viewIn("?screen=time&week=soon")).toEqual({ name: "time" });
  });
});
