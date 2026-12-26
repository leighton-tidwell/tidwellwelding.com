import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import SetPasswordPage from "./page";

const h = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = h.query;
  },
}));
vi.mock("./set-password-form", () => ({
  default: ({ token }: { token: string }) => <p>Form for {token}</p>,
}));

const methods = ["debug", "error", "info", "log", "warn"] as const;
let logged: unknown[][];
beforeEach(() => {
  logged = [];
  for (const method of methods) {
    vi.spyOn(console, method).mockImplementation((...said) => {
      logged.push(said);
    });
  }
  h.query.mockReset().mockResolvedValue({ state: "valid" });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const open = async (token?: string | string[]) => {
  cleanup();
  render(await SetPasswordPage({ searchParams: Promise.resolve({ token }) }));
};
const title = () => screen.getByRole("heading", { level: 1 }).textContent;

test("only one single token is looked up", async () => {
  for (const token of [["first", "second"], ["first", "first"], ["first"]]) {
    await open(token);
    expect(title()).toBe("We don't recognize that link");
    expect(document.body.innerHTML).not.toMatch(/first|second/);
  }
  for (const none of [undefined, ""]) {
    await open(none);
    expect(title()).toBe("That link is incomplete");
  }
  expect(h.query).not.toHaveBeenCalled();

  await open("first");
  expect(screen.getByText("Form for first")).toBeInTheDocument();
  expect(h.query.mock.calls.map(([, args]) => args)).toEqual([
    { token: "first" },
  ]);
  expect(logged).toEqual([]);
});

test("a check that fails has its own screen, and names the kind of error", async () => {
  const failures = [new TypeError("about first"), "about first"];
  for (const failure of failures) {
    h.query.mockRejectedValueOnce(failure);
    await open("first");
    expect(title()).toBe("We can't reach the backend right now");
  }
  const said = "[set-password] checkSetupToken failed";
  expect(logged).toEqual([
    [said, "TypeError"],
    [said, "string"],
  ]);
});
