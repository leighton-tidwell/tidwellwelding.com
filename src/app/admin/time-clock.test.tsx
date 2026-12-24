import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { type ComponentProps, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Questions } from "./ask";
import type { Me } from "./people";
import TimeScreen from "./time-clock";
import { hasUnsaved, leaveSafely } from "./unsaved-changes";

/** The screen, with its open week and person kept the way the console does. */
function TimeClock({ token, me }: { token: string; me: Me }) {
  type Props = ComponentProps<typeof TimeScreen>;
  const [shown, setShown] = useState<Pick<Props, "openId" | "week">>({});
  return (
    <TimeScreen
      token={token}
      me={me}
      {...shown}
      onOpen={({ id, week }) =>
        leaveSafely(() => setShown({ openId: id, week }))
      }
      onGone={() => setShown(({ week }) => ({ week }))}
    />
  );
}

// Mon 14 Dec 2026, 00:00 CST: the week on screen.
const WEEK = Date.parse("2026-12-14T06:00:00Z");
const HOUR = 3_600_000;

/** What the server answers, and what it was asked to change. */
const server = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  calls: [] as { name: string; args: Record<string, unknown> }[],
  failure: null as Error | null,
  /** What an answer waits for. */
  hold: undefined as Promise<void> | undefined,
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">, args: unknown) =>
    args === "skip" ? undefined : server.queries[getFunctionName(fn)],
  useMutation:
    (fn: FunctionReference<"mutation">) =>
    async (args: Record<string, unknown>) => {
      await server.hold;
      if (server.failure) throw server.failure;
      server.calls.push({ name: getFunctionName(fn), args });
      return null;
    },
}));

const HR = {
  id: "hr",
  permissions: ["time.read.all", "time.edit.all"],
} as unknown as Me;

const worked = {
  _id: "worked",
  shiftId: "shift",
  kind: "shop",
  startedAt: WEEK + 7 * HOUR,
  endedAt: WEEK + 11.5 * HOUR,
};

function week(overrides: Record<string, unknown> = {}) {
  return {
    shifts: [],
    entries: [worked],
    edits: [],
    approvalHistory: [],
    totals: { workedMinutes: 270, breakMinutes: 0, overtimeMinutes: 0 },
    approval: null,
    ...overrides,
  };
}

