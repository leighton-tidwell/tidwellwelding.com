import { cleanup, render, screen, within } from "@testing-library/react";
import type { FunctionReference, FunctionReturnType } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { configOf } from "./list-filters";
import People, { type Me } from "./people";

type Task = FunctionReturnType<
  typeof api.onboarding.forPerson
>["tasks"][number];

const server = vi.hoisted(() => ({
  people: [] as object[],
  loading: false,
  canGive: true,
  tasks: [] as object[],
  refusal: null as Error | null,
  asked: [] as unknown[],
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">, args: unknown) => {
    if (getFunctionName(fn) !== "onboarding:forPerson") return server.people;
    server.asked.push(args);
    if (server.refusal) throw server.refusal;
    if (server.loading) return undefined;
    return { canGive: server.canGive, tasks: server.tasks };
  },
  useMutation: () => async () => null,
  useAction: () => async () => null,
}));

/** 8:10 in the morning at the shop, on that day of December 2026. */
const day = (n: number) => Date.UTC(2026, 11, n, 14, 10);

const task = (title: string, fields: Partial<Task> = {}) => ({
  assignmentId: title,
  taskId: `of ${title}`,
  kind: "video",
  title,
  state: "open",
  givenAt: day(1),
  givenBy: "Hana Example",
  closedAt: null,
  closedBy: null,
  misfit: null,
  act: null,
  edition: null,
  ...fields,
});

const account = {
  title: null,
  status: "active",
  supervisorId: null,
  linkExpiresAt: null,
  overrides: [],
};

