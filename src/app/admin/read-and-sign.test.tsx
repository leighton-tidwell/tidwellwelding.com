import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference } from "convex/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { View } from "./links";
import { ReadAndSign } from "./read-and-sign";
import type { Task } from "./required-tasks";

const server = vi.hoisted(() => ({
  copy: undefined as unknown as (asked: unknown) => Promise<unknown>,
}));

vi.mock("convex/react", () => ({
  useAction: (fn: FunctionReference<"action">) =>
    ({ "papers:openSigned": server.copy })[getFunctionName(fn)],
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
const SIGNED_AT = Date.UTC(2026, 11, 2, 18, 14);
const SIGNED = { state: "done", closedAt: SIGNED_AT } as const;
const COPY = {
  state: "ready",
  fileName: "Pay-signed-2026-12-02.pdf",
  file: new ArrayBuffer(8),
};
/** The tab that a press on Open gets, and the files saved. */
let tab: { closed: boolean; close: () => void; location: { href: string } };
let saved: string[];

beforeEach(() => {
  server.copy = vi.fn(async () => COPY);
  tab = {
    closed: false,
    close: vi.fn(() => {
      tab.closed = true;
    }),
    location: { href: "" },
  };
  vi.spyOn(window, "open").mockImplementation(() => tab as unknown as Window);
  saved = [];
  let made = 0;
  URL.createObjectURL = vi.fn(() => {
    made += 1;
    return `blob:${made}`;
  });
  URL.revokeObjectURL = vi.fn();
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

test("closed by someone else: says so, and offers only the way back", async () => {
  const closed = {
    state: "paper",
    closedAt: Date.UTC(2026, 11, 2, 18),
    closedBy: "Robin",
  } as const;
  const { rerender } = render(page());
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
    new ConvexError("There is no signed copy for you to open."),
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

test("a paper to sign for as received opens here too", () => {
  render(page({ kind: "acknowledge", ...SIGNED }));
  expect(step()).toHaveAccessibleName("Received");
});
