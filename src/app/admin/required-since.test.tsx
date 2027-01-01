import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../../../convex/_generated/api";
import { giveTask, readyVideo } from "../../../convex/lock.setup";
import { person, setup } from "../../../convex/testing.setup";
import { RequiredTasks } from "./required-tasks";

/** Your required tasks with the real answer of the server. */

const h = vi.hoisted(() => ({ mine: undefined as unknown }));
vi.mock("convex/react", () => ({ useQuery: () => h.mine }));
// Without this no video can be given yet.
vi.mock("../../../convex/lib/videosCanBeGiven", () => ({
  requireVideosCanBeGiven: () => undefined,
}));

const MINUTE = 60_000;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("a video made required leaves out what was finished while it was optional", async () => {
  const t = setup();
  const hr = await person(t, "hr");
  const { id: userId, token } = await person(t, "employee");
  const start = Date.now();
  const give = (order: number, fields: Parameters<typeof giveTask>[3]) =>
    giveTask(t, { userId, by: hr.id }, "video", {
      order,
      assignedAt: start + order * MINUTE,
      ...fields,
    });
  const resourceId = await readyVideo(t, await give(1, { required: false }));
  for (const order of [2, 3]) {
    await give(order, { state: "done", finishedAt: start + 4 * MINUTE });
  }

  const showAt = async (minute: number) => {
    cleanup();
    vi.setSystemTime(start + minute * MINUTE);
    h.mine = await t.query(api.onboarding.mine, { token });
    render(
      <RequiredTasks token={token} closesTasks={false} onOpen={vi.fn()} />,
    );
  };
  const rows = () =>
    within(screen.getByRole("list", { name: "Required tasks" })).getAllByRole(
      "listitem",
    );
  await showAt(5);
  expect(
    screen.getByText("You have no required tasks right now."),
  ).toBeVisible();

  const ask = { userId, taskIds: [], resources: [{ resourceId }] };
  const answer = await t.mutation(api.onboarding.assign, {
    token: hr.token,
    ...ask,
  });
  expect(answer).toEqual({ given: 0, madeRequired: 1 });
  await showAt(6);
  expect(screen.getByText("0 of 1 done")).toBeVisible();
  expect(rows()).toHaveLength(1);

  await give(7, {});
  await showAt(8);
  expect(screen.getByText("0 of 2 done")).toBeVisible();
  expect(rows()).toHaveLength(2);
});
