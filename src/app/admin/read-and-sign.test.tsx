import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { View } from "./links";
import { ReadAndSign } from "./read-and-sign";
import type { Task } from "./required-tasks";

const WORDING =
  "I agree to sign this here. My typed name counts. Paper costs me nothing.";

const server = vi.hoisted(() => ({
  consent: undefined as unknown,
  open: undefined as unknown as (asked: unknown) => Promise<unknown>,
  copy: undefined as unknown as (asked: unknown) => Promise<unknown>,
  /** What the page gets when it reads the tasks again itself. */
  readAgain: undefined as unknown as () => Promise<unknown>,
  on: undefined as boolean | undefined,
  name: null as string | null,
  locked: false,
}));

vi.mock("convex/react", () => {
  const answers = (fn: FunctionReference<"query" | "action">) =>
    ({
      "signing:currentConsent": server.consent,
      "signing:isOn": server.on,
      "people:me": {
        name: server.name,
        email: "sam@example.com",
        locked: server.locked,
      },
      "papers:open": server.open,
      "papers:openSigned": server.copy,
    })[getFunctionName(fn)];
  return {
    useQuery: (fn: FunctionReference<"query">, args: unknown) =>
      args === "skip" ? undefined : answers(fn),
    useAction: answers,
    useConvex: () => ({ url: "https://made-up.convex.cloud" }),
  };
});

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = () => server.readAgain();
  },
}));

type Fields = Partial<
  Pick<Task, "kind" | "state" | "closedAt" | "closedBy" | "misfit">