async function openEli(me = HR) {
  const user = userEvent.setup();
  render(
    <>
      <TimeClock token="t" me={me} />
      <Questions />
    </>,
  );
  await user.click(screen.getByRole("button", { name: /Eli Park/ }));
  return user;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(WEEK + 5 * 24 * HOUR);
  server.calls = [];
  server.failure = null;
  server.queries = {
    "timeClock:team": [
      {
        userId: "eli",
        name: "Eli Park",
        now: "out",
        longOpenShift: false,
        approval: null,
        days: [270, 0, 0, 0, 0, 0, 0],
        totals: { workedMinutes: 270, breakMinutes: 0, overtimeMinutes: 0 },
      },
    ],
    "timeClock:week": week(),
    "timeClock:jobsOf": [],
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("correcting someone's time", () => {
  test("Edit names its entry, opens at the form's heading, and Cancel goes back to it", async () => {
    const user = await openEli();
    const edit = screen.getByRole("button", {
      name: /^Edit Shop time, Mon, Dec 14, 7:00\sAM/,
    });
    await user.click(edit);
    expect(
      screen.getByRole("heading", { name: /^Fix this time/ }),
    ).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByRole("button", { name: /^Edit Shop time/ }),
    ).toHaveFocus();
  });

  test("time on a job since archived keeps that job in its form", async () => {
    const job = {
      _id: "j1",
      number: "TSWS-J-1",
      title: "Gate",
      archived: true,
    };
    server.queries["timeClock:week"] = week({
      entries: [{ ...worked, kind: "job", job }],
    });
    const user = await openEli();
    expect(screen.getByText("Gate (archived job)")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /^Edit TSWS-J-1/ }));
    expect(screen.getByRole("option", { name: /Gate/ })).toHaveValue("j1");
  });

  test("Cancel asks before it throws away what was typed", async () => {
    const user = await openEli();
    await user.click(screen.getByRole("button", { name: /^Edit Shop time/ }));
    const reason = screen.getByLabelText(/^Reason/);
    await user.type(reason, "Left early");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(reason).toHaveValue("Left early");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(
      screen.getByRole("button", { name: "Leave without saving" }),
    );
    expect(reason).not.toBeInTheDocument();
  });

  test("leaving asks about a typed reason to reopen, until the week is reopened", async () => {
    server.queries["timeClock:week"] = week({
      approval: { status: "approved" },
    });
    const user = await openEli();
    await user.type(
      screen.getByLabelText(/^Reason to reopen/),
      "Friday's hours were missing",
    );
    expect(hasUnsaved()).toBe(true);
    await user.click(screen.getByRole("button", { name: "Reopen week" }));
    expect(server.calls).toMatchObject([{ name: "timeClock:reopenWeek" }]);
    expect(hasUnsaved()).toBe(false);
  });

  test("the approval history says who reopened the week, when and why", async () => {
    server.queries["timeClock:week"] = week({
      approvalHistory: [
        {
          status: "reopened",
          at: WEEK + 4 * 24 * HOUR,
          reason: "Friday was missing",
          by: "Riley Nash",
        },
      ],
    });
    await openEli();
    const row = screen.getByText("Reopened").closest("li");
    expect(row).toHaveTextContent("Reason: Friday was missing");
    expect(row).toHaveTextContent(/Riley Nash, .*Dec 18/);
  });

  test("saving without a reason says so and sends nothing", async () => {
    const user = await openEli();
    await user.click(screen.getByRole("button", { name: /^Edit Shop time/ }));
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a reason.");
    expect(screen.getByLabelText(/Reason for the change/)).toHaveFocus();
    expect(server.calls).toEqual([]);
  });

  test("removing asks first, names the person and the time, and says when it is done", async () => {
    const user = await openEli();
    await user.click(screen.getByRole("button", { name: /^Edit Shop time/ }));
    await user.type(
      screen.getByLabelText(/Reason for the change/),
      "Wrong person",
    );
    await user.click(
      screen.getByRole("button", { name: "Remove these hours" }),
    );
    expect(server.calls).toEqual([]);
    expect(
      screen.getByRole("heading", {
        name: /Remove Shop time, Mon, Dec 14, 7:00\sAM – 11:30\sAM, from Eli Park’s timesheet/,
      }),
    ).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Keep it" }));
    expect(
      screen.getByRole("button", { name: "Remove these hours" }),
    ).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: "Yes, remove" }));
    expect(server.calls).toEqual([
      {
        name: "timeClock:removeEntry",
        args: {
          token: "t",
          entryId: "worked",
          seen: { startedAt: worked.startedAt, endedAt: worked.endedAt },
          reason: "Wrong person",
        },
      },
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Entry removed.");
    expect(screen.getByRole("button", { name: "Add hours" })).toHaveFocus();
  });

  test("a save that fails keeps what was typed and says nothing changed", async () => {
    const user = await openEli();
    await user.click(screen.getByRole("button", { name: /^Edit Shop time/ }));
    const reason = screen.getByLabelText(/Reason for the change/);
    await user.type(reason, "Left early");
    server.failure = new Error("offline");
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Nothing was changed. Try again.",
      ),
    );
    expect(reason).toHaveValue("Left early");
  });

  test("a form left open sends the time as it was when it opened", async () => {
    const onJob = {
      ...worked,
      kind: "job",
      jobId: "job",
      job: { _id: "job", number: "J-0001", title: "Stairs" },
    };
    server.queries["timeClock:week"] = week({ entries: [onJob] });
    const user = userEvent.setup();
    const { rerender } = render(<TimeClock token="t" me={HR} />);
    await user.click(screen.getByRole("button", { name: /Eli Park/ }));
    await user.click(screen.getByRole("button", { name: /^Edit J-0001/ }));
    // Someone else moves it to shop time, earlier, while the form is open.
    server.queries["timeClock:week"] = week({
      entries: [
        {
          ...worked,
          startedAt: WEEK + 6.5 * HOUR,
          endedAt: WEEK + 11 * HOUR,
        },
      ],
    });
    rerender(<TimeClock token="t" me={{ ...HR }} />);
    await user.type(
      screen.getByLabelText(/Reason for the change/),
      "Left early",
    );
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(server.calls).toMatchObject([
      {
        name: "timeClock:editEntry",
        args: {
          seen: {
            startedAt: worked.startedAt,
            endedAt: worked.endedAt,
            jobId: "job",
          },
        },
      },
    ]);
  });

  test("a stretch across the hour that repeats in fall can be saved, to the second", async () => {
    // Sun 1 Nov 2026: 1:45 AM the first time to 1:15 AM the second time.
    const startedAt = Date.parse("2026-11-01T06:45:20Z");
    const endedAt = Date.parse("2026-11-01T07:15:40Z");
    vi.setSystemTime(Date.parse("2026-11-01T20:00:00Z"));
    server.queries["timeClock:week"] = week({
      entries: [{ ...worked, startedAt, endedAt }],
    });
    const user = await openEli();
    await user.click(screen.getByRole("button", { name: /^Edit Shop time/ }));
    await user.type(
      screen.getByLabelText(/Reason for the change/),
      "Checked with Eli",
    );
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(server.calls).toMatchObject([
      { name: "timeClock:editEntry", args: { startedAt, endedAt } },
    ]);
  });
});

