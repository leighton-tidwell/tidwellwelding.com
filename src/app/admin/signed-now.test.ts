import { afterEach, expect, test, vi } from "vitest";
import type { Task } from "./required-tasks";
import { signedNow } from "./signed-now";

const ask = (id = "a") =>
  signedNow("https://made-up.convex.cloud", "the-token", id as Id);
type Id = Task["assignmentId"];

const answer = (tasks: { assignmentId: string }[]) =>
  vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ status: "success", value: { tasks } }),
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

test.each([
  ["signed: its time", { state: "done", closedAt: 5 }, 5],
  ["open: not signed", { state: "open", closedAt: null }, null],
  ["closed without signing: not signed", { state: "paper", closedAt: 5 }, null],
])("%s", async (_, fields, expected) => {
  const fetch = answer([
    { assignmentId: "b", state: "done", closedAt: 9 } as never,
    { assignmentId: "a", ...fields },
  ]);
  vi.stubGlobal("fetch", fetch);
  expect(await ask()).toBe(expected);
  // The token stays out of the address.
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    "https://made-up.convex.cloud/api/query",
    expect.objectContaining({
      body: expect.stringContaining('"token":"the-token"'),
    }),
  );
});

test("nobody can say: no such task, an error, or no connection", async () => {
  vi.stubGlobal("fetch", answer([]));
  expect(await ask()).toBeUndefined();
  vi.stubGlobal("fetch", async () =>
    Response.json({ status: "error", errorMessage: "down" }),
  );
  expect(await ask()).toBeUndefined();
  vi.stubGlobal("fetch", async () => {
    throw new Error("lost");
  });
  expect(await ask()).toBeUndefined();
});

test("it stops waiting for an answer that doesn't come", async () => {
  const stop = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(stop.signal);
  vi.stubGlobal(
    "fetch",
    (_: string, { signal }: RequestInit) =>
      new Promise((_yes, no) => {
        signal?.addEventListener("abort", () => no(signal.reason));
      }),
  );
  const asked = ask();
  await vi.waitFor(() => expect(timeout).toHaveBeenCalled());
  stop.abort();
  expect(await asked).toBeUndefined();
  timeout.mockRestore();
});
