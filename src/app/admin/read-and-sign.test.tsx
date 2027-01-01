import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { StrictMode } from "react";
import {
  afterEach,
  beforeEach,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest";
import { Questions } from "./ask";
import type { View } from "./links";
import { ReadAndSign } from "./read-and-sign";
import { RequiredTask } from "./required-task";
import type { Task } from "./required-tasks";
import { hasUnsaved, signOutSafely, startSession } from "./unsaved-changes";

const WORDING =
  "I agree to sign this here. My typed name counts. Paper costs me nothing.";

const server = vi.hoisted(() => ({
  consent: undefined as unknown,
  open: undefined as unknown as (asked: unknown) => Promise<unknown>,
  confirm: undefined as unknown as (asked: unknown) => Promise<unknown>,
  sign: undefined as unknown as (asked: unknown) => Promise<unknown>,
  copy: undefined as unknown as (asked: unknown) => Promise<unknown>,
  tell: undefined as unknown as (asked: unknown) => Promise<unknown>,
  /** What the page gets when it reads the tasks again itself. */
  readAgain: undefined as unknown as () => Promise<unknown>,
  name: null as string | null,
  account: true,
  locked: false,
  tasks: [] as unknown[],
}));

vi.mock("convex/react", () => {
  const answers = (fn: FunctionReference<"query" | "mutation" | "action">) =>
    ({
      "signing:currentConsent": server.consent,
      "people:me": server.account
        ? { name: server.name, email: "sam@example.com", locked: server.locked }
        : undefined,
      "onboarding:mine": { tasks: server.tasks },
      "papers:open": server.open,
      "signing:confirmPassword": server.confirm,
      "papers:sign": server.sign,
      "papers:openSigned": server.copy,
      "onboardingMessages:send": server.tell,
    })[getFunctionName(fn)];
  return {
    useQuery: (fn: FunctionReference<"query">, args: unknown) =>
      args === "skip" ? undefined : answers(fn),
    useAction: answers,
    useMutation: answers,
    useConvex: () => ({ url: "https://made-up.convex.cloud" }),
  };
});

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = () => server.readAgain();
  },
}));

type Fields = Partial<
  Pick<
    Task,
    "kind" | "act" | "state" | "closedAt" | "closedBy" | "misfit" | "sent"
  >
>;
const task = (fields: Fields = {}): Task => ({
  assignmentId: "a" as Task["assignmentId"],
  kind: "sign",
  title: "Pay: how / when",
  required: true,
  state: "open",
  givenAt: Date.UTC(2026, 11, 1, 18),
  closedAt: null,
  closedBy: null,
  misfit: null,
  act: null,
  seconds: null,
  secondsLeft: null,
  askedAgain: null,
  sent: [],
  ...fields,
});

const paper = {
  title: "Pay: how / when",
  act: "agreed",
  statement: "I have read this and I agree to it.",
  editionLabel: "1.0",
  pages: 2,
  sha256: "paper-1",
  editionDate: Date.UTC(2026, 9, 27),
  releasedAt: 0,
  file: new ArrayBuffer(8),
};

const goBack = vi.fn();
const onOpen = vi.fn();
const page = (fields?: Fields, next: View | null = null) => (
  <ReadAndSign
    token="the-token"
    task={task(fields)}
    back={{
      label: "Your required tasks",
      to: { name: "tasks" },
      onOpen: goBack,
    }}
    next={next}
    onOpen={onOpen}
  />
);

/** The box with these words has the focus, not the whole page around it. */
const expectFocusOn = (words: string) => {
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement).toHaveTextContent(words);
};
const button = (name: string) => screen.getByRole("button", { name });
/** After an answer, a busy computer draws the page in more than one turn. */
const drawn = () =>
  act(async () => {
    for (let turn = 0; turn < 400; turn++) await new Promise(setImmediate);
  });
const press = async (name: string) => {
  await userEvent.click(button(name));
  await drawn();
};
const step = () => screen.getByRole("heading", { level: 2 });
const consentTick = () =>
  screen.getByRole("checkbox", { name: "I agree to sign electronically" });
const card = () => screen.getByRole("region", { name: "Document" });
const SIGNED_AT = Date.UTC(2026, 11, 2, 18, 14);
const SIGNED = { state: "done", closedAt: SIGNED_AT } as const;
const COPY = {
  state: "ready",
  fileName: "Pay-signed-2026-12-02.pdf",
  file: new ArrayBuffer(8),
};
const PAPER = "Prefer paper? Ask the office.";

/** The tab that a press on Open gets, and the files saved. */
let tab: { closed: boolean; close: () => void; location: { href: string } };
let saved: string[];
let addresses: string[];

beforeEach(() => {
  server.consent = { version: "1", wording: WORDING, sha256: "wording-1" };
  paper.releasedAt = Date.now();
  server.open = vi.fn(async () => paper);
  server.readAgain = vi.fn(async () => ({ tasks: [task()] }));
  server.account = true;
  server.confirm = vi.fn(async () => ({ ok: true }));
  server.sign = vi.fn(async () => ({ signedAt: SIGNED_AT }));
  server.copy = vi.fn(async () => COPY);
  server.tell = vi.fn(async () => null);
  server.name = "Sam Example";
  server.locked = false;
  tab = {
    closed: false,
    close: vi.fn(() => {
      tab.closed = true;
    }),
    location: { href: "" },
  };
  vi.spyOn(window, "open").mockImplementation(() => tab as unknown as Window);
  saved = [];
  addresses = [];
  let made = 0;
  URL.createObjectURL = vi.fn(() => {
    made += 1;
    addresses.push(`blob:${made}`);
    return `blob:${made}`;
  });
  URL.revokeObjectURL = vi.fn((address) => {
    addresses = addresses.filter((one) => one !== address);
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(`${this.download} from ${this.href}`);
  });
});

afterEach(() => {
  cleanup();
  // A Sign out that still waits would hold up the next test.
  startSession();
  vi.restoreAllMocks();
  goBack.mockReset();
  onOpen.mockReset();
});

test("the box starts empty, and has to be ticked to go on", async () => {
  render(page());
  expect(step()).toHaveAccessibleName(
    "Step 1 of 3: To sign here, agree to this first",
  );
  expect(document.body).toHaveTextContent(WORDING);
  expect(consentTick()).not.toBeChecked();
  expect(screen.getByText(PAPER)).toBeVisible();

  await press("Continue");
  expect(consentTick()).toHaveFocus();
  expect(consentTick()).toHaveAccessibleDescription("Tick this to go on.");

  await userEvent.click(consentTick());
  expect(screen.queryByText("Tick this to go on.")).toBeNull();
  await press("Continue");
  expect(step()).toHaveAccessibleName("Step 2 of 3: Read and add your name");
  expect(step()).toHaveFocus();
  expect(screen.getByText(PAPER)).toBeVisible();

  await press("Step 1");
  expect(step()).toHaveFocus();
  expect(consentTick()).toBeChecked();
});