describe("a time that comes twice, the night the clocks go back", () => {
  // Sun 1 Nov 2026, 1:30 AM: before the clocks went back, and after.
  const FIRST = Date.parse("2026-11-01T06:30:00Z");
  const SECOND = Date.parse("2026-11-01T07:30:00Z");
  const midnight = Date.parse("2026-11-01T05:00:00Z");

  async function editTo(value: string) {
    vi.setSystemTime(Date.parse("2026-11-01T20:00:00Z"));
    server.queries["timeClock:week"] = week({
      entries: [
        { ...worked, startedAt: midnight, endedAt: midnight + HOUR / 2 },
      ],
    });
    const user = await openEli();
    await user.click(screen.getByRole("button", { name: /^Edit Shop time/ }));
    fireEvent.change(screen.getByLabelText(/^End/), { target: { value } });
    await user.type(
      screen.getByLabelText(/Reason for the change/),
      "Checked with Eli",
    );
    const save = () =>
      user.click(screen.getByRole("button", { name: "Save correction" }));
    return { user, save };
  }

  test("it is not saved until someone says which one, then saves that one", async () => {
    const { user, save } = await editTo("2026-11-01T01:30");
    await save();
    const which = screen.getByLabelText(/^Which 1:.. AM was the end/);
    expect(which).toHaveFocus();
    expect(which).toHaveAccessibleDescription(/Pick which one/);
    expect(server.calls).toEqual([]);

    await user.selectOptions(which, "Before change");
    await user.selectOptions(which, "After change");
    await save();
    expect(server.calls).toMatchObject([
      { args: { startedAt: midnight, endedAt: SECOND } },
    ]);
    expect(SECOND - FIRST).toBe(HOUR);
  });

  test("a pick is for one time only: another time asks again", async () => {
    const { user, save } = await editTo("2026-11-01T01:30");
    const which = () => screen.getByLabelText(/^Which 1:.. AM was the end/);
    await user.selectOptions(which(), "Before change");
    fireEvent.change(screen.getByLabelText(/^End/), {
      target: { value: "2026-11-01T01:40" },
    });
    await save();
    expect(which()).toHaveAccessibleDescription(/Pick which one/);
    expect(server.calls).toEqual([]);
    // A time that comes once has nothing to pick.
    fireEvent.change(screen.getByLabelText(/^End/), {
      target: { value: "2026-11-01T02:30" },
    });
    expect(screen.queryByLabelText(/^Which 1:/)).toBeNull();
  });

  test("an end before the start only because of the pick says to change the pick", async () => {
    const { user, save } = await editTo("2026-11-01T01:45");
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: "2026-11-01T01:30" },
    });
    await user.selectOptions(
      screen.getByLabelText(/^Which 1:.. AM was the start/),
      "After change",
    );
    const which = screen.getByLabelText(/^Which 1:.. AM was the end/);
    await user.selectOptions(which, "Before change");
    await save();
    expect(which).toHaveFocus();
    expect(which).toHaveAccessibleDescription(/Pick “After change”/);
    expect(server.calls).toEqual([]);
  });

  test("the timesheet says which of the two a time was", async () => {
    vi.setSystemTime(Date.parse("2026-11-01T20:00:00Z"));
    server.queries["timeClock:week"] = week({
      entries: [{ ...worked, startedAt: FIRST, endedAt: SECOND }],
    });
    await openEli();
    expect(
      screen.getByRole("button", {
        name: /1:30\sAM \(before clock change\) – 1:30\sAM \(after clock change\)/,
      }),
    ).toBeInTheDocument();
  });
});

