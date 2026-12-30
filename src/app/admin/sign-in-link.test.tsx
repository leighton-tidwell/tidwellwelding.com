import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import AdminConsole from "./admin-console";

/** What the server answers, and what it was asked to change. */
const server = vi.hoisted(() => ({
  calls: [] as { name: string; args: unknown }[],
  answers: {} as Record<string, unknown>,
  /** Set to a promise to hold the answers back. */
  wait: null as Promise<void> | null,
}));

vi.mock("convex/react", () => ({
  useQuery: () => ({ id: "eli", role: "employee", permissions: [] }),
  useAction: () => async () => null,
  useMutation: (fn: FunctionReference<"mutation">) => async (args: unknown) => {
    const name = getFunctionName(fn);
    server.calls.push({ name, args });
    await server.wait;
    if (server.answers[name] instanceof Error) throw server.answers[name];
    return server.answers[name] ?? null;
  },
  useConvexConnectionState: () => ({ inflightMutations: 0 }),
}));

const CODE = "ab".repeat(32);

const address = () =>
  window.location.pathname + window.location.search + window.location.hash;
const open = (path: string) => window.history.replaceState(null, "", path);

beforeEach(() => {
  server.calls = [];
  server.wait = null;
  server.answers = {
    "auth:login": { ok: false, error: "Email or password is incorrect." },
  };
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.sessionStorage.clear();
  open("/admin");
});

async function signIn() {
  await userEvent.type(screen.getByLabelText("Email"), "ana@example.com");
  await userEvent.type(screen.getByLabelText("Password"), "a long password");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

test("a sign-in link leaves the address bar, asks the server nothing, and goes with every try", async () => {
  open(`/admin?key=door&screen=jobs#link=${CODE}`);
  render(
    <StrictMode>
      <AdminConsole />
    </StrictMode>,
  );
  expect(address()).toBe("/admin?key=door&screen=jobs");
  expect(server.calls).toEqual([]);
  expect(JSON.stringify(window.sessionStorage)).not.toContain(CODE);
  expect(JSON.stringify(window.localStorage ?? {})).not.toContain(CODE);

  const args = { email: "ana@example.com", password: "a long password" };
  await signIn();
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect(server.calls).toEqual([
    { name: "auth:login", args: { ...args, link: CODE } },
    { name: "auth:login", args: { ...args, link: CODE } },
  ]);
});

test("a sign-in link opened in a tab that shows the form starts it again, at its heading", async () => {
  open("/admin");
  render(<AdminConsole />);
  expect(document.activeElement).toBe(document.body);
  await signIn();
  expect(screen.getByRole("alert").textContent).toBe(
    "Email or password is incorrect.",
  );
  await act(async () => {
    window.location.hash = `#link=${CODE}`;
    await new Promise((done) =>
      window.addEventListener("hashchange", done, { once: true }),
    );
  });
  expect(address()).toBe("/admin");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText(/^You opened your sign-in link\./)).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Shop admin" }),
  );
  await signIn();
  expect(server.calls[1]?.args).toMatchObject({ link: CODE });
});

const button = (name: string) => screen.getByRole("button", { name });
const offer = () => screen.queryByRole("button", { name: "Email me a link" });
const alertText = () => screen.queryByRole("alert")?.textContent;
const said = () =>
  screen.getAllByRole("status").map((status) => status.textContent);

const EMAIL_LIMITED = {
  ok: false,
  limited: "email",
  error: "Too many sign-in attempts. Try again later.",
};

test("a link is offered only while the email's tries are used up", async () => {
  render(<AdminConsole />);
  await signIn();
  expect(offer()).toBeNull();

  server.answers["auth:login"] = EMAIL_LIMITED;
  await userEvent.click(button("Sign in"));
  expect(alertText()).toBe(
    "Too many sign-in attempts. Try again later, or ask for a link by email.",
  );
  expect(document.activeElement).toBe(button("Sign in"));
  expect(offer()?.getAttribute("aria-describedby")).toBe(
    screen.getByText(
      "The link opens this form with a few more tries. You still need your password.",
    ).id,
  );

  server.answers["auth:login"] = new Error("offline");
  await userEvent.click(button("Sign in"));
  expect(alertText()).toBe(
    "Could not reach the server. Check your connection.",
  );
  expect(offer()).toBeTruthy();

  server.answers["auth:login"] = { ok: false, error: "No match." };
  await userEvent.click(button("Sign in"));
  expect(alertText()).toBe("No match.");
  expect(offer()).toBeNull();
});

test("on a form opened from a link, a refusal says which tries are used up", async () => {
  open(`/admin#link=${CODE}`);
  render(<AdminConsole />);
  server.answers["auth:login"] = {
    ok: false,
    limited: "link",
    error: "Wait 15 minutes.",
  };
  await signIn();
  expect(alertText()).toBe("Wait 15 minutes.");
  expect(offer()).toBeNull();

  server.answers["auth:login"] = EMAIL_LIMITED;
  await userEvent.click(button("Sign in"));
  expect(alertText()).toMatch(
    /The link you opened doesn’t work for this email/,
  );
  expect(offer()).toBeTruthy();
  expect(screen.getByText(/^A new link opens this form/)).toBeTruthy();
});