>;
const task = (fields: Fields = {}): Task => ({
  assignmentId: "a" as Task["assignmentId"],
  kind: "sign",
  title: "Pay: how / when",
  state: "open",
  givenAt: Date.UTC(2026, 11, 1, 18),
  closedAt: null,
  closedBy: null,
  misfit: null,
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
const PAPER = "Prefer paper or don't want to sign? Ask the owner.";

/** The tab that a press on Open gets, and the files saved. */
let tab: { closed: boolean; close: () => void; location: { href: string } };
let saved: string[];
let addresses: string[];

beforeEach(() => {
  server.consent = { version: "1", wording: WORDING, sha256: "wording-1" };
  paper.releasedAt = Date.now();
  server.open = vi.fn(async () => paper);
  server.readAgain = vi.fn(async () => ({ tasks: [task()] }));
  server.on = true;
  server.copy = vi.fn(async () => COPY);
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
    "This task was closed while you had it open.You didn't sign it here, and what you typed wasn't saved.";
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
const NOTHING = "Not signed. Nothing was recorded.";
const refusal = (words: string) => new ConvexError(words);

/** From step 1 to step 3. */
async function fillIn() {
  await userEvent.click(consentTick());
  await press("Continue");
  await press("Download");
  await userEvent.click(statementTick());
  await userEvent.type(nameBox(), "Sam Example");
  await press("Review");
  expect(step()).toHaveAccessibleName("Step 3 of 3: Check it, then sign");
  expect(step()).toHaveFocus();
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

  await press("Step 2");
  expect(step()).toHaveAccessibleName(/^Step 2 of 3/);
  expect(statementTick()).toBeChecked();
  expect(nameBox()).toHaveValue("  Sam  Example ");
});

test.each([
  ["sign", true],
  // The server only says whether signing is on for a paper to sign.
  ["acknowledge", undefined],
] as const)(
  "a paper that only has to be received never says agree: %s",
  async (kind, on) => {
    server.on = on;
    server.open = vi.fn(async () => ({
      ...paper,
      act: "received",
      statement: "I received this.",
    }));
    const { rerender } = render(page({ kind }));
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
    expect(step()).toHaveAccessibleName(/^Step 3 of 3/);
    rerender(page({ kind, ...SIGNED }));
    expect(step()).toHaveAccessibleName("Received");
  },
);

test("a changed document has to be opened and ticked again", async () => {
  render(page());
  await fillIn();
  vi.mocked(server.open).mockResolvedValueOnce({ ...paper, sha256: "paper-2" });
  await press("Download");
  expect(step()).toHaveAccessibleName(/^Step 2 of 3/);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The document has changed. Read it and tick it again.",
  );
  expect(statementTick()).not.toBeChecked();
  expect(nameBox()).toHaveValue("Sam Example");
  await userEvent.click(statementTick());
  expect(screen.queryByRole("alert")).toBeNull();
  await press("Review");
  expect(step()).toHaveAccessibleName(/^Step 3 of 3/);
});

/** The task as another tab, or a try whose answer got lost, left it. */
const signedMeanwhile = async () => ({ tasks: [task(SIGNED)] });
const NOT_OPEN = "That task is not open for you.";
const SAVED = /Your signature is saved\.On .*2.* at 12:14 PM, Central time\./;

test("a paper signed in another tab is shown as signed when it is opened", async () => {
  render(page());
  vi.mocked(server.open).mockRejectedValueOnce(refusal(NOT_OPEN));
  server.readAgain = vi.fn(signedMeanwhile);
  await press("Open");
  await screen.findByRole("heading", { name: "Signed" });
  expect(document.body).toHaveTextContent(SAVED);
  expect(tab.close).toHaveBeenCalled();
});

const PAUSED = "Signing here is paused.";
const PAY = "Pay you have earned doesn't depend on this.";

test("paused on arrival: says so at once, and the paper can still be read", async () => {
  server.on = undefined;
  const { rerender } = render(page());
  expect(card()).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(document.body).not.toHaveTextContent(PAUSED);

  server.on = false;
  rerender(page());
  expect(screen.getByText(PAUSED)).toBeVisible();
  expect(screen.getByText(PAPER)).toBeVisible();
  expect(screen.getByText(PAY)).toBeVisible();
  // They did nothing yet, so there is nothing to say about it.
  expect(document.body).not.toHaveTextContent(NOTHING);
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  await press("Download");
  expect(saved).toHaveLength(1);
  await userEvent.click(
    screen.getByRole("link", { name: "Your required tasks" }),
  );
  expect(goBack).toHaveBeenCalledOnce();

  server.on = true;
  rerender(page());
  expect(step()).toHaveAccessibleName(/^Step 1 of 3/);
  expect(step()).toHaveFocus();
});

test("paused in the middle, and turned on again: what they typed is still there", async () => {
  const { rerender } = render(page());
  await fillIn();
  server.on = false;
  rerender(page());
  expectFocusOn(`${PAUSED}${NOTHING}`);
  expect(screen.getByText(PAPER)).toBeVisible();
  expect(screen.getByText(PAY)).toBeVisible();

  server.on = true;
  rerender(page());
  expect(document.body).not.toHaveTextContent(PAUSED);
  expect(step()).toHaveAccessibleName(/^Step 3 of 3/);
  expect(step()).toHaveFocus();
  await press("Step 2");
  expect(statementTick()).toBeChecked();
  expect(nameBox()).toHaveValue("Sam Example");
});

test("a signed paper stays signed while signing is paused", () => {
  server.on = false;
  const { unmount } = render(page());
  expect(document.body).toHaveTextContent(PAUSED);
  unmount();

  render(page(SIGNED));
  expect(step()).toHaveAccessibleName("Signed");
  expect(document.body).not.toHaveTextContent(PAUSED);
});

const copyCard = () => screen.getByRole("region", { name: "Your signed copy" });

test("a signed paper offers its copy, and asks for it only on a press", async () => {
  render(page(SIGNED));
  expect(copyCard()).toBeVisible();
  expect(server.copy).not.toHaveBeenCalled();
  expect(
    screen.getByText("On a shared computer, sign out when you are done."),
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
  rerender(page(SIGNED, next));
  expect(step()).toHaveAccessibleName("Signed");
  expect(step()).toHaveFocus();
  expect(document.body).toHaveTextContent(
    /Your signature is saved\.On .*2.* at 12:14 PM, Central time\./,
  );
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

test("a paper to sign for as received opens here too", () => {
  render(page({ kind: "acknowledge", ...SIGNED }));
  expect(step()).toHaveAccessibleName("Received");
});