test("time moved off a job by coming off its crew reads as a move, not a closed shift", async () => {
  server.queries["timeClock:week"] = week({
    edits: [
      {
        entryId: "e",
        reason: "Needed at the shop",
        before: { startedAt: WEEK + 10 * HOUR, kind: "job", jobId: "job" },
        after: { startedAt: WEEK + 10 * HOUR, kind: "shop" },
        workBefore: "TSWS-J-122126",
        workAfter: "Shop time",
        at: WEEK + 10 * HOUR,
        by: "Owner",
      },
    ],
  });
  await openEli();
  expect(
    screen.getByText(
      /^Moved from TSWS-J-122126 to Shop time, starting Mon, Dec 14, 10:00\sAM$/,
    ),
  ).toBeInTheDocument();
});

const HR_APPROVES = {
  ...HR,
  permissions: [...HR.permissions, "time.approve.team"],
} as Me;

describe("the reason for a change to hours says to write it for the worker", () => {
  const readers = /Write it as if the worker will read it/;
  test("closing a shift", async () => {
    server.queries["timeClock:week"] = week({
      shifts: [
        { _id: "shift", startedAt: worked.startedAt, clockInLocation: null },
      ],
      entries: [{ ...worked, endedAt: undefined }],
    });
    const user = await openEli();
    await user.click(screen.getByRole("button", { name: "Close shift" }));
    expect(screen.getByText(readers)).toBeInTheDocument();
  });
  test("adding hours", async () => {
    const user = await openEli();
    await user.click(screen.getByRole("button", { name: "Add hours" }));
    expect(screen.getByText(readers)).toBeInTheDocument();
  });
  test("reopening a week", async () => {
    server.queries["timeClock:week"] = week({
      approval: { status: "approved" },
    });
    await openEli();
    expect(screen.getByText(readers)).toBeInTheDocument();
  });
});