test("new wording has to be read and ticked again", async () => {
  const { rerender } = render(page());
  await userEvent.click(consentTick());
  await press("Continue");
  server.consent = { version: "2", wording: "New words.", sha256: "wording-2" };
  rerender(page());
  expect(step()).toHaveAccessibleName(/^Step 1 of 3/);
  expect(step()).toHaveFocus();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The wording about signing electronically has changed. Please read it and tick it again.",
  );
  expect(consentTick()).not.toBeChecked();
  await userEvent.click(consentTick());
  expect(screen.queryByRole("alert")).toBeNull();
});

test("opens the paper in a new tab, once for a double press", async () => {
  let answer = (_: unknown) => {};
  server.open = vi.fn(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const { unmount } = render(page());
  expect(server.open).not.toHaveBeenCalled();
  expect(card()).toHaveTextContent("PDFOpen it before you sign.");
  await userEvent.dblClick(button("Open"));
  expect(window.open).toHaveBeenCalledTimes(1);
  expect(server.open).toHaveBeenCalledExactlyOnceWith({
    token: "the-token",
    assignmentId: "a",
  });
  expect(button("Open")).toHaveAttribute("aria-busy", "true");
  expect(card()).not.toHaveTextContent("sent you");

  await act(async () => answer(paper));
  expect(tab.location.href).toBe("blob:1");
  expect(card()).toHaveTextContent("Edition 1.0PDF, 2 pages");
  expect(card()).toHaveTextContent(/The site sent you this file today at \d/);

  // Still so on the next step. Only the newest address works, until they leave.
  await userEvent.click(consentTick());
  await press("Continue");
  expect(card()).toHaveTextContent("Edition 1.0");
  vi.mocked(server.open).mockResolvedValueOnce(paper);
  await press("Download");
  expect(saved).toEqual(["Pay how when.pdf from blob:2"]);
  expect(addresses).toEqual(["blob:2"]);
  unmount();
  expect(addresses).toEqual([]);
});

test("says why the paper didn't come, and it can be tried again", async () => {
  render(page());
  vi.mocked(window.open).mockReturnValueOnce(null);
  await press("Open");
  expect(within(card()).getByRole("alert")).toHaveTextContent(
    "Your browser blocked the new tab. Press Open again, or use Download.",
  );
  expect(server.open).not.toHaveBeenCalled();

  vi.mocked(server.open).mockRejectedValueOnce(new Error("lost"));
  await press("Open");
  expect(tab.close).toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "This PDF didn't open.Check the connection, then try again.",
  );

  vi.mocked(server.open).mockRejectedValueOnce(new Error("lost"));
  await press("Download");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "This PDF didn't download.",
  );

  // Its own reason, such as after their role changed. The tick stays.
  await userEvent.click(consentTick());
  vi.mocked(server.open).mockRejectedValueOnce(
    new ConvexError("Your role has changed. Ask the office."),
  );
  await press("Download");
  expect(screen.getByRole("alert")).toHaveTextContent(
    /^Your role has changed. Ask the office.$/,
  );
  expect(consentTick()).toBeChecked();
  expect(card()).not.toHaveTextContent("sent you");

  await press("Download");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(card()).toHaveTextContent("sent you");
});

test("a paper that comes too late isn't shown", async () => {
  let answer = (_: unknown) => {};
  const later = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  server.open = later;
  const { unmount } = render(page());
  await press("Open");
  tab.closed = true;
  await act(async () => answer(paper));
  expect(card()).not.toHaveTextContent("sent you");

  tab.closed = false;
  await press("Open");
  unmount();
  await act(async () => answer(paper));
  expect(tab.close).toHaveBeenCalled();
  expect(addresses).toEqual([]);
});

test("closed by someone else: says so, and offers only the way back", async () => {
  const closed = {
    state: "paper",
    closedAt: Date.UTC(2026, 11, 2, 18),
    closedBy: "Robin",
  } as const;
  const { rerender } = render(page());
  await userEvent.click(consentTick());
  rerender(page(closed));
  const words =
    "This task was closed while you had it open.You didn't sign it here, and nothing you filled in for signing was saved.";
  expectFocusOn(words);
  expect(screen.queryByRole("button")).toBeNull();
  expect(document.body).toHaveTextContent(/Closed by Robin/);
  await userEvent.click(
    screen.getByRole("link", { name: "Your required tasks" }),
  );
  expect(goBack).toHaveBeenCalledOnce();
  cleanup();

  render(page(closed));
  expect(document.body).not.toHaveTextContent("while you had it open");
  expect(document.body).toHaveTextContent(/Closed by Robin/);
});

const statementTick = () => screen.getByRole("checkbox", { name: "I agree" });
const nameBox = () => screen.getByLabelText("Type your full name");
const passwordBox = () => screen.getByLabelText("Your password");
const SIGN = "Sign: I agree";
const NOTHING = "Not signed. No signature was saved.";
const refusal = (words: string) => new ConvexError(words);

/** Presses the button that signs, until all that comes of it is on the page.
 * The statement's fingerprint is made on another thread, so no number of turns
 * is sure to be enough for it. */
const pressSign = async (name = SIGN) => {
  await press(name);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name, busy: true })).toBeNull(),
  );
  await drawn();
};
/** The same for a page that closed meanwhile, so it has no such button. After
 * the fingerprint, a signature sent a little late still has time to show. */
const fingerprintMade = async (digest: MockInstance) => {
  await vi.waitFor(() => expect(digest).toHaveResolved());
  await act(() => new Promise((done) => setTimeout(done, 20)));
  await drawn();
};

/** From step 1 to a filled-in step 3. */
async function fillIn({ name = "Sam Example", password = "made-up" } = {}) {
  await userEvent.click(consentTick());
  await press("Continue");
  await press("Download");
  await userEvent.click(statementTick());
  await userEvent.type(nameBox(), name);
  await press("Review");
  expect(step()).toHaveAccessibleName("Step 3 of 3: Check it, then sign");
  expect(step()).toHaveFocus();
  if (password) await userEvent.type(passwordBox(), password);
}

/** What step 3 lists, row by row. */
const facts = () =>
  [...document.querySelectorAll(".ob-facts > div")].map((row) =>
    [...row.children].map((part) => part.textContent),
  );
const signature = () => facts().at(-1)?.[1];

/** An answer that comes when the test says so. */
function later() {
  let settle = { yes: (_: unknown) => {}, no: (_: Error) => {} };
  const call = vi.fn(
    () =>
      new Promise((yes, no) => {
        settle = { yes, no };
      }),
  );
  return {
    call,
    yes: (value: unknown) => act(async () => settle.yes(value)),
    no: (err: Error) => act(async () => settle.no(err)),
  };
}

