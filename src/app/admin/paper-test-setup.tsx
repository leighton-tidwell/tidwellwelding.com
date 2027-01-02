/** What the tests of the document pages share. Import it before anything that reads
 * from the server: it puts a made-up one in its place. */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference, FunctionReturnType } from "convex/server";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import type { Role } from "../../../convex/lib/permissions";
import AdminConsole from "./admin-console";
import { startSession } from "./unsaved-changes";

export type Row = FunctionReturnType<typeof api.paperState.list>[number];
export type Paper = NonNullable<
  FunctionReturnType<typeof api.paperState.document>
>;
export type Draft = FunctionReturnType<typeof api.paperLook.loaded>[number];
export type Holder = NonNullable<Paper["holder"]>;
export type Each = Paper["holders"][number];

const server = vi.hoisted(() => ({
  /** By function name. An error is thrown, and nothing means it is loading. */
  reads: {} as Record<string, unknown>,
  /** What it did answer. An open page keeps it until it asks again. */
  sent: {} as Record<string, unknown>,
  /** Whether an open page isn't told of a change, as when only the time moves on. */
  keeps: false,
  asked: [] as unknown[],
  runs: [] as [string, unknown][],
  run: async (_name: string): Promise<unknown> => null,
}));

export { server };

vi.mock("convex/react", () => {
  const runs = new Map<string, (args: unknown) => Promise<unknown>>();
  const run = (fn: FunctionReference<"mutation">) => {
    const name = getFunctionName(fn);
    // The same one every time, as the real one is.
    const known =
      runs.get(name) ??
      (async (args: unknown) => {
        server.runs.push([name, args]);
        return server.run(name);
      });
    runs.set(name, known);
    return known;
  };
  const read = (fn: FunctionReference<"query">, args: unknown) => {
    const name = getFunctionName(fn);
    server.asked.push([name, args]);
    const answer = server.reads[name];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const watch = (fn: FunctionReference<"query">, args: unknown) => {
    const name = getFunctionName(fn);
    if (args === "skip") {
      delete server.sent[name];
      return undefined;
    }
    if (server.sent[name] !== undefined) {
      server.asked.push([name, args]);
      return server.sent[name];
    }
    const answer = read(fn, args);
    if (server.keeps) server.sent[name] = answer;
    return answer;
  };
  const convex = {
    query: async (fn: FunctionReference<"query">, args: unknown) =>
      read(fn, args),
  };
  return {
    useQuery: watch,
    useConvex: () => convex,
    useAction: run,
    useMutation: run,
    useConvexConnectionState: () => ({ inflightMutations: 0 }),
  };
});

/** Noon in the shop, some days into 2027. */
export const day = (n: number) => Date.UTC(2027, 0, n, 18);
export const row = (fields: Partial<Row> = {}): Row => ({
  taskId: "paper-1" as Row["taskId"],
  title: "Example paper",
  editionLabel: "1.0",
  editionDate: Date.UTC(2027, 0, 2),
  act: "agreed",
  publishedAt: day(5),
  active: true,
  withdrawn: false,
  holder: fields.holders?.[0] ?? null,
  holders: fields.holder ? [fields.holder] : [],
  ...fields,
});
/** With one person as `holder`, or several as `holders`. */
export const paper = (fields: Partial<Paper> = {}): Paper => ({
  taskId: "paper-1" as Paper["taskId"],
  title: "Example paper",
  editionLabel: "1.0",
  editionDate: Date.UTC(2027, 0, 2),
  pages: 2,
  audience: "contractor",
  act: "agreed",
  statement: "I agree to the example.",
  published: { by: "Robin Example", at: day(5) },
  sha256: null,
  active: true,
  stopped: null,
  withdrawnAt: null,
  runsSigning: "yes",
  change: fields.withdrawnAt
    ? null
    : fields.active === false
      ? "bringBack"
      : "stop",
  mayGive: !fields.holder && !fields.holders,
  mayGiveAnyone: true,
  holder: fields.holders?.[0] ?? null,
  holders: fields.holder ? [each(fields.holder, fields)] : [],
  ...fields,
});
/** Who is looking: an account that runs signing, or another one, such as HR's. */
export const signs = (runsSigning: boolean, role: Role = "owner") => {
  server.reads["people:me"] = {
    ...{ id: "me", name: "Sam Example", role, runsSigning },
    permissions: ["users.read", "onboarding.manage"],
  };
};
export const SHA = "a".repeat(64);
/** One that waits to be published. */
export const draft = (fields: Partial<Draft> = {}): Draft => ({
  sha256: SHA,
  wordsSha256: "b".repeat(64),
  pages: 2,
  words: {
    ...{ title: "Example paper", editionLabel: "1.0" },
    ...{ editionDate: "2027-01-02", act: "agreed" },
    ...{ statement: "I agree to the example.", audience: "contractor" },
  },
  loadedAt: day(3),
  ...fields,
});
/** One person with what the account may do for them. */
export const each = (
  person: Holder,
  { mayGive = false, mayReadOpenings }: Partial<Each> = {},
): Each => ({
  ...person,
  mayGive,
  ...(mayReadOpenings && { mayReadOpenings }),
});
/** As an account that doesn't run signing gets it. */
export const holder = (fields: Partial<Holder> = {}): Holder => ({
  assignmentId: "assignment-1" as Holder["assignmentId"],
  name: "Pat Example",
  state: "toDo",
  givenAt: day(6),
  closed: null,
  signedAt: null,
  problem: null,
  copy: null,
  ...fields,
});
/** As one of the two accounts that do. */
export const run = (fields: Partial<Holder> = {}) =>
  holder({ email: "pat@example.com", mayClose: true, ...fields });
export const signed = (fields: Partial<Holder> = {}) =>
  holder({ state: "signed", signedAt: day(7), copy: "ready", ...fields });
export const refused = (
  earlier: boolean,
  said: "refused" | "wontSign" = "wontSign",
) => ({
  refused: { said, earlier, at: day(7) },
});

type Person = FunctionReturnType<typeof api.paperGiving.people>[number];
/** Somebody who can get it, or has it already. */
export const person = (
  name: string,
  email: string,
  had: Person["had"] = null,
): Person => ({ userId: email as Person["userId"], name, email, had });

export const as = (...permissions: string[]) => {
  server.reads["people:me"] = {
    ...{ id: "me", name: "Sam Example", role: "admin", permissions },
  };
};
export const show = (search: string) => {
  window.history.replaceState(null, "", `/admin${search}`);
  return render(<AdminConsole />);
};
/** What the server says by itself, on the page that is open. */
export const nowIs = (
  view: ReturnType<typeof show>,
  reads: Record<string, unknown>,
) => {
  server.reads = { ...server.reads, ...reads };
  act(() => view.rerender(<AdminConsole />));
};
export const list = (...rows: Row[]) => {
  server.reads["paperState:list"] = rows;
  show("?screen=papers");
};
export const page = (fields: Partial<Paper> | null = {}) => {
  server.reads["paperState:document"] = fields && paper(fields);
  return show("?screen=paper&id=paper-1");
};
export const waiting = (...drafts: Draft[]) => {
  server.reads["paperLook:loaded"] = drafts;
  return show(`?screen=paper&id=${SHA}`);
};
export const words = (at: Element | null | undefined) =>
  at?.textContent?.replace(/\s+/g, " ").trim();
export const main = () => words(screen.getByRole("main"));
export const heading = () => words(screen.getByRole("heading", { level: 1 }));
export const notes = () =>
  [...document.querySelectorAll(".ob-note")].map(words);
export const link = (name: string | RegExp) =>
  within(screen.getByRole("main")).getByRole("link", { name });
/** With the keyboard: clicks in jsdom all land on one spot, where the console
 * drops a quick second one. */
export const enter = async (at: HTMLElement) => {
  act(() => at.focus());
  await userEvent.keyboard("{Enter}");
};

export const tab = {
  opener: {} as unknown,
  location: { href: "" },
  close: vi.fn(),
};
export const blobs: Blob[] = [];
/** Its words have another print than in `draft`, to see which one is sent. */
export const files = () => ({
  ...draft({ wordsSha256: "e".repeat(64) }),
  sampleSha256: "d".repeat(64),
  ...{ file: new ArrayBuffer(4), sample: new ArrayBuffer(9) },
});
export const button = (name: RegExp) => screen.findByRole("button", { name });
export const press = async (name: RegExp) => enter(await button(name));
/** The browser's Back, which also works while a question is open. */
export const goBack = () =>
  act(async () => {
    const moved = new Promise((resolve) =>
      window.addEventListener("popstate", resolve, { once: true }),
    );
    window.history.back();
    await moved;
  });
export const looked = ["paperLook:check", { token: "the-token", sha256: SHA }];
export const box = () => screen.getByRole("dialog");
export const field = () =>
  within(box()).getByLabelText<HTMLInputElement>(/password/);
export const alerts = () => screen.queryAllByRole("alert").map(words);

/** Both files are there, and a tab for one opens. */
export const openTabs = () => {
  blobs.length = 0;
  Object.assign(tab, { opener: window, location: { href: "" } });
  tab.close = vi.fn();
  vi.spyOn(window, "open").mockReturnValue(tab as never);
  URL.createObjectURL = (blob) => `blob:${blobs.push(blob as Blob)}`;
  URL.revokeObjectURL = () => {};
  server.run = async () => files();
};

beforeEach(() => {
  server.reads = {
    "paperGiving:people": [
      person("Alex Example", "alex@example.com"),
      person("Sam Example", "sam.one@example.com"),
      person("Sam Example", "sam.two@example.com"),
    ],
    "people:list": [],
    "onboarding:tasks": [],
    "signedCopyOpens:list": { rows: [], more: false },
    "signedCopyOpens:foundWrong": null,
    "paperLook:loaded": [],
    "paperPublishing:canPublish": { state: "open" },
    "settings:getProposalDefaults": {
      daysToPay: 30,
      terms: {
        ...{ progress: "", suspend: "", changes: "", acceptance: "" },
        ...{ exclusions: "", other: "" },
      },
    },
  };
  Object.assign(server, { sent: {}, keeps: false });
  server.asked = [];
  server.runs = [];
  server.run = async () => null;
  as("users.read", "onboarding.manage", "settings.shop");
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
});

afterEach(() => {
  cleanup();
  startSession();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});