describe("closing a forgotten shift", () => {
  const open = { ...worked, endedAt: undefined };
  test("the end starts blank, so a guess can't be saved by mistake", async () => {
    server.queries["timeClock:week"] = week({
      shifts: [
        { _id: "shift", startedAt: open.startedAt, clockInLocation: null },
      ],
      entries: [open],
    });
    const user = await openEli();
    await user.click(screen.getByRole("button", { name: "Close shift" }));
    const end = screen.getByLabelText(/^Shift ended/);
    expect(end).toHaveValue("");
    await user.type(screen.getByLabelText(/^Reason/), "Forgot to clock out");
    await user.click(screen.getByRole("button", { name: "Close shift" }));
    expect(end).toHaveFocus();
    expect(server.calls).toEqual([]);
  });

  test("approving asks before it throws away a half-typed correction", async () => {
    vi.setSystemTime(WEEK + 8 * 24 * HOUR);
    const user = await openEli(HR_APPROVES);
    await user.click(screen.getByRole("button", { name: "Previous week" }));
    await user.click(screen.getByRole("button", { name: /Eli Park/ }));
    await user.click(screen.getByRole("button", { name: /^Edit Shop time/ }));
    const reason = screen.getByLabelText(/Reason for the change/);
    await user.type(reason, "Left early");
    await user.click(screen.getByRole("button", { name: "Approve week" }));
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(reason).toHaveValue("Left early");
    expect(server.calls).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Approve week" }));
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      "Your correction is not saved. Approve the week without it?",
    );
    const anyway = () =>
      user.click(screen.getByRole("button", { name: "Approve without it" }));
    server.failure = new Error("offline");
    await anyway();
    expect(screen.getByText(/^The week was not approved/)).toBeVisible();
    expect(reason).toHaveValue("Left early");

    server.failure = null;
    await user.click(screen.getByRole("button", { name: "Approve week" }));
    await anyway();
    expect(server.calls).toMatchObject([{ name: "timeClock:approveWeek" }]);
    expect(reason).not.toBeInTheDocument();
  });

  test.each([
    ["Edit", /^Edit Shop time/],
    ["Add hours", /Add hours/],
  ])(
    "%s takes no typing while the week is being approved, and does again if that fails",
    async (_, open) => {
      vi.setSystemTime(WEEK + 8 * 24 * HOUR);
      const user = await openEli(HR_APPROVES);
      await user.click(screen.getByRole("button", { name: "Previous week" }));
      await user.click(screen.getByRole("button", { name: /Eli Park/ }));
      await user.click(screen.getByRole("button", { name: open }));
      const form = screen.getByLabelText(/^Reason/).closest("form");
      expect(form).not.toHaveAttribute("inert");
      let answer = () => {};
      server.hold = new Promise((resolve) => {
        answer = resolve;
      });
      server.failure = new Error("offline");
      await user.click(screen.getByRole("button", { name: "Approve week" }));
      expect(form).toHaveAttribute("inert");
      answer();
      await waitFor(() => expect(form).not.toHaveAttribute("inert"));
      server.hold = undefined;
    },
  );
});

test("no form opens while the week is being approved, and the page says why", async () => {
  vi.setSystemTime(WEEK + 8 * 24 * HOUR);
  const user = await openEli(HR_APPROVES);
  await user.click(screen.getByRole("button", { name: "Previous week" }));
  await user.click(screen.getByRole("button", { name: /Eli Park/ }));
  let answer = () => {};
  server.hold = new Promise((resolve) => {
    answer = resolve;
  });
  await user.click(screen.getByRole("button", { name: "Approve week" }));
  expect(screen.getByText("Approving the week…")).toHaveRole("status");
  await user.click(screen.getByRole("button", { name: /Add hours/ }));
  expect(screen.queryByLabelText(/^Reason/)).toBeNull();
  answer();
  expect(await screen.findByText("Week approved.")).toHaveRole("status");
  server.hold = undefined;
});

test("a correction still open when somebody else approves the week is said to be lost", async () => {
  const page = () => (
    <>
      <TimeClock token="t" me={HR} />
      <Questions />
    </>
  );
  const user = userEvent.setup();
  const { rerender } = render(page());
  await user.click(screen.getByRole("button", { name: /Eli Park/ }));
  await user.click(screen.getByRole("button", { name: /^Edit Shop time/ }));
  await user.type(screen.getByLabelText(/^Reason for/), "Left early");
  server.queries["timeClock:week"] = week({ approval: { status: "approved" } });
  rerender(page());
  expect(
    screen.getByText(/^Someone else approved this week/).closest("[role]"),
  ).toHaveRole("status");
  expect(screen.getByText(/What you typed was not saved/)).toHaveClass(
    "admin-clash",
  );
  expect(screen.queryByLabelText(/^Reason for/)).toBeNull();
  expect(screen.getByText("Approved and locked").parentElement).toHaveFocus();
  expect(hasUnsaved()).toBe(false);
});