test("Review needs the paper, the tick and a name, in that order", async () => {
  render(page());
  await userEvent.click(consentTick());
  await press("Continue");
  await press("Review");
  expect(button("Open")).toHaveFocus();
  expect(within(card()).getByRole("alert")).toHaveTextContent(
    "Open the document first. You sign exactly that file.",
  );
  expect(server.open).not.toHaveBeenCalled();
  expect(screen.queryByRole("checkbox")).toBeNull();

  // It also takes the place of why the last press on Open failed.
  vi.mocked(window.open).mockReturnValueOnce(null);
  await press("Open");
  expect(card()).toHaveTextContent("Your browser blocked the new tab.");
  await press("Review");
  expect(within(card()).getByRole("alert")).toHaveTextContent(
    "Open the document first. You sign exactly that file.",
  );

  await press("Download");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.getByText("The statement is ready on this page."),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("group", { name: "You are agreeing" }),
  ).toHaveTextContent(paper.statement);
  expect(statementTick()).not.toBeChecked();
  await press("Review");
  expect(statementTick()).toHaveFocus();
  expect(statementTick()).toHaveAccessibleDescription("Tick this to go on.");
  expect(nameBox()).toHaveAccessibleDescription("Type your full name.");

  await userEvent.click(statementTick());
  await userEvent.type(nameBox(), "  ");
  await press("Review");
  expect(nameBox()).toHaveFocus();
  await userEvent.type(nameBox(), "Sam  Example ");
  await press("Review");
  expect(step()).toHaveAccessibleName(/^Step 3 of 3/);
  // As it is signed: without the spaces that nobody sees.
  expect(signature()).toBe("Sam Example");

  await press("Go back");
  expect(step()).toHaveAccessibleName(/^Step 2 of 3/);
  expect(statementTick()).toBeChecked();
  expect(nameBox()).toHaveValue("  Sam  Example ");
});

test("a double press signs once, with what was on the page", async () => {
  const answer = later();
  server.sign = answer.call;
  const { rerender } = render(page());
  await fillIn({ name: " Sam  Example " });
  expect(facts()).toEqual([
    ["Document", "Pay: how / when, edition 1.0Dated October 27, 2026"],
    [
      "What you are saying",
      "You agree to itI have read this and I agree to it.",
    ],
    ["How", "Electronically, on this computer"],
    ["Name on your account", "Sam Example"],
    ["Email on your account", "sam@example.com"],
    ["Your signature", "Sam Example"],
  ]);
  expect(document.body).toHaveTextContent(
    "Nothing is signed until you press the button below.",
  );
  expect(screen.getByText(PAPER)).toBeVisible();
  expect(server.confirm).not.toHaveBeenCalled();

  await userEvent.dblClick(button(SIGN));
  expect(button(SIGN)).toHaveAttribute("aria-busy", "true");
  expect(server.confirm).toHaveBeenCalledExactlyOnceWith({
    token: "the-token",
    password: "made-up",
    assignmentId: "a",
  });
  await vi.waitFor(() => expect(server.sign).toHaveBeenCalled());
  await press("Go back");
  await press("Step 2");
  expect(step()).toHaveAccessibleName(/^Step 3 of 3/);
  expect(server.sign).toHaveBeenCalledExactlyOnceWith({
    token: "the-token",
    assignmentId: "a",
    typedName: "Sam Example",
    shownSha256: "paper-1",
    consentVersion: "1",
    consentSha256: "wording-1",
    act: "agreed",
    // printf '%s' 'I have read this and I agree to it.' | shasum -a 256
    statementSha256:
      "1829f62926e73957516228df076a33e269ee6908dfcc7621be6a7a13a518485d",
  });

  await answer.yes({ signedAt: SIGNED_AT });
  expect(step()).toHaveAccessibleName("Signed");
  expect(step()).toHaveFocus();
  const saved = /Your signature is saved\.On .*2.* at 12:14 PM, Central time\./;
  expect(document.body).toHaveTextContent(saved);
  expect(screen.queryByRole("button", { name: SIGN })).toBeNull();
  expect(screen.queryByRole("region", { name: "Document" })).toBeNull();

  // The list says so a moment later: nothing jumps.
  rerender(page({ state: "done", closedAt: SIGNED_AT }));
  expect(document.body).toHaveTextContent(saved);
  expect(document.body).not.toHaveTextContent("while you had it open");
});

/** From step 1 to a filled-in step 3, for a paper that is only received. */
async function fillInReceived() {
  server.open = vi.fn(async () => ({
    ...paper,
    act: "received",
    statement: "I received this.",
  }));
  await userEvent.click(consentTick());
  await press("Continue");
  await press("Download");
  const box = screen.getByRole("checkbox", { name: "I received this" });
  expect(box).toHaveAccessibleDescription(
    "This does not say you agree with it.",
  );
  await userEvent.click(box);
  await userEvent.type(nameBox(), "Sam Example");
  await press("Review");
}

test("a paper that only has to be received never says agree: sign", async () => {
  render(page({ act: "received" }));
  await fillInReceived();
  expect(document.body).toHaveTextContent("You received itI received this.");
  await userEvent.type(passwordBox(), "made-up");
  await pressSign("Sign: I received it");
  expect(step()).toHaveTextContent("Received");
  expect(server.sign).toHaveBeenCalledWith(
    expect.objectContaining({ act: "received" }),
  );
});

const OTHER_NAME =
  "This is not the name on your account.If it is right, go on. HR will see that they differ.";

test("a name that isn't the account's is pointed out, not refused", async () => {
  const { rerender } = render(page());
  await fillIn({ name: "sam EXAMPLE", password: "" });
  expect(document.body).not.toHaveTextContent(OTHER_NAME);
  await press("Go back");
  await userEvent.type(nameBox(), " Jr");
  await press("Review");
  expect(document.body).toHaveTextContent(OTHER_NAME);

  // The account can change while they look at it.
  server.name = "Sam Example Jr";
  rerender(page());
  expect(facts()).toContainEqual(["Name on your account", "Sam Example Jr"]);
  expect(document.body).not.toHaveTextContent(OTHER_NAME);
  server.name = "Sam B. Example";
  rerender(page());
  expect(document.body).toHaveTextContent(OTHER_NAME);

  await userEvent.type(passwordBox(), "made-up");
  await pressSign();
  expect(server.sign).toHaveBeenCalledWith(
    expect.objectContaining({ typedName: "sam EXAMPLE Jr" }),
  );
});

test.each([null, "  "])(
  "an account named %j has no name to differ from",
  async (name) => {
    server.name = name;
    render(page());
    await fillIn();
    expect(facts()).toContainEqual(["Name on your account", "no name"]);
    expect(document.body).not.toHaveTextContent(OTHER_NAME);
  },
);

