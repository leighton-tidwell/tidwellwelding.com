import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import AdminConsole from "./admin-console";

/** What the server answers, and what it was asked to change. */
const server = vi.hoisted(() => ({
  me: null as unknown,
  /** Answers for the time clock, by query name. */
  answers: {} as Record<string, unknown>,
  calls: [] as { name: string; args: unknown }[],
  failure: null as Error | null,
  never: false,
  /** Holds every change back until it settles. */
  wait: null as Promise<void> | null,
  /** What a change returns. */
  result: null as string | null,
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) =>
    server.answers[getFunctionName(fn)] ?? server.me,
  useMutation: (fn: FunctionReference<"mutation">) => async (args: unknown) => {
    server.calls.push({ name: getFunctionName(fn), args });
    if (server.failure) throw server.failure;
    if (server.never) return new Promise(() => {});
    await server.wait;
    return server.result;
  },
}));

const signedInAs = (token: string) =>
  window.sessionStorage.setItem("tsws_admin_session", token);

beforeEach(() => {
  // No permissions, so no section opens and only the shell is on screen.
  server.me = { id: "eli", role: "employee", permissions: [] };
  server.calls = [];
  server.failure = null;
  server.never = false;
  server.wait = null;
  server.result = null;
  server.answers = {};
  signedInAs("the-token");
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("signing out", () => {
  test("ends the session on the server, not only in this tab", async () => {
    render(<AdminConsole />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(server.calls).toEqual([
      { name: "auth:logout", args: { token: "the-token" } },
    ]);
    expect(screen.getByRole("heading", { name: "Shop admin" })).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  });

  test("still leaves the console when the server cannot be reached", async () => {
    server.failure = new Error("offline");
    render(<AdminConsole />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(server.calls).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Shop admin" })).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  });

  test("does not wait for a server that never answers", async () => {
    server.never = true;
    render(<AdminConsole />);
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(server.calls).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Shop admin" })).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  });

  describe("with a clock out on its way", () => {
    let locationFails = () => {};
    beforeEach(() => {
      server.me = {
        id: "eli",
        role: "employee",
        permissions: ["time.own", "jobs.read.assigned"],
      };
      const since = Date.now() - 3_600_000;
      server.answers = {
        "jobs:list": [],
        "timeClock:myJobs": [],
        "timeClock:myDay": {
          open: { kind: "shop", job: null, since, shiftStartedAt: since },
          resume: null,
          longOpenShift: false,
          todayWorkedMinutes: 60,
          todayBreakMinutes: 0,
          weekWorkedMinutes: 60,
        },
      };
      vi.stubGlobal("navigator", {
        ...window.navigator,
        geolocation: {
          getCurrentPosition: (_ok: unknown, failed: (e: object) => void) => {
            locationFails = () => failed({ code: 3, TIMEOUT: 3 });
          },
        },
      });
    });

    const press = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));
    const clockOutButton = () =>
      screen.getByRole("button", { name: "Clock out" });
    const closingTheTabAsks = () =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const called = () => server.calls.map((call) => call.name);

    test("sends it at once and adds the location when it comes", async () => {
      server.result = "shift-1";
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      expect(server.calls).toEqual([
        { name: "timeClock:clockOut", args: { token: "the-token" } },
      ]);

      await waitFor(() => expect(clockOutButton()).toBeEnabled());
      locationFails();
      await waitFor(() => expect(server.calls).toHaveLength(2));
      expect(server.calls[1]).toEqual({
        name: "timeClock:addPunchLocation",
        args: {
          token: "the-token",
          shiftId: "shift-1",
          punch: "out",
          location: { ok: false, reason: "Location timed out" },
        },
      });
    });

    test("Sign out asks before leaving a location behind, closing the tab doesn't", async () => {
      const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      await waitFor(() => expect(clockOutButton()).toBeEnabled());
      expect(closingTheTabAsks()).toBe(false);
      press("Sign out");
      expect(ask).toHaveBeenCalledOnce();
      expect(ask.mock.calls[0]?.[0]).toContain("Your time is saved");
      expect(called()).not.toContain("auth:logout");

      locationFails();
      await waitFor(() =>
        expect(called()).toContain("timeClock:addPunchLocation"),
      );
      // Lets the finished call be counted off.
      await new Promise((resolve) => setTimeout(resolve));
      press("Sign out");
      expect(ask).toHaveBeenCalledOnce();
      expect(called()).toContain("auth:logout");
    });

    test("asks from any screen until it is saved, and can't be tapped again", async () => {
      const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
      let arrive = () => {};
      server.wait = new Promise<void>((resolve) => {
        arrive = resolve;
      });
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      press("Jobs");
      expect(ask).not.toHaveBeenCalled();
      expect(closingTheTabAsks()).toBe(true);
      press("Sign out");
      expect(ask).toHaveBeenCalledOnce();
      expect(ask.mock.calls[0]?.[0]).toContain("still being saved");
      expect(called()).toEqual(["timeClock:clockOut"]);

      press("Time");
      expect(clockOutButton()).toBeDisabled();
      expect(
        await screen.findByText(/Keep this page open/, {}, { timeout: 3_000 }),
      ).toBeTruthy();

      arrive();
      await waitFor(() => expect(clockOutButton()).toBeEnabled());
      expect(screen.queryByText(/Keep this page open/)).toBeNull();
      expect(closingTheTabAsks()).toBe(false);
      locationFails();
    });

    test("says so when it fails after its screen has closed", async () => {
      server.failure = new Error("offline");
      const tell = vi.spyOn(window, "alert").mockReturnValue();
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      press("Jobs");
      await waitFor(() => expect(tell).toHaveBeenCalledOnce());
      expect(tell.mock.calls[0]?.[0]).toContain("was not saved");
      expect(called()).toEqual(["timeClock:clockOut"]);
    });
  });
});