function open(
  id: string,
  tasks: object[],
  permissions = ["onboarding.manage"],
) {
  server.tasks = tasks;
  render(
    <People
      token="t"
      me={{ id: "hr", role: "hr", permissions } as unknown as Me}
      openId={id as Id<"adminUsers">}
      onOpen={() => {}}
      back={{ label: "All people", to: { name: "people" }, onOpen: () => {} }}
      filters={{}}
      onFilters={() => {}}
      config={configOf("people")}
      onGone={() => {}}
    />,
  );
}
const card = () => screen.getByRole("region", { name: "Required tasks" });
const rows = () =>
  within(screen.getByRole("list", { name: "Required tasks" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent?.replace(/\s+/g, " ").trim());

beforeEach(() => {
  Object.assign(server, {
    loading: false,
    canGive: true,
    refusal: null,
    asked: [],
  });
  server.people = [
    {
      ...account,
      id: "hr",
      name: "Hana Example",
      email: "h@x.test",
      role: "hr",
    },
    {
      ...account,
      id: "eli",
      name: "Eli Example",
      email: "e@x.test",
      role: "employee",
    },
    {
      ...account,
      id: "boss",
      name: "Olga Example",
      email: "o@x.test",
      role: "owner",
    },
  ];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("open tasks come first in the order given, then ended ones, newest first", () => {
  open("eli", [
    task("Oldest", { state: "done", closedAt: day(2) }),
    task("First open"),
    task("Newest", { state: "waived", closedAt: day(9), closedBy: "Olga" }),
    task("Second open", { givenBy: null }),
    task("Middle", { state: "done", closedAt: day(5), kind: "sign" }),
  ]);
  expect(server.asked).toContainEqual({ token: "t", userId: "eli" });
  expect(within(card()).getByText("3 of 5 closed.")).toBeInTheDocument();
  expect(rows()).toEqual([
    "First open Given Dec 1, 2026 by Hana Example To do",
    "Second open Given Dec 1, 2026 To do",
    "Newest Closed by Olga, Dec 9, 2026",
    "Middle Finished Dec 5, 2026, 8:10 AM Agreed and signed here",
    "Oldest Finished Dec 2, 2026, 8:10 AM Done, watched here",
  ]);
});

test("a paper that is only received never reads as agreed or signed", () => {
  const signed = { kind: "sign", state: "done", closedAt: day(3) } as const;
  const papers = [
    task("Pay", { ...signed, act: "agreed" }),
    task("Safety", { ...signed, act: "received" }),
  ];
  open("eli", papers);
  expect(rows()).toEqual([
    "Pay Finished Dec 3, 2026, 8:10 AM Agreed and signed here",
    "Safety Finished Dec 3, 2026, 8:10 AM Received here",
  ]);
  cleanup();
  open("hr", papers);
  expect(rows()).toEqual([
    "Pay Finished Dec 3, 2026, 8:10 AM Agreed and signed",
    "Safety Finished Dec 3, 2026, 8:10 AM Received",
  ]);
});

test("a finished task without a time never shows the day it was given", () => {
  open("eli", [task("Shop tour", { state: "done" })]);
  expect(rows()).toEqual(["Shop tour Done, watched here"]);
});

test.each`
  misfit              | id       | row
  ${"wrongWorkType"}  | ${"eli"} | ${"Given Dec 1, 2026 by Hana Example Doesn't fit their work type"}
  ${"wrongWorkType"}  | ${"hr"}  | ${"Given Dec 1, 2026 Not meant for your work type"}
  ${"workTypeNotSet"} | ${"eli"} | ${"Set a work type first. Doesn't fit their work type"}
  ${"workTypeNotSet"} | ${"hr"}  | ${"Given Dec 1, 2026 Your work type isn't set yet"}
  ${"notMarked"}      | ${"eli"} | ${"This document can't be opened yet. To do"}
  ${"notMarked"}      | ${"hr"}  | ${"This document can't be opened yet. To do"}
`("an open document with $misfit, on the page of $id", (given) => {
  const givenBy = given.id === "hr" ? null : "Hana Example";
  open(given.id, [
    task("Papers", { kind: "sign", misfit: given.misfit, givenBy }),
  ]);
  expect(rows()).toEqual([`Papers ${given.row}`]);
});

test("it asks only with the permission, and never for somebody above them", () => {
  open("eli", [task("Secret")]);
  expect(server.asked).toContainEqual({ token: "t", userId: "eli" });
  cleanup();
  server.asked = [];

  open("eli", [task("Secret")], ["users.manage"]);
  open("boss", [task("Secret")]);
  expect(
    screen.getAllByRole("complementary", { name: "Account actions" }),
  ).toHaveLength(2);
  expect(server.asked).toEqual([]);
  expect(screen.queryByText("Required tasks")).toBeNull();
});

test("a refusal stays in the card and tells nothing", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  server.refusal = new ConvexError("You do not have access to that.");
  open("eli", [task("Secret")]);
  const alert = within(card()).getByRole("alert");
  expect(alert).toHaveTextContent("This list didn't load");
  expect(card()).not.toHaveTextContent(/Secret|closed|access/);
  expect(screen.getByRole("region", { name: "Overrides" })).toBeVisible();
});

test("while it loads, the card says so and not that there are no tasks", () => {
  server.loading = true;
  open("eli", []);
  expect(within(card()).getByRole("status")).toHaveTextContent("Loading");
  expect(card()).not.toHaveTextContent("No onboarding set");
});

test("no tasks, and an account that is off", () => {
  open("eli", []);
  expect(card()).toHaveTextContent(
    /No onboarding setThey have no required tasks\.$/,
  );
  cleanup();

  server.canGive = false;
  open("eli", []);
  expect(card()).toHaveTextContent(
    "This account is off. Tasks can't be added or signed.",
  );
  cleanup();

  open("eli", [task("Still here")]);
  expect(card()).toHaveTextContent("This account is off.");
  expect(rows()).toHaveLength(1);
});

test("their own page uses the words of their own list", () => {
  open("hr", [
    task("Video", { givenBy: null }),
    task("Read", {
      kind: "acknowledge",
      state: "done",
      closedAt: day(3),
      givenBy: null,
    }),
  ]);
  expect(rows()).toEqual([
    "Video Given Dec 1, 2026 To do",
    "Read Finished Dec 3, 2026, 8:10 AM Received",
  ]);
  cleanup();
  open("hr", []);
  expect(card()).toHaveTextContent("You have no required tasks right now.");
});