test("nothing can be signed before the account is on screen", async () => {
  server.account = false;
  const { rerender } = render(page());
  await fillIn({ password: "" });
  expect(facts()).toEqual([]);
  expect(screen.queryByRole("button", { name: SIGN })).toBeNull();
  expect(screen.queryByLabelText("Type your full name")).toBeNull();
  server.account = true;
  rerender(page());
  expect(facts()).toContainEqual(["Email on your account", "sam@example.com"]);
  expect(button(SIGN)).toBeVisible();
});

test("a wrong password signs nothing, and can be typed again", async () => {
  render(page());
  await fillIn({ password: "" });
  expect(passwordBox()).toHaveAttribute("type", "password");
  await pressSign();
  expect(passwordBox()).toHaveFocus();
  expect(passwordBox()).toHaveAccessibleDescription(/^Type your password\./);
  expect(server.confirm).not.toHaveBeenCalled();

  vi.mocked(server.confirm).mockResolvedValueOnce({
    ok: false,
    error: "That password is incorrect.",
  });
  await userEvent.type(passwordBox(), "wrong");
  await press("Show password");
  expect(passwordBox()).toHaveAttribute("type", "text");
  // Shown, it is still not a text to check or to start with a capital.
  expect(passwordBox()).toHaveAttribute("spellcheck", "false");
  expect(passwordBox()).toHaveAttribute("autocapitalize", "none");
  await pressSign();
  expect(passwordBox()).toHaveAccessibleDescription(
    /^That password is not right\. Try again\./,
  );
  expect(passwordBox()).toHaveFocus();
  expect(passwordBox()).toHaveValue("");
  expect(server.sign).not.toHaveBeenCalled();
  expect(signature()).toBe("Sam Example");

  await userEvent.type(passwordBox(), "made-up");
  await pressSign();
  expect(step()).toHaveAccessibleName("Signed");
});

test("a lost answer to the password alone leaves no doubt about the signature", async () => {
  const reason = "Your role has changed. Ask the office.";
  render(page());
  await fillIn();
  vi.mocked(server.confirm).mockRejectedValueOnce(new Error("lost"));
  await pressSign();
  expect(screen.getByRole("alert")).toHaveTextContent(NO_ANSWER);
  expect(server.sign).not.toHaveBeenCalled();
  expect(document.body).toHaveTextContent("Nothing is signed until");

  vi.mocked(server.sign).mockRejectedValueOnce(refusal(reason));
  await pressSign();
  expect(screen.getByRole("alert")).toHaveTextContent(`${NOTHING}${reason}`);
});

test("signs nothing when the task closes while the password is checked", async () => {
  const digest = vi.spyOn(crypto.subtle, "digest");
  const answer = later();
  server.confirm = answer.call;
  const { rerender } = render(page());
  await fillIn();
  await press(SIGN);
  expect(answer.call).toHaveBeenCalledOnce();
  rerender(page({ state: "paper", closedAt: SIGNED_AT, closedBy: "Robin" }));
  await answer.yes({ ok: true });
  // The statement's fingerprint would come before the call.
  await fingerprintMade(digest);
  expect(server.sign).not.toHaveBeenCalled();
});

test("after a lost answer it can be sent again, without a second password", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android Mobile");
  render(page());
  await fillIn();
  expect(facts()).toContainEqual(["How", "Electronically, on this phone"]);
  vi.mocked(server.sign).mockRejectedValueOnce(new Error("lost"));
  await pressSign();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "We didn't get an answer.Check the connection, then press the button again. You can't sign twice by mistake.",
  );
  expect(screen.queryByLabelText("Your password")).toBeNull();

  // The first try may still be saving, so no word on what was recorded.
  const reason = "Something changed just now. Try again.";
  for (const _ of ["the second try", "the third"]) {
    const answer = later();
    vi.mocked(server.sign).mockImplementationOnce(answer.call as never);
    await press(SIGN);
    await waitFor(() => expect(answer.call).toHaveBeenCalledOnce());
    // The new press takes the old message away.
    expect(screen.queryByRole("alert")).toBeNull();
    await answer.no(refusal(reason));
    await drawn();
    expect(screen.getByRole("alert")).toHaveTextContent(reason);
    expect(document.body).not.toHaveTextContent(NOTHING);
    expect(document.body).not.toHaveTextContent("Nothing is signed until");
  }

  await pressSign();
  expect(step()).toHaveAccessibleName("Signed");
  expect(server.confirm).toHaveBeenCalledOnce();
  const calls = vi.mocked(server.sign).mock.calls;
  expect(calls).toHaveLength(4);
  expect(calls[3]).toEqual(calls[0]);
});

test("a refusal shows the server's words and keeps what was typed", async () => {
  render(page());
  await fillIn();
  const reason = "Your role has changed. Ask the office.";
  vi.mocked(server.sign).mockRejectedValueOnce(refusal(reason));
  await pressSign();
  expect(screen.getByRole("alert")).toHaveTextContent(`${NOTHING}${reason}`);

  vi.mocked(server.sign).mockRejectedValueOnce(
    refusal("Give your password again."),
  );
  await pressSign();
  expect(passwordBox()).toHaveFocus();
  expect(passwordBox()).toHaveAccessibleDescription(
    /^Please type your password again\./,
  );
  await userEvent.type(passwordBox(), "made-up");

  const hidden = "The name has a character that can't be printed.";
  vi.mocked(server.sign).mockRejectedValueOnce(refusal(hidden));
  await pressSign();
  expect(step()).toHaveAccessibleName(/^Step 2 of 3/);
  expect(nameBox()).toHaveFocus();
  expect(nameBox()).toHaveValue("Sam Example");
  expect(nameBox()).toHaveAccessibleDescription(hidden);
  expect(statementTick()).toBeChecked();
  await press("Review");
  expect(nameBox()).toHaveFocus();
  await userEvent.type(nameBox(), "s");
  await press("Review");
  await pressSign();
  expect(step()).toHaveAccessibleName("Signed");
  expect(server.confirm).toHaveBeenCalledTimes(2);
});

test("a changed document has to be opened and ticked again", async () => {
  render(page());
  await fillIn();
  vi.mocked(server.sign).mockRejectedValueOnce(
    refusal("That isn't the document you have to sign. Open it again."),
  );
  await pressSign();
  expect(step()).toHaveAccessibleName(/^Step 2 of 3/);
  expect(within(card()).getByRole("alert")).toHaveTextContent(
    "The document has changed. Open it and tick it again.",
  );
  expect(card()).not.toHaveTextContent("sent you");
  expect(nameBox()).toHaveValue("Sam Example");
  await press("Download");
  expect(statementTick()).not.toBeChecked();
  await userEvent.click(statementTick());
  await press("Review");

  // The same when a press on Download is what brings the new one.
  vi.mocked(server.open).mockResolvedValueOnce({ ...paper, sha256: "paper-2" });
  await press("Download");
  expect(step()).toHaveAccessibleName(/^Step 2 of 3/);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The document has changed. Read it and tick it again.",
  );
  await userEvent.click(statementTick());
  expect(screen.queryByRole("alert")).toBeNull();
  await press("Review");
  await userEvent.type(passwordBox(), "made-up");
  await pressSign();
  expect(server.sign).toHaveBeenLastCalledWith(
    expect.objectContaining({ shownSha256: "paper-2" }),
  );
});