test("Next week stays in reach of the keyboard on this week, and does nothing", async () => {
  const user = userEvent.setup();
  render(<TimeClock token="t" me={HR} />);
  const next = screen.getByRole("button", { name: "Next week" });
  const here = screen.getByText(
    /^Week of [A-Z][a-z]{2} \d{1,2}, \d{4}$/,
  ).textContent;
  await user.click(screen.getByRole("button", { name: "Previous week" }));
  expect(next).not.toHaveAttribute("aria-disabled", "true");
  await user.click(next);
  expect(next).toHaveFocus();
  expect(next).toHaveAttribute("aria-disabled", "true");
  await user.click(next);
  expect(screen.getByText(/^Week of/).textContent).toBe(here);
});

describe("adding hours nobody punched", () => {
  test("a day outside the week on screen is refused", async () => {
    const user = await openEli();
    await user.click(screen.getByRole("button", { name: "Add hours" }));
    expect(
      screen.getByRole("heading", { name: "Add hours for Eli Park" }),
    ).toHaveFocus();
    await user.type(screen.getByLabelText(/^Start/), "2026-12-08T07:00");
    await user.type(screen.getByLabelText(/^End/), "2026-12-08T09:00");
    await user.type(screen.getByLabelText(/Reason for adding/), "Phone died");
    await user.click(screen.getByRole("button", { name: "Add hours" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "That day is not in the week you have open. Go to that week first.",
    );
    expect(server.calls).toEqual([]);
  });
});

test("the corrections list says the times once when only the job changed, and where a removed punch was made", async () => {
  const times = { startedAt: worked.startedAt, endedAt: worked.endedAt };
  const edit = { by: "Dana HR", at: WEEK + 20 * HOUR };
  server.queries["timeClock:week"] = week({
    edits: [
      {
        ...edit,
        _id: "1",
        entryId: "a",
        reason: "Wrong job",
        before: times,
        after: times,
        workBefore: "Shop time",
        workAfter: "TSWS-J-121426",
      },
      {
        ...edit,
        _id: "2",
        entryId: "b",
        reason: "Not worked",
        before: {
          ...times,
          clockInLocation: { ok: true, lat: 32.4, lng: -97.7, accuracyM: 9 },
        },
        workBefore: "Shop time",
      },
    ],
  });
  await openEli();
  expect(
    screen.getByText(
      /^Moved Mon, Dec 14, 7:00\sAM – 11:30\sAM from Shop time to TSWS-J-121426$/,
    ),
  ).toBeInTheDocument();
  expect(screen.getByText(/Clocked in:/)).toBeInTheDocument();
});

test("a location that came well after its punch says how much later", async () => {
  const place = { ok: true, lat: 32.4, lng: -97.7, accuracyM: 9 };
  server.queries["timeClock:week"] = week({
    shifts: [
      {
        _id: "shift",
        startedAt: worked.startedAt,
        endedAt: worked.startedAt + 1,
        clockInLocation: { ...place, addedAfterMs: 250_000 },
        clockOutLocation: { ...place, addedAfterMs: 8_000 },
      },
    ],
  });
  await openEli();
  // Read out of its row, a map link still says whose time it belongs to.
  expect(
    screen.getByRole("link", { name: /^Map .* clock in Mon, Dec 14, 7:00/ }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: /^Map .* clock out Mon, Dec 14/ }),
  ).toBeInTheDocument();
  // Both punches share one line of text, so what follows each is checked.
  const line = screen.getByText(/added 4 min after the punch/).textContent;
  expect(line?.match(/added \d+ min/g)).toEqual(["added 4 min"]);
});

test("closing a shift with an end before its start points at the end and sends nothing", async () => {
  server.queries["timeClock:week"] = week({
    shifts: [
      { _id: "shift", startedAt: worked.startedAt, clockInLocation: null },
    ],
    entries: [{ ...worked, endedAt: undefined }],
  });
  const user = await openEli();
  await user.click(screen.getByRole("button", { name: /^Close shift/ }));
  const end = screen.getByLabelText(/ended/i);
  fireEvent.change(end, { target: { value: "2026-12-14T06:00" } });
  await user.type(screen.getByLabelText(/^Reason/), "Left early");
  await user.click(screen.getByRole("button", { name: "Close shift" }));
  expect(end).toHaveFocus();
  expect(end).toHaveAccessibleDescription(/has to be after the start/);
  expect(server.calls).toEqual([]);
});

test("a correction saved before the jobs have loaded sends nothing", async () => {
  server.queries["timeClock:jobsOf"] = undefined;
  const user = await openEli();
  await user.click(screen.getByRole("button", { name: /^Edit/ }));
  await user.type(screen.getByLabelText(/^Reason/), "Forgot to switch");
  await user.click(screen.getByRole("button", { name: "Save correction" }));
  expect(server.calls).toEqual([]);
});

describe("setting a pay rate", () => {
  const PAYROLL = {
    id: "hr",
    permissions: ["time.read.all", "wages.read", "wages.write"],
  } as unknown as Me;
  beforeEach(() => {
    server.queries["timeClock:payRates"] = [];
  });

  test.each(["", "abc", "0.009", "28.505", "-5", "1000.01"])(
    "%j is refused, on the box",
    async (typed) => {
      const user = await openEli(PAYROLL);
      const rate = screen.getByLabelText(/^New hourly rate/);
      if (typed) await user.type(rate, typed);
      await user.click(screen.getByRole("button", { name: "Set rate" }));
      expect(rate).toHaveFocus();
      expect(rate).toHaveAccessibleDescription(
        "Enter dollars and cents per hour, like 28.50. The most is 1,000.",
      );
      expect(server.calls).toEqual([]);
    },
  );

  test("Enter in the box saves it in cents, and says so", async () => {
    const user = await openEli(PAYROLL);
    const rate = screen.getByLabelText(/^New hourly rate/);
    await user.type(rate, "28.50");
    expect(hasUnsaved()).toBe(true);
    await user.type(rate, "{Enter}");
    expect(await screen.findByText("Rate saved.")).toHaveRole("status");
    expect(server.calls).toMatchObject([
      { name: "timeClock:setPayRate", args: { centsPerHour: 2850 } },
    ]);
    expect(rate).toHaveValue("");
    expect(hasUnsaved()).toBe(false);
  });
});

test("the week's hours by day add up everyone on the page, and days to come are not zeros", () => {
  const [eli] = server.queries["timeClock:team"] as Record<string, unknown>[];
  server.queries["timeClock:team"] = [
    { ...eli, days: [270, 0, 0, 0, 0, 0, 0] },
    {
      ...eli,
      userId: "ana",
      name: "Ana Ruiz",
      totals: { workedMinutes: 90, breakMinutes: 0, overtimeMinutes: 0 },
      days: [30, 60, 0, 0, 0, 0, 0],
    },
  ];
  render(<TimeClock token="t" me={HR} />);
  const chart = screen.getByRole("region", { name: "Hours by day" });
  expect(chart).toHaveTextContent("6h 00m");
  expect(
    within(chart)
      .getAllByRole("listitem")
      .map((day) => day.textContent),
  ).toEqual([
    "Mon 5h 00m",
    "Tue 1h 00m",
    "Wed 0m",
    "Thu 0m",
    "Fri 0m",
    "Sat (today) 0m",
    "Sun Not yet",
  ]);
});
