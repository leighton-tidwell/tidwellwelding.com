import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { FunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../../../convex/_generated/api";
import schema from "../../../convex/schema";
import { Questions } from "./ask";
import Profile from "./profile";
import { hasUnsaved, signOutSafely, startSession } from "./unsaved-changes";

const modules = import.meta.glob([
  "../../../convex/**/*.ts",
  "../../../convex/**/*.js",
  "!../../../convex/**/*.test.ts",
  "!../../../convex/**/*.d.ts",
]);

const h = vi.hoisted(() => ({
  details: undefined as unknown,
  /** Sends a save to the real function. */
  send: (_fn: unknown, _args: unknown): Promise<unknown> => Promise.resolve(),
  /** Holds a save back until it settles. */
  wait: null as Promise<void> | null,
}));

vi.mock("convex/react", () => ({
  useQuery: () => h.details,
  useMutation: (fn: unknown) => async (args: unknown) => {
    await h.wait;
    return h.send(fn, args);
  },
}));

const LIMIT = "You've changed your profile many times. Try again in an hour.";
const NAME = "Eli J. Park";
const PHONE = "316-555-0199";

const box = (name: RegExp) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });

/** The page of someone who has made all 20 changes of this hour, with one more
 * typed in both boxes. */
async function atTheLimit() {
  const t = convexTest(schema, modules);
  rateLimiterComponent.register(t);
  h.send = (fn, args) =>
    t.mutation(fn as FunctionReference<"mutation">, args as object);

  const email = "eli@example.test";
  const password = "correct horse battery staple";
  const userId = await t.mutation(internal.auth.createAdminUser, {
    email,
    role: "employee",
  });
  const link = await t.mutation(internal.auth.issueSetupToken, { userId });
  await t.mutation(api.auth.setPassword, { token: link, password });
  const { token } = await t.mutation(api.auth.login, { email, password });
  if (!token) throw new Error("not signed in");
  for (let i = 10; i < 30; i++) {
    const phone = `316-555-01${i}`;
    await t.mutation(api.people.updateMyProfile, { token, phone });
  }

  h.details = await t.query(api.people.myProfile, { token });
  render(
    <>
      <Profile token={token} onOpen={() => {}} />
      <Questions />
    </>,
  );
  fireEvent.change(box(/Full name/), { target: { value: NAME } });
  fireEvent.change(box(/Phone/), { target: { value: PHONE } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
}

/** Said in full above the button and not at a box, with all still typed. */
function saysTheLimit() {
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent(LIMIT);
  expect(screen.getAllByText(LIMIT)).toEqual([alert]);
  const news = screen.getByRole("group", { name: "About this save" });
  expect(within(news).getByRole("alert")).toBe(alert);
  for (const [name, value] of [
    [/Full name/, NAME],
    [/Phone/, PHONE],
  ] as const) {
    expect(box(name)).toHaveValue(value);
    expect(box(name)).not.toBeInvalid();
    expect(box(name)).not.toHaveAccessibleDescription(
      expect.stringContaining(LIMIT),
    );
  }
  expect(hasUnsaved()).toBe(true);
}

beforeEach(() => {
  // The clock stands still, so a slow run can't reach the next hour.
  vi.useFakeTimers({ toFake: ["Date"] });
  h.wait = null;
});
afterEach(() => {
  cleanup();
  startSession();
  vi.useRealTimers();
});

test("the 21st change in an hour is refused above the button, not at a box", async () => {
  await atTheLimit();
  await screen.findByText(LIMIT);
  saysTheLimit();
});

test("a Sign out that waits for that save says nothing was saved", async () => {
  let arrive = () => {};
  h.wait = new Promise((resolve) => {
    arrive = resolve;
  });
  await atTheLimit();
  await screen.findByRole("button", { name: "Saving…" });
  const leave = vi.fn();
  act(() => signOutSafely(leave));
  arrive();
  expect(
    await screen.findByRole("alertdialog", {
      name: "Your changes were not saved. Sign out anyway?",
    }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
  await waitFor(saysTheLimit);
  expect(leave).not.toHaveBeenCalled();
});