test("each new file asks for the password again, also a lost one", async () => {
  render(page());
  await fillIn({ password: " made-up 1 " });
  let tries = 1;
  for (const file of [
    async () => paper,
    async () => {
      throw new Error("lost");
    },
  ]) {
    vi.mocked(server.sign).mockRejectedValueOnce(new Error("lost"));
    await press("Show password");
    expect(passwordBox()).toHaveAttribute("type", "text");
    await pressSign();
    expect(screen.queryByLabelText("Your password")).toBeNull();
    vi.mocked(server.open).mockImplementationOnce(file);
    await press("Download");
    expect(step()).toHaveAccessibleName(/^Step 3 of 3/);
    // A new file says nothing about the try whose answer got lost.
    expect(document.body).not.toHaveTextContent("Nothing is signed until");
    expect(passwordBox()).toHaveValue("");
    expect(passwordBox()).toHaveAttribute("type", "password");
    await pressSign();
    expect(server.confirm).toHaveBeenCalledTimes(tries);
    expect(server.sign).toHaveBeenCalledTimes(tries);
    tries += 1;
    await userEvent.type(passwordBox(), ` made-up ${tries} `);
  }
  await pressSign();
  expect(step()).toHaveAccessibleName("Signed");
  const sent = vi.mocked(server.confirm).mock.calls.map(([args]) => args);
  expect(sent).toEqual(
    [" made-up 1 ", " made-up 2 ", " made-up 3 "].map((password) =>
      expect.objectContaining({ password }),
    ),
  );
});

test("the password box goes as soon as the server has accepted the password", async () => {
  const checked = later();
  const answer = later();
  server.confirm = checked.call;
  server.sign = answer.call;
  render(page());
  await fillIn();
  await press("Show password");
  await press(SIGN);
  expect(passwordBox()).toHaveValue("made-up");
  await checked.yes({ ok: true });
  await drawn();
  await waitFor(() => expect(answer.call).toHaveBeenCalledOnce());
  expect(screen.queryByLabelText("Your password")).toBeNull();

  await answer.no(refusal("Give your password again."));
  await drawn();
  expect(passwordBox()).toHaveValue("");
  expect(passwordBox()).toHaveAttribute("type", "password");
});

test("the file and the signature wait for each other", async () => {
  const file = later();
  const answer = later();
  server.sign = answer.call;
  render(page());
  await fillIn();
  vi.mocked(server.open).mockImplementationOnce(file.call);
  await press("Download");
  await press(SIGN);
  expect(button(SIGN)).toHaveAttribute("aria-disabled", "true");
  expect(server.confirm).not.toHaveBeenCalled();
  await file.yes(paper);

  await press(SIGN);
  await waitFor(() => expect(answer.call).toHaveBeenCalled());
  for (const name of ["Open", "Download"]) {
    await press(name);
    expect(button(name)).toHaveAttribute("aria-disabled", "true");
  }
  expect(server.open).toHaveBeenCalledTimes(2);
  await answer.no(refusal("Your role has changed. Ask the office."));
  await press("Download");
  expect(server.open).toHaveBeenCalledTimes(3);
});

test("Sign out waits for a signature on its way, and for nothing else", async () => {
  const answer = later();
  server.sign = answer.call;
  const leave = vi.fn();
  render(page());
  await fillIn();
  expect(hasUnsaved()).toBe(false);

  await press(SIGN);
  await waitFor(() => expect(answer.call).toHaveBeenCalledOnce());
  expect(hasUnsaved()).toBe(true);
  await answer.no(refusal("Your role has changed. Ask the office."));
  await waitFor(() => expect(hasUnsaved()).toBe(false));

  await press(SIGN);
  await waitFor(() => expect(answer.call).toHaveBeenCalledTimes(2));
  act(() => signOutSafely(leave));
  expect(leave).not.toHaveBeenCalled();
  await answer.yes({ signedAt: SIGNED_AT });
  await waitFor(() => expect(leave).toHaveBeenCalledOnce());
  expect(hasUnsaved()).toBe(false);
});

test("with Sign out waiting, a lost answer makes no claim about the signature", async () => {
  const answer = later();
  server.sign = answer.call;
  const leave = vi.fn();
  render(
    <>
      <Questions />
      {page()}
    </>,
  );
  await fillIn();
  await press(SIGN);
  await waitFor(() => expect(answer.call).toHaveBeenCalledOnce());
  act(() => signOutSafely(leave));
  await answer.no(new Error("lost"));
  await waitFor(() =>
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      "We can't tell if everything was saved. Sign out anyway?",
    ),
  );
  expect(leave).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Sign out anyway" }),
  );
  expect(leave).toHaveBeenCalledOnce();
});

test("wording that changed at the last moment goes back to step 1", async () => {
  render(page());
  await fillIn();
  vi.mocked(server.sign).mockRejectedValueOnce(
    refusal("The consent wording has changed. Read it again."),
  );
  await pressSign();
  expect(step()).toHaveAccessibleName(/^Step 1 of 3/);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The wording about signing electronically has changed. Please read it and tick it again.",
  );
  expect(consentTick()).not.toBeChecked();
  await userEvent.click(consentTick());
  await press("Continue");
  expect(statementTick()).toBeChecked();
  expect(nameBox()).toHaveValue("Sam Example");
});

/** The task as another tab, or a try whose answer got lost, left it. */
const signedMeanwhile = async () => ({ tasks: [task(SIGNED)] });
const UNKNOWN =
  "Something went wrong. Open this document again to see whether it was signed.";
const NOT_OPEN = "That task is not open for you.";
const NO_ANSWER = "We didn't get an answer.";
const SAVED = /Your signature is saved\.On .*2.* at 12:14 PM, Central time\./;

test.each<[string, Error]>([
  ["the answer got lost after it was saved", new Error("lost")],
  ["another tab signed it with another name", refusal(NOT_OPEN)],
  [
    "another tab was just ahead",
    refusal("Something changed just now. Try again."),
  ],
  ["the server failed after it was saved", refusal(UNKNOWN)],
])("signed after all, though %s", async (_, error) => {
  render(page());
  await fillIn();
  vi.mocked(server.sign).mockRejectedValueOnce(error);
  server.readAgain = vi.fn(signedMeanwhile);
  await press(SIGN);
  await screen.findByRole("heading", { name: "Signed" });
  expect(step()).toHaveFocus();
  expect(document.body).toHaveTextContent(SAVED);
  expect(server.sign).toHaveBeenCalledOnce();
});

