import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type FunctionReference, getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { Questions } from "./ask";
import { JobDetail } from "./jobs";
import { useUnsavedChanges } from "./unsaved-changes";

const h = vi.hoisted(() => ({
  page: {} as object,
  sent: [] as unknown[],
  /** What the server does with a change. */
  answer: async () => {},
}));

// Only the job page itself has data; the cards inside it stay loading.
vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) =>
    getFunctionName(fn) === "jobs:get" ? h.page : undefined,
  useMutation: () => async (args: unknown) => {
    h.sent.push(args);
    await h.answer();
  },
}));

beforeEach(() => {
  h.sent = [];
  h.answer = async () => {};
});
afterEach(cleanup);

function jobPage(
  needsReason: boolean,
  onIt = ["a1", "a2"],
  joNeedsReason = needsReason,
) {
  h.page = {
    job: { _id: "j1", number: "TSWS-J-010127", title: "Gate", status: "lead" },
    can: { assign: true },
    crew: [
      { _id: "a1", name: "Eli Park", from: 0, movable: true, needsReason },
      {
        _id: "a2",
        name: "Jo Reyes",
        from: 0,
        movable: true,
        needsReason: joNeedsReason,
      },
    ].filter((row) => onIt.includes(row._id)),
    pastCrew: [],
    contactHistory: [],
    packingSlips: [],
  };
  const nothing = () => {};
  const BACK = {
    label: "All jobs",
    to: { name: "jobs" },
    onOpen: () => {},
  } as const;
  return (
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
}
const takeOff = () => screen.getByRole("button", { name: "Take off Eli Park" });

test("someone clocked in to the job comes off only with a reason", async () => {
  render(jobPage(true));
  const user = userEvent.setup();
  await user.click(takeOff());
  expect(
    screen.getByRole("heading", { name: "Take Eli Park off this job?" }),
  ).toHaveFocus();
  // It is kept on the timesheet.
  expect(
    screen.getByText(/their timesheet. Write it as if the worker will read it/),
  ).toBeInTheDocument();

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
  expect(screen.getByText("Eli Park is off this job.")).toBeInTheDocument();
});

test("taking off someone who is not clocked in says so and keeps the focus on the crew", async () => {
  render(jobPage(false));
  await userEvent.click(takeOff());
  expect(h.sent).toEqual([{ token: "t", assignmentId: "a1" }]);
  expect(await screen.findByText("Eli Park is off this job.")).toHaveRole(
    "status",
  );
  expect(screen.getByRole("heading", { name: "Crew" })).toHaveFocus();
});

test("if someone else takes them off while the form is open, it closes and says so", async () => {
  const { rerender } = render(jobPage(true));
  const user = userEvent.setup();
  await user.click(takeOff());
  await user.type(screen.getByLabelText(/^Reason/), "Needed");
  rerender(jobPage(true, ["a2"]));
  expect(screen.queryByRole("heading", { name: /^Take Eli/ })).toBeNull();
  expect(screen.getByText("Eli Park is off this job.")).toHaveRole("status");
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

test("Cancel asks before a typed reason is lost", async () => {
  render(
    <>
      {jobPage(true)}
      <Questions />
    </>,
  );
  const user = userEvent.setup();
  await user.click(takeOff());
  await user.type(screen.getByLabelText(/^Reason/), "Needed");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(screen.getByLabelText(/^Reason/)).toHaveValue("Needed");
});

test("starting on someone else asks before a typed reason is lost", async () => {
  render(
    <>
      {jobPage(true)}
      <Questions />
    </>,
  );
  const user = userEvent.setup();
  await user.click(takeOff());
  await user.type(screen.getByLabelText(/^Reason/), "Needed");
  await user.click(screen.getByRole("button", { name: "Take off Jo Reyes" }));
  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(screen.getByLabelText(/^Reason/)).toHaveValue("Needed");
});

test("taking off someone else at once keeps the form and the typed reason", async () => {
  render(jobPage(true, undefined, false));
  const user = userEvent.setup();
  await user.click(takeOff());
  await user.type(screen.getByLabelText(/^Reason/), "Needed");
  await user.click(screen.getByRole("button", { name: "Take off Jo Reyes" }));
  expect(await screen.findByText("Jo Reyes is off this job.")).toHaveRole(
    "status",
  );
  expect(screen.getByLabelText(/^Reason/)).toHaveValue("Needed");
});

test("one take off at a time, and a failure after Cancel still shows", async () => {
  let fail = () => {};
  h.answer = () =>
    new Promise((_, reject) => {
      fail = () => reject(new Error("offline"));
    });
  render(jobPage(true, undefined, false));
  const user = userEvent.setup();
  await user.click(takeOff());
  await user.type(screen.getByLabelText(/^Reason/), "Needed");
  await user.click(screen.getByRole("button", { name: "Take off job" }));
  const other = screen.getByRole("button", { name: "Take off Jo Reyes" });
  await user.click(other);
  expect(
    screen.getByText("Still taking Eli Park off. Try again in a moment."),
  ).toBeVisible();
  expect(h.sent).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Cancel" }));

  fail();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Eli Park was not taken off",
  );
  expect(h.sent).toHaveLength(1);
});

test("a save that ends while someone types in another form leaves the focus there", async () => {
  let saved = () => {};
  h.answer = () =>
    new Promise((resolve) => {
      saved = resolve;
    });
  render(
    <>
      {jobPage(false)}
      <form>
        <input aria-label="Elsewhere" />
      </form>
    </>,
  );
  const user = userEvent.setup();
  await user.click(takeOff());
  const elsewhere = screen.getByLabelText("Elsewhere");
  await user.click(elsewhere);
  saved();
  await screen.findByText("Eli Park is off this job.");
  expect(elsewhere).toHaveFocus();
});

test("a take off that fails keeps the focus on its button to try again", async () => {
  let fail = () => {};
  h.answer = () =>
    new Promise((_, reject) => {
      fail = () => reject(new Error("offline"));
    });
  render(jobPage(false));
  await userEvent.click(takeOff());
  // A browser takes the focus off a button that is disabled.
  expect(takeOff()).toBeEnabled();
  expect(takeOff()).toHaveAttribute("aria-busy", "true");
  await userEvent.click(takeOff());
  expect(h.sent).toHaveLength(1);

  fail();
  expect(await screen.findByText(/was not taken off/)).toBeInTheDocument();
  expect(takeOff()).toHaveFocus();
});

/** Any other form on the job page, with something typed in it. */
function OtherForm() {
  const { markEdited } = useUnsavedChanges();
  return (
    <button type="button" onClick={markEdited}>
      Edit something else
    </button>
  );
}

test("edits in another form do not make switching ask", async () => {
  render(
    <>
      <OtherForm />
      {jobPage(true)}
      <Questions />
    </>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Edit something else" }));
  await user.click(takeOff());
  await user.click(screen.getByRole("button", { name: "Take off Jo Reyes" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(
    screen.getByRole("heading", { name: "Take Jo Reyes off this job?" }),
  ).toHaveFocus();
});

test("if they clock out while the form is open, it stops asking for a reason", async () => {
  const { rerender } = render(jobPage(true));
  const user = userEvent.setup();
  await user.click(takeOff());
  await user.click(screen.getByLabelText(/^Reason/));
  rerender(jobPage(false));
  expect(screen.getByText(/no longer clocked in/)).toHaveRole("status");
  // The box they were typing in is gone, so the focus is not lost with it.
  expect(screen.getByRole("heading", { name: /^Take Eli/ })).toHaveFocus();
  expect(screen.queryByLabelText(/^Reason/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Take off job" }));
  expect(h.sent).toMatchObject([{ assignmentId: "a1" }]);
});

test("Cancel waits for a take off that is being saved", async () => {
  let saved = () => {};
  h.answer = () =>
    new Promise((resolve) => {
      saved = resolve;
    });
  render(jobPage(true));
  const user = userEvent.setup();
  await user.click(takeOff());
  await user.type(screen.getByLabelText(/^Reason/), "Needed");
  await user.click(screen.getByRole("button", { name: "Take off job" }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByLabelText(/^Reason/)).toHaveValue("Needed");
  saved();
  expect(await screen.findByText("Eli Park is off this job.")).toBeVisible();
});

test("a reason typed for a job somebody else archives waits out of sight", async () => {
  const { rerender } = render(jobPage(true));
  const user = userEvent.setup();
  await user.click(takeOff());
  await user.type(screen.getByLabelText(/^Reason/), "Needed");
  const page = jobPage(true);
  const { job } = h.page as { job: object };
  h.page = { ...h.page, job: { ...job, archivedAt: 1 } };
  rerender(page);
  expect(screen.getByLabelText(/^Reason/)).not.toBeVisible();
  rerender(jobPage(true));
  expect(screen.getByLabelText(/^Reason/)).toBeVisible();
  expect(screen.getByLabelText(/^Reason/)).toHaveValue("Needed");
});

test("an archived job does not say it was never quoted, billed or shipped", () => {
  const page = jobPage(true);
  const { job } = h.page as { job: object };
  const none = { quotes: [], proposals: [], invoices: [], packingSlips: [] };
  h.page = { ...h.page, ...none };
  const { rerender } = render(page);
  expect(screen.getAllByText(/^No.* on this job yet$/)).toHaveLength(4);
  const archived = jobPage(true);
  h.page = { ...h.page, ...none, job: { ...job, archivedAt: 1 } };
  rerender(archived);
  expect(screen.queryByText(/^No.* on this job yet$/)).toBeNull();
});
