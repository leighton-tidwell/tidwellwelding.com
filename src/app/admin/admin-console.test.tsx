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
}));

vi.mock("convex/react", () => ({
  useQuery: (fn: FunctionReference<"query">) =>
    server.answers[getFunctionName(fn)] ?? server.me,
  useMutation: (fn: FunctionReference<"mutation">) => async (args: unknown) => {
    server.calls.push({ name: getFunctionName(fn), args });
    if (server.failure) throw server.failure;
    if (server.never) return new Promise(() => {});
    return null;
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

  describe("while a punch waits for the location", () => {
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
    const closingTheTabAsks = () =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

    test("asks first, so the punch is not lost", async () => {
      const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      press("Sign out");
      expect(ask).toHaveBeenCalledOnce();
      expect(ask.mock.calls[0]?.[0]).toContain("still being saved");
      expect(server.calls).toEqual([]);

      // Once the punch is saved, nothing is left to lose.
      locationFails();
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Clock out" })).toBeEnabled(),
      );
      press("Sign out");
      expect(ask).toHaveBeenCalledOnce();
      expect(server.calls.map((call) => call.name)).toEqual([
        "timeClock:clockOut",
        "auth:logout",
      ]);
    });

    test("still asks from another screen, which itself opens freely", async () => {
      const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      press("Jobs");
      expect(ask).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Clock out" })).toBeNull();

      expect(closingTheTabAsks()).toBe(true);
      press("Sign out");
      expect(ask).toHaveBeenCalledOnce();
      expect(server.calls).toEqual([]);

      locationFails();
      await waitFor(() => expect(closingTheTabAsks()).toBe(false));
      press("Sign out");
      expect(ask).toHaveBeenCalledOnce();
      expect(server.calls.map((call) => call.name)).toEqual([
        "timeClock:clockOut",
        "auth:logout",
      ]);
    });

    test("says so when the punch fails after its screen has closed", async () => {
      server.failure = new Error("offline");
      const tell = vi.spyOn(window, "alert").mockReturnValue();
      render(<AdminConsole />);
      press("Time");
      press("Clock out");
      press("Jobs");
      locationFails();
      await waitFor(() => expect(tell).toHaveBeenCalledOnce());
      expect(tell.mock.calls[0]?.[0]).toContain("was not saved");
    });
  });
});