test("says nothing about the signature before the task was read again", async () => {
  const reading = later();
  server.readAgain = reading.call;
  render(page());
  await fillIn();
  vi.mocked(server.sign).mockRejectedValueOnce(
    refusal("Your role has changed. Ask the office."),
  );
  await press(SIGN);
  await waitFor(() => expect(reading.call).toHaveBeenCalled());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(button(SIGN)).toHaveAttribute("aria-busy", "true");
  expect(
    await screen.findByText(
      "Waiting for confirmation. Keep this page open.",
      undefined,
      { timeout: 3_000 },
    ),
  ).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/Not saved|Not signed/);

  await reading.yes({ tasks: [task()] });
  expect(screen.getByRole("alert")).toHaveTextContent(
    `${NOTHING}Your role has changed. Ask the office.`,
  );
});

test("an unknown error before it was saved: not signed yet, and it can be sent again", async () => {
  render(page());
  await fillIn();
  vi.mocked(server.sign).mockRejectedValueOnce(refusal(UNKNOWN));
  await press(SIGN);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Not signed yet.Something went wrong. Press the button again. You can't sign twice by mistake.",
  );
  await press(SIGN);
  await screen.findByRole("heading", { name: "Signed" });
});

test("when nobody can say whether it was signed, the list can", async () => {
  render(page());
  await fillIn();
  server.readAgain = vi.fn(async () => {
    throw new Error("lost");
  });
  for (const words of [UNKNOWN, NOT_OPEN]) {
    vi.mocked(server.sign).mockRejectedValueOnce(refusal(words));
    await press(SIGN);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(UNKNOWN);
    expect(document.body).not.toHaveTextContent(NOTHING);
    expect(document.body).not.toHaveTextContent(NOT_OPEN);
  }
  await userEvent.click(
    screen.getByRole("link", { name: "Your required tasks" }),
  );
  expect(goBack).toHaveBeenCalledOnce();
});

test("a refusal without a look at the task says only the reason", async () => {
  const reason = "Your role has changed. Ask the office.";
  render(page());
  await fillIn();
  vi.mocked(server.readAgain).mockRejectedValueOnce(new Error("lost"));
  // The second time the task is there, but the first try can still be running.
  for (const _ of ["not read", "read"]) {
    vi.mocked(server.sign).mockRejectedValueOnce(refusal(reason));
    await press(SIGN);
    expect(await screen.findByRole("alert")).toHaveTextContent(reason);
    expect(document.body).not.toHaveTextContent(NOTHING);
  }
});

test("a task that closed before the list says so", async () => {
  render(page());
  await fillIn();
  vi.mocked(server.sign).mockRejectedValueOnce(refusal(NOT_OPEN));
  server.readAgain = vi.fn(async () => ({
    tasks: [task({ state: "waived", closedAt: SIGNED_AT })],
  }));
  await press(SIGN);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    `This task was closed while you had it open.${NOT_HERE}`,
  );
});

test("a paper signed in another tab is shown as signed when it is opened", async () => {
  render(page());
  vi.mocked(server.open).mockRejectedValueOnce(refusal(NOT_OPEN));
  server.readAgain = vi.fn(signedMeanwhile);
  await press("Open");
  await screen.findByRole("heading", { name: "Signed" });
  expect(document.body).toHaveTextContent(SAVED);
  expect(tab.close).toHaveBeenCalled();
  cleanup();

  // Still open, or nobody can say: then it isn't called signed.
  for (const answer of [
    async () => ({ tasks: [task()] }),
    async () => {
      throw new Error("lost");
    },
  ]) {
    render(page());
    await userEvent.click(consentTick());
    vi.mocked(server.open).mockRejectedValueOnce(refusal(NOT_OPEN));
    server.readAgain = vi.fn(answer);
    await press("Open");
    expect(within(card()).getByRole("alert")).toHaveTextContent(NOT_OPEN);
    expect(server.readAgain).toHaveBeenCalledOnce();
    expect(step()).toHaveAccessibleName(/^Step 1 of 3/);
    expect(consentTick()).toBeChecked();
    expect(document.body).not.toHaveTextContent("Your signature is saved.");
    cleanup();
  }
});

test("a draft wording is said here, and what they typed stays", async () => {
  const draft =
    "The wording to agree to before signing is still a draft. Ask the office for paper.";
  render(page());
  await fillIn();
  vi.mocked(server.sign).mockRejectedValueOnce(refusal(draft));
  await press(SIGN);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    `${NOTHING}${draft}`,
  );
  expect(step()).toHaveAccessibleName(/^Step 3 of 3/);
  expect(signature()).toBe("Sam Example");
});

test("new wording while it is being signed: a yes counts, a no waits", async () => {
  const answer = later();
  server.sign = answer.call;
  const { rerender } = render(page());
  await fillIn();
  const signThenReword = async (version: string) => {
    await press(SIGN);
    await vi.waitFor(() =>
      expect(answer.call).toHaveBeenCalledTimes(Number(version) - 1),
    );
    server.consent = { version, wording: "New words.", sha256: version };
    rerender(page());
    expect(step()).toHaveAccessibleName(/^Step 1 of 3/);
  };
  await signThenReword("2");
  await answer.no(refusal("Type your name."));
  expect(step()).toHaveAccessibleName(/^Step 1 of 3/);

  await userEvent.click(consentTick());
  await press("Continue");
  await press("Review");
  await signThenReword("3");
  await answer.yes({ signedAt: SIGNED_AT });
  expect(step()).toHaveAccessibleName("Signed");
});

test("without a connection it says that what they typed is kept, until it is signed", async () => {
  const { rerender } = render(page());
  await userEvent.click(consentTick());
  await press("Continue");
  await userEvent.type(nameBox(), "Dana");
  const online = vi.spyOn(navigator, "onLine", "get");
  const goOffline = () => {
    online.mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("offline")));
  };
  goOffline();
  expect(
    screen.getByText("You're offline. What you typed stays here."),
  ).toHaveRole("status");
  expect(nameBox()).toHaveValue("Dana");

  rerender(page(SIGNED));
  expect(screen.getByText("You're offline.")).toHaveRole("status");
  cleanup();

  // Also right after signing, while the list still has it open.
  online.mockReturnValue(true);
  render(page());
  await fillIn();
  await press(SIGN);
  expect(step()).toHaveAccessibleName("Signed");
  goOffline();
  expect(screen.getByText("You're offline.")).toHaveRole("status");
});