test("asking for a link: once at a time, for the email typed, and again later", async () => {
  server.answers["auth:login"] = EMAIL_LIMITED;
  render(<AdminConsole />);
  await signIn();
  server.calls = [];
  let answer = () => {};
  server.wait = new Promise((done) => {
    answer = done;
  });
  await userEvent.click(button("Email me a link"));
  // Neither button does anything until the answer is there.
  await userEvent.click(button("Sign in"));
  await userEvent.click(button("Asking…"));
  expect(said()).toEqual(["Asking…", ""]);
  await act(async () => answer());

  const ask = {
    name: "auth:requestSignInLink",
    args: { email: "ana@example.com" },
  };
  expect(server.calls).toEqual([ask]);
  expect(document.activeElement).toBe(button("Ask again"));
  expect(alertText()).toBeUndefined();
  const [, words] = said();
  expect(words).toContain(
    "If ana@example.com can sign in here, look for “Your TSWS admin sign-in link”.",
  );
  expect(words).toMatch(/You asked at \d{1,2}:\d\d\u00a0[AP]M\./);

  // The answer stays about the email it was for.
  await userEvent.type(screen.getByLabelText("Email"), ".au");
  expect(said()[1]).toBe(words);

  // A box that is new is read again, also with the same words.
  const box = screen.getByText("Check your email");
  await userEvent.click(button("Ask again"));
  expect(server.calls).toHaveLength(2);
  expect(box.isConnected).toBe(false);
  expect(said()[1]).toContain("If ana@example.com.au can sign in here");
});

test("asking without a good email sends nothing and goes to the box", async () => {
  server.answers["auth:login"] = EMAIL_LIMITED;
  render(<AdminConsole />);
  await userEvent.click(button("Sign in"));
  server.calls = [];
  const box = screen.getByLabelText("Email");

  await userEvent.click(button("Email me a link"));
  expect(document.activeElement).toBe(box);
  expect(
    screen.getByText("Enter your email address, then ask for a link."),
  ).toBeTruthy();
  await userEvent.type(box, "ana");
  expect(box.getAttribute("aria-invalid")).toBeNull();
  await userEvent.click(button("Email me a link"));
  expect(document.activeElement).toBe(box);
  expect(screen.getByText("Enter a valid email address.")).toBeTruthy();
  expect(server.calls).toEqual([]);
});

test("when the server can't be reached, asking says so and can be tried again", async () => {
  server.answers["auth:login"] = EMAIL_LIMITED;
  server.answers["auth:requestSignInLink"] = new Error("offline");
  render(<AdminConsole />);
  await signIn();
  await userEvent.click(button("Email me a link"));
  expect(alertText()).toBe(
    "Could not reach the server. Check your connection, then ask again.",
  );
  expect(document.activeElement).toBe(offer());
});

test("without an answer in 10 seconds, asking says so and both buttons work again", async () => {
  server.answers["auth:login"] = EMAIL_LIMITED;
  render(<AdminConsole />);
  await signIn();
  let answer = () => {};
  server.wait = new Promise((done) => {
    answer = done;
  });
  vi.useFakeTimers();
  fireEvent.click(button("Email me a link"));
  await act(() => vi.advanceTimersByTimeAsync(9_900));
  expect(button("Asking…")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(200));
  const words =
    "Could not reach the server. Check your connection, then ask again.";
  expect(alertText()).toBe(words);
  expect(offer()).toBeTruthy();

  // An answer that comes later changes nothing on the form.
  await act(async () => answer());
  expect(alertText()).toBe(words);
  server.wait = null;
  vi.useRealTimers();
  await userEvent.click(button("Email me a link"));
  expect(screen.getByText("Check your email")).toBeTruthy();
  await userEvent.click(button("Sign in"));
  expect(server.calls.map(({ name }) => name)).toEqual([
    "auth:login",
    "auth:requestSignInLink",
    "auth:requestSignInLink",
    "auth:login",
  ]);
});

test("a sign-in link leaves the address bar of a tab that is signed in", () => {
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
  open(`/admin#link=${CODE}`);
  render(<AdminConsole />);
  expect(address()).toBe("/admin");
  expect(screen.queryByLabelText("Password")).toBeNull();
});

test("signing in forgets the link, for whoever uses the tab next", async () => {
  open(`/admin#link=${CODE}`);
  render(<AdminConsole />);
  server.answers["auth:login"] = { ok: true, token: "the-token" };
  await signIn();
  expect(server.calls[0]?.args).toMatchObject({ link: CODE });
  // Not userEvent: the console takes clicks this fast for a double click.
  fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

  expect(
    screen.getByText("Sign in to quotes, invoices and slips."),
  ).toBeTruthy();
  server.calls = [];
  await signIn();
  expect(server.calls[0]?.args).toEqual({
    email: "ana@example.com",
    password: "a long password",
  });
});
