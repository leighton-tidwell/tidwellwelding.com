import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { Questions } from "./ask";
import { JobDetail } from "./jobs";

const h = vi.hoisted(() => ({
  answer: async () => {},
  data: {} as Record<string, unknown>,
  sent: [] as unknown[],
}));
vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) => h.data[getFunctionName(fn)],
  useMutation: () => async (args: unknown) => {
    h.sent.push(args);
    await h.answer();
  },
  useAction: () => async () => {},
}));
afterEach(cleanup);

const nothing = () => {};
const BACK = {
  label: "All jobs",
  to: { name: "jobs" },
  onOpen: () => {},
} as const;
const jobIs = (over: object) => {
  h.data = {
    "jobs:get": {
      job: {
        _id: "j1",
        number: "TSWS-J-1",
        title: "Gate",
        status: "lead",
        siteAddress: "1 Mill Rd",
        ...over,
      },
      can: { edit: true },
      contact: null,
      contacts: [],
      crew: [],
      pastCrew: [],
      contactHistory: [],
      packingSlips: [],
    },
  };
};
const detail = () => (
  <JobDetail
    onArchive={() => {}}
    onOpenRoot={() => {}}
    token="t"
    id={"j1" as Id<"jobs">}
    canArchive={false}
    back={BACK}
    onOpenInvoice={nothing}
    onOpenSlip={nothing}
    onOpenRequest={nothing}
    onOpenQuote={nothing}
    onOpenProposal={nothing}
    onOpenCustomer={nothing}
  />
);

beforeEach(() => {
  h.sent = [];
  jobIs({});
});

test("saving sends only the edited boxes, so it can't undo what someone else saved", async () => {
  const user = userEvent.setup();
  const { rerender } = render(detail());
  await user.click(screen.getByRole("button", { name: "Edit job" }));
  const title = screen.getByLabelText(/^Title/);
  await user.type(title, " two");
  expect(screen.queryByText(/changed while you were editing/)).toBeNull();

  jobIs({ siteAddress: "9 New Rd" });
  rerender(detail());
  expect(
    screen.getByText(/changed while you were editing/).parentElement,
  ).toHaveRole("status");
  expect(title).toHaveValue("Gate two");
  await user.click(screen.getByRole("button", { name: "Save job" }));
  expect(h.sent).toEqual([
    { token: "t", id: "j1", title: "Gate two", were: { title: "Gate" } },
  ]);
});

test("Cancel waits for the save it would hide", async () => {
  let saved = () => {};
  h.answer = () =>
    new Promise((resolve) => {
      saved = resolve;
    });
  const user = userEvent.setup();
  render(detail());
  await user.click(screen.getByRole("button", { name: "Edit job" }));
  await user.type(screen.getByLabelText(/^Title/), " two");
  await user.click(screen.getByRole("button", { name: "Save job" }));
  const cancel = screen.getByRole("button", { name: "Cancel" });
  expect(cancel).toHaveAttribute("aria-disabled", "true");
  h.answer = async () => {};
  await act(async () => saved());
});

test("Cancel asks before it throws away what was typed", async () => {
  const user = userEvent.setup();
  render(
    <>
      {detail()}
      <Questions />
    </>,
  );
  await user.click(screen.getByRole("button", { name: "Edit job" }));
  const title = screen.getByLabelText(/^Title/);
  await user.type(title, " two");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(title).toHaveValue("Gate two");
});

test("dropping the edits starts over with the new details", async () => {
  const user = userEvent.setup();
  const { rerender } = render(detail());
  await user.click(screen.getByRole("button", { name: "Edit job" }));
  await user.type(screen.getByLabelText(/^Title/), " two");
  jobIs({ siteAddress: "9 New Rd" });
  rerender(detail());
  await user.click(screen.getByRole("button", { name: /^Drop my edits/ }));
  expect(screen.getByLabelText(/^Title/)).toHaveValue("Gate");
  expect(screen.getByLabelText("Site address")).toHaveValue("9 New Rd");
});

test("typing in a job somebody else archives waits out of sight until it is restored", async () => {
  const user = userEvent.setup();
  const { rerender } = render(detail());
  await user.click(screen.getByRole("button", { name: "Edit job" }));
  const title = screen.getByLabelText(/^Title/);
  await user.type(title, "s");
  jobIs({ archivedAt: 1 });
  rerender(detail());
  expect(title).not.toBeVisible();
  // The box they were in is gone from sight, so the focus moves to the reason.
  expect(screen.getByText(/What you typed is not saved/)).toHaveFocus();
  jobIs({});
  rerender(detail());
  expect(title).toBeVisible();
  expect(title).toHaveValue("Gates");
});

test("Cancel does not ask once a job's typing is undone", async () => {
  const user = userEvent.setup();
  render(
    <>
      {detail()}
      <Questions />
    </>,
  );
  await user.click(screen.getByRole("button", { name: "Edit job" }));
  await user.type(screen.getByLabelText(/^Title/), "s{Backspace}");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByLabelText(/^Title/)).toBeNull();
});

test("a slow save is not taken for somebody else's, and theirs is named", async () => {
  let saved = () => {};
  h.answer = () =>
    new Promise((resolve) => {
      saved = resolve;
    });
  const user = userEvent.setup();
  const { rerender } = render(detail());
  await user.click(screen.getByRole("button", { name: "Edit job" }));
  const title = screen.getByLabelText(/^Title/);
  await user.type(title, " two");
  await user.click(screen.getByRole("button", { name: "Save job" }));
  await user.type(title, " more");
  jobIs({ title: "Gate two" });
  rerender(detail());
  await act(async () => saved());
  expect(title).toHaveValue("Gate two more");
  expect(screen.queryByText(/changed while you were editing/)).toBeNull();

  jobIs({ title: "Fence" });
  rerender(detail());
  expect(
    screen
      .getByText(/^Someone else changed Title to “Fence”/)
      .closest("[role=status]"),
  ).not.toBeNull();
  expect(title).toHaveAccessibleDescription(/^Someone else changed Title/);
  h.answer = async () => {};
});

test("a change to the same box while a save is refused is named", async () => {
  let refuse = () => {};
  h.answer = () =>
    new Promise((_, reject) => {
      refuse = () => reject(new Error("no"));
    });
  const user = userEvent.setup();
  const { rerender } = render(detail());
  await user.click(screen.getByRole("button", { name: "Edit job" }));
  await user.type(screen.getByLabelText(/^Title/), " two");
  await user.click(screen.getByRole("button", { name: "Save job" }));
  jobIs({ title: "Fence" });
  rerender(detail());
  await act(async () => refuse());
  expect(
    screen.getByText(/^Someone else changed Title to “Fence”/),
  ).toBeVisible();
  h.answer = async () => {};
});