test("nothing typed goes into the browser's storage", async () => {
  const store = vi.spyOn(Storage.prototype, "setItem");
  render(page());
  await fillIn();
  await pressSign();
  expect(step()).toHaveAccessibleName("Signed");
  expect(store).not.toHaveBeenCalled();
  expect(document.cookie).toBe("");
});

const CLOSED = "You can't sign this here now.";
const NOT_HERE =
  "You didn't sign it here, and nothing you filled in for signing was saved.";
const CLOSED_WORDS = `${CLOSED}${NOT_HERE}`;

/** The page inside the screen that takes it away when the paper stops fitting. */
function showTask(first?: Fields) {
  const screenFor = () => (
    <RequiredTask
      token="the-token"
      id={"a" as Task["assignmentId"]}
      back={{ label: "Back", to: { name: "tasks" }, onOpen: goBack }}
      closesTasks={false}
      onOpen={onOpen}
    />
  );
  server.tasks = [task(first)];
  const { rerender } = render(screenFor());
  return (fields?: Fields) => {
    server.tasks = [task(fields)];
    rerender(screenFor());
  };
}

test("a paper that stops fitting with all typed is not signed", async () => {
  const change = showTask();
  await fillIn();
  change({ misfit: "wrongWorkType" });
  expectFocusOn(CLOSED_WORDS);
  expect(screen.queryByRole("button")).toBeNull();
  expect(server.confirm).not.toHaveBeenCalled();
  expect(server.sign).not.toHaveBeenCalled();

  change();
  expect(step()).toHaveAccessibleName(/^Step 1 of 3/);
  expect(consentTick()).not.toBeChecked();
  expect(card()).not.toHaveTextContent("sent you");
});

test("a paper that closes during the password check is never sent", async () => {
  const digest = vi.spyOn(crypto.subtle, "digest");
  const answer = later();
  server.confirm = answer.call;
  const change = showTask();
  await fillIn();
  await press(SIGN);
  change({ misfit: "wrongWorkType" });
  await answer.yes({ ok: true });
  // The statement's fingerprint would come before the call.
  await fingerprintMade(digest);
  expect(server.sign).not.toHaveBeenCalled();
  expectFocusOn(CLOSED_WORDS);
});

test("an answer that comes after the paper closed changes nothing", async () => {
  const answer = later();
  server.sign = answer.call;
  const change = showTask();
  await fillIn();
  await press(SIGN);
  await vi.waitFor(() => expect(answer.call).toHaveBeenCalled());
  change({ misfit: "wrongWorkType" });
  await answer.no(refusal("This document isn't meant for your work type."));
  expectFocusOn(CLOSED_WORDS);
  expect(screen.queryByRole("alert")).toBeNull();
  change();
  expect(step()).toHaveAccessibleName(/^Step 1 of 3/);
});

test("a paper that was signed first stays signed", async () => {
  const change = showTask();
  await fillIn();
  await pressSign();
  // A signed task has no misfit, whatever their work type is now.
  change({ state: "done", closedAt: SIGNED_AT });
  expect(step()).toHaveAccessibleName("Signed");
  expect(screen.queryByText(CLOSED)).toBeNull();
});

const copyCard = () => screen.getByRole("region", { name: "Your signed copy" });

test("a signed paper offers its copy, and asks for it only on a press", async () => {
  render(page(SIGNED));
  expect(copyCard()).toBeVisible();
  expect(server.copy).not.toHaveBeenCalled();
  expect(
    screen.getByText(
      "On a shared computer, close your copy, delete any download and sign out when you are done.",
    ),
  ).toBeVisible();

  await press("Open");
  expect(server.copy).toHaveBeenCalledExactlyOnceWith({
    token: "the-token",
    assignmentId: "a",
  });
  expect(tab.location.href).toBe("blob:1");
  await press("Download");
  expect(saved).toEqual([`${COPY.fileName} from blob:2`]);
  expect(server.open).not.toHaveBeenCalled();
});

test("a copy that isn't made yet can be asked for again", async () => {
  server.copy = vi.fn(async () => ({ state: "making" }));
  render(page(SIGNED));
  await press("Open");
  expect(tab.close).toHaveBeenCalled();
  expect(within(copyCard()).getByRole("status")).toHaveTextContent(
    "Your copy is being made.You don't have to wait. Look again in a few minutes.",
  );
  expect(screen.queryByRole("alert")).toBeNull();

  vi.mocked(server.copy).mockResolvedValueOnce(COPY);
  await press("Download");
  expect(saved).toEqual([`${COPY.fileName} from blob:1`]);
  expect(copyCard()).not.toHaveTextContent("being made");
});

test("a copy that doesn't come never puts the signature in doubt", async () => {
  server.copy = vi.fn(async () => {
    throw new Error("down");
  });
  render(page(SIGNED));
  const help = "Your signature is saved. Try again, or ask HR for a copy.";
  await press("Open");
  expect(screen.getByRole("alert")).toHaveTextContent(
    `Your copy didn't open.${help}`,
  );
  await press("Download");
  expect(screen.getByRole("alert")).toHaveTextContent(
    `Your copy didn't download.${help}`,
  );

  vi.mocked(server.copy).mockRejectedValueOnce(
    refusal("There is no signed copy for you to open."),
  );
  await press("Open");
  expect(screen.getByRole("alert")).toHaveTextContent(
    /^There is no signed copy for you to open.$/,
  );
});

test("after signing, the next task is one press away, if there is one", async () => {
  const next: View = { name: "task", id: "b" as Task["assignmentId"] };
  const { rerender } = render(page({}, next));
  expect(screen.queryByRole("link", { name: "Next task" })).toBeNull();
  await fillIn();
  await pressSign();
  await userEvent.click(screen.getByRole("link", { name: "Next task" }));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(next);

  rerender(page(SIGNED));
  expect(screen.queryByRole("link", { name: "Next task" })).toBeNull();
  await userEvent.click(
    screen.getByRole("link", { name: "Your required tasks" }),
  );
  expect(goBack).toHaveBeenCalledOnce();
});

test("only a signed paper has a copy", () => {
  render(page({ state: "waived", closedAt: SIGNED_AT }));
  expect(screen.queryByRole("region", { name: "Your signed copy" })).toBeNull();
});

test("a wrong name can be put right in the profile, unless they are locked", async () => {
  const link = () =>
    screen.queryByRole("link", { name: "My name is wrong, fix my profile" });
  const { rerender } = render(page());
  await userEvent.click(consentTick());
  await press("Continue");
  await userEvent.click(link() as HTMLElement);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith({ name: "profile" });

  server.locked = true;
  rerender(page());
  expect(nameBox()).toBeVisible();
  expect(link()).toBeNull();
});

