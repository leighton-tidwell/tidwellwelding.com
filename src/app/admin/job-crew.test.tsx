import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { JobDetail } from "./jobs";

const h = vi.hoisted(() => ({ page: {} as object, sent: [] as unknown[] }));

// Only the job page itself has data; the cards inside it stay loading.
vi.mock("convex/react", () => ({
  useQuery: (_fn: unknown, args: object) => ("id" in args ? h.page : undefined),
  useMutation: () => async (args: unknown) => void h.sent.push(args),
}));

beforeEach(() => {
  h.sent = [];
});
afterEach(cleanup);

function jobPage(needsReason: boolean) {
  h.page = {
    job: { _id: "j1", number: "TSWS-J-010127", title: "Gate", status: "lead" },
    can: { assign: true },
    crew: [
      { _id: "a1", name: "Eli Park", from: 0, movable: true, needsReason },
      { _id: "a2", name: "Jo Reyes", from: 0, movable: true, needsReason },
    ],
    pastCrew: [],
    contactHistory: [],
    packingSlips: [],
  };
  const nothing = () => {};
  return (
    <JobDetail
      token="t"
      id={"j1" as Id<"jobs">}
      onBack={nothing}
      onOpenInvoice={nothing}
      onOpenSlip={nothing}
      onOpenRequest={nothing}
      onOpenQuote={nothing}
      onOpenCustomer={nothing}
    />
  );
}
const takeOff = () => screen.getByRole("button", { name: "Take off Eli Park" });

test("someone clocked in to the job comes off only with a reason", async () => {
  render(jobPage(true));
  const user = userEvent.setup();
  await user.click(takeOff());
  expect(
    screen.getByRole("heading", { name: "Take Eli Park off this job?" }),
  ).toHaveFocus();

  await user.click(screen.getByRole("button", { name: "Take off job" }));
  const reason = screen.getByLabelText(/^Reason/);
  expect(reason).toHaveFocus();
  expect(h.sent).toEqual([]);

  await user.type(reason, "Needed at the shop");
  await user.click(screen.getByRole("button", { name: "Take off job" }));
  expect(h.sent).toEqual([
    { token: "t", assignmentId: "a1", reason: "Needed at the shop" },
  ]);
  expect(screen.getByRole("heading", { name: "Crew" })).toHaveFocus();
});

test("Cancel takes nobody off and goes back to the button", async () => {
  render(jobPage(true));
  const user = userEvent.setup();
  await user.click(takeOff());
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(takeOff()).toHaveFocus();
  expect(h.sent).toEqual([]);
});

test("starting on someone else asks before a typed reason is lost", async () => {
  const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(jobPage(true));
  const user = userEvent.setup();
  await user.click(takeOff());
  await user.type(screen.getByLabelText(/^Reason/), "Needed");
  await user.click(screen.getByRole("button", { name: "Take off Jo Reyes" }));
  expect(ask).toHaveBeenCalledOnce();
  expect(screen.getByLabelText(/^Reason/)).toHaveValue("Needed");
});

test("if they clock out while the form is open, it stops asking for a reason", async () => {
  const { rerender } = render(jobPage(true));
  const user = userEvent.setup();
  await user.click(takeOff());
  rerender(jobPage(false));
  expect(screen.getByText(/no longer clocked in/)).toBeInTheDocument();
  expect(screen.queryByLabelText(/^Reason/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Take off job" }));
  expect(h.sent).toMatchObject([{ assignmentId: "a1" }]);
});