test("a paper of the kind sign has a page, one of the kind acknowledge not yet", () => {
  showTask();
  expect(card()).toBeVisible();
  expect(consentTick()).not.toBeChecked();
  cleanup();

  // The server opens and signs only the kind `sign`.
  showTask({ kind: "acknowledge" });
  expect(
    screen.getByText(
      "This task can't be opened here yet. Need help? Ask the office.",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("region", { name: "Document" })).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

test("another task opens fresh, with nothing ticked in the one before", async () => {
  const [a, b] = ["a", "b"].map((id) => id as Task["assignmentId"]);
  server.tasks = [task(), { ...task(), assignmentId: b }];
  const screenFor = (id = a) => (
    <RequiredTask
      token="the-token"
      id={id as Task["assignmentId"]}
      back={{ label: "Back", to: { name: "tasks" }, onOpen: goBack }}
      closesTasks={false}
      onOpen={onOpen}
    />
  );
  const { rerender } = render(screenFor());
  await fillIn();
  rerender(screenFor(b));
  expect(step()).toHaveAccessibleName(/^Step 1 of 3/);
  expect(consentTick()).not.toBeChecked();
  expect(card()).not.toHaveTextContent("sent you");
});

const WONT = "I don't want to sign";
const TELL = "Tell the office";
const KNOWS = "You told the office you don't want to sign.";
const anythingElse = () =>
  screen.getByRole("textbox", { name: "Anything you want to add (optional)" });
const TOLD = {
  sent: [{ kind: "wontSign" as const, at: SIGNED_AT, handled: false }],
};

test("tells the office with the keyboard only, and can still be signed", async () => {
  const { rerender, unmount } = render(page());
  button(WONT).focus();
  expect(button(WONT)).toHaveAttribute("aria-expanded", "false");
  await userEvent.keyboard("{Enter}");
  expect(button(WONT)).toHaveAttribute("aria-expanded", "true");
  expect(server.tell).not.toHaveBeenCalled();
  await userEvent.tab();
  expect(anythingElse()).toHaveFocus();
  await userEvent.keyboard("  Not before I talk to you. ");
  await userEvent.tab();
  expect(button(TELL)).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await drawn();
  expect(server.tell).toHaveBeenCalledExactlyOnceWith({
    token: "the-token",
    assignmentId: "a",
    kind: "wontSign",
    text: "Not before I talk to you.",
  });

  rerender(page(TOLD));
  expectFocusOn(KNOWS);
  // The focus says it already, so no status message repeats it.
  expect(screen.getAllByText(KNOWS)).toHaveLength(1);
  expect(document.activeElement).toHaveTextContent(
    "on Dec 2, 2026 at 12:14 PM, Central time. This task stays open until you sign it or the office decides.",
  );
  expect(screen.queryByRole("button", { name: WONT })).toBeNull();
  await userEvent.click(consentTick());
  await press("Continue");
  expect(step()).toHaveAccessibleName("Step 2 of 3: Read and add your name");
  expect(step()).toHaveFocus();
  expect(screen.getByText(KNOWS)).toBeVisible();

  // After a reload too, and then nothing takes the focus.
  unmount();
  render(page(TOLD));
  expect(screen.getByText(KNOWS)).toBeVisible();
  expect(document.body).toHaveFocus();
});

test("needs no words to tell the office, and sends once for a double press", async () => {
  let answer = (_: unknown) => {};
  server.tell = vi.fn(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  render(page());
  await press(WONT);
  await userEvent.dblClick(button(TELL));
  expect(server.tell).toHaveBeenCalledExactlyOnceWith({
    token: "the-token",
    assignmentId: "a",
    kind: "wontSign",
    text: undefined,
  });
  await act(async () => answer(null));
});

test("what they typed for the office stays after a refusal and on another step", async () => {
  render(page());
  await press(WONT);
  await userEvent.type(anythingElse(), "Call me");
  vi.mocked(server.tell).mockRejectedValueOnce(
    new ConvexError("Keep the message to 500 characters or fewer."),
  );
  await press(TELL);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Keep the message to 500 characters or fewer.",
  );
  vi.mocked(server.tell).mockRejectedValueOnce(new Error("lost"));
  await press(TELL);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "We didn't get an answer. Check the connection, then try again.",
  );
  await userEvent.click(consentTick());
  await press("Continue");
  expect(anythingElse()).toHaveValue("Call me");
  await press(TELL);
  expect(server.tell).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("alert")).toBeNull();
});

/** An answer of the server that comes when the test says so. */
const late = () => {
  let answer = (_: unknown) => {};
  const call = vi.fn(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  return { call, answer: (value: unknown) => act(async () => answer(value)) };
};

test("an answer that comes while they type their password leaves it alone, and is read out", async () => {
  const telling = late();
  server.tell = telling.call;
  const { rerender } = render(page());
  await press(WONT);
  await userEvent.click(button(TELL));
  await fillIn({ password: "made" });
  rerender(page(TOLD));
  await telling.answer(null);
  expect(screen.getAllByText(KNOWS)[0]).toBeVisible();
  expect(screen.getByText(KNOWS, { selector: "[role=status]" })).toBeVisible();
  expect(passwordBox()).toHaveFocus();
  await userEvent.keyboard("-up");
  expect(passwordBox()).toHaveValue("made-up");
});

test("says it only once when the note takes the focus, also in React's strict mode", async () => {
  const strict = (fields?: Fields) => <StrictMode>{page(fields)}</StrictMode>;
  const { rerender } = render(strict());
  await press(WONT);
  await userEvent.click(button(TELL));
  rerender(strict(TOLD));
  expectFocusOn(KNOWS);
  expect(screen.getAllByText(KNOWS)).toHaveLength(1);
});

test("tells the office nothing while their signature is on its way", async () => {
  const signing = late();
  server.sign = signing.call;
  render(page());
  await fillIn();
  await press(WONT);
  await userEvent.type(anythingElse(), "Wait");
  await userEvent.click(button(SIGN));
  await vi.waitFor(() => expect(signing.call).toHaveBeenCalled());
  await userEvent.click(button(TELL));
  expect(button(TELL)).toHaveAttribute("aria-disabled", "true");
  expect(server.tell).not.toHaveBeenCalled();
  await signing.answer({ signedAt: SIGNED_AT });
  await drawn();
  expect(document.body).toHaveTextContent("Your signature is saved.");
});

test("can sign while what they told the office is still on its way", async () => {
  const telling = late();
  server.tell = telling.call;
  render(page());
  await press(WONT);
  await userEvent.click(button(TELL));
  await fillIn();
  await pressSign();
  expect(server.sign).toHaveBeenCalledTimes(1);
  expect(document.body).toHaveTextContent("Your signature is saved.");
  await telling.answer(null);
});

test("a paper signed earlier says what the signature meant", () => {
  const change = showTask({ act: "received", ...SIGNED });
  expect(step()).toHaveAccessibleName("Received");
  change({ act: "agreed", ...SIGNED });
  expect(step()).toHaveAccessibleName("Signed");
});
