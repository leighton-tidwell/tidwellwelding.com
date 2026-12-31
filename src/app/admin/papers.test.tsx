import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FunctionReference, FunctionReturnType } from "convex/server";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { api } from "../../../convex/_generated/api";
import AdminConsole from "./admin-console";
import { startSession } from "./unsaved-changes";

type Row = FunctionReturnType<typeof api.paperState.list>[number];
type Paper = NonNullable<FunctionReturnType<typeof api.paperState.document>>;
type Holder = NonNullable<Paper["holder"]>;

const server = vi.hoisted(() => ({
  /** By function name. An error is thrown, and nothing means it is loading. */
  reads: {} as Record<string, unknown>,
  asked: [] as unknown[],
}));

vi.mock("convex/react", () => {
  return {
    useQuery: (fn: FunctionReference<"query">, args: unknown) => {
      const name = getFunctionName(fn);
      server.asked.push([name, args]);
      const read = server.reads[name];
      if (read instanceof Error) throw read;
      return read;
    },
    useAction: () => async () => null,
    useMutation: () => async () => null,
    useConvexConnectionState: () => ({ inflightMutations: 0 }),
  };
});

/** Noon in the shop, some days into 2027. */
const day = (n: number) => Date.UTC(2027, 0, n, 18);
const row = (fields: Partial<Row> = {}): Row => ({
  taskId: "paper-1" as Row["taskId"],
  title: "Example paper",
  editionLabel: "1.0",
  editionDate: Date.UTC(2027, 0, 2),
  act: "agreed",
  publishedAt: day(5),
  active: true,
  holder: null,
  ...fields,
});
const paper = (fields: Partial<Paper> = {}): Paper => ({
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
  signingOn: true,
  runsSigning: "yes",
  change: "stop",
  mayGive: false,
  holder: null,
  ...fields,
});
/** As an account that doesn't run signing gets it. */
const holder = (fields: Partial<Holder> = {}): Holder => ({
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
const run = (fields: Partial<Holder> = {}) =>
  holder({ email: "pat@example.com", mayClose: true, ...fields });
const signed = (fields: Partial<Holder> = {}) =>
  holder({ state: "signed", signedAt: day(7), copy: "ready", ...fields });
const as = (...permissions: string[]) => {
  server.reads["people:me"] = {
    ...{ id: "me", name: "Sam Example", role: "admin", permissions },
  };
};
const show = (search: string) => {
  window.history.replaceState(null, "", `/admin${search}`);
  return render(<AdminConsole />);
};
const list = (...rows: Row[]) => {
  server.reads["paperState:list"] = rows;
  show("?screen=papers");
};
const page = (fields: Partial<Paper> | null = {}) => {
  server.reads["paperState:document"] = fields && paper(fields);
  show("?screen=paper&id=paper-1");
};
const words = (at: Element | null | undefined) =>
  at?.textContent?.replace(/\s+/g, " ").trim();
const main = () => words(screen.getByRole("main"));
const heading = () => words(screen.getByRole("heading", { level: 1 }));
const notes = () => [...document.querySelectorAll(".ob-note")].map(words);
const link = (name: string | RegExp) =>
  within(screen.getByRole("main")).getByRole("link", { name });
/** With the keyboard: clicks in jsdom all land on one spot, where the console
 * drops a quick second one. */
const enter = async (at: HTMLElement) => {
  act(() => at.focus());
  await userEvent.keyboard("{Enter}");
};

beforeEach(() => {
  server.reads = {
    "people:list": [],
    "onboarding:tasks": [],
    "settings:getProposalDefaults": {
      daysToPay: 30,
      terms: {
        ...{ progress: "", suspend: "", changes: "", acceptance: "" },
        ...{ exclusions: "", other: "" },
      },
    },
  };
  server.asked = [];
  as("users.read", "onboarding.manage", "settings.shop");
  window.sessionStorage.setItem("tsws_admin_session", "the-token");
});

afterEach(() => {
  cleanup();
  startSession();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("the ways in", () => {
  test.each([
    ["?screen=task-list", "Tasks and documents"],
    ["?screen=settings", "Settings"],
  ])("from %s, and back there, also after a document", async (from, name) => {
    server.reads["paperState:list"] = [row()];
    server.reads["paperState:document"] = paper();
    show(from);
    await enter(link(/^Documents for signing/));
    expect(heading()).toBe("Documents for signing");
    await enter(link(/^Example paper/));
    expect(heading()).toBe("Example paper");
    await enter(link("Documents for signing"));
    await waitFor(() => expect(heading()).toBe("Documents for signing"));
    await enter(link(name));
    await waitFor(() => expect(heading()).toBe(name));
  });

  test("a typed address leads back to the tasks", () => {
    list();
    expect(heading()).toBe("Documents for signing");
    expect(link("Tasks and documents")).toBeTruthy();
  });

  test("they open without People, and the tasks still don't", () => {
    as("onboarding.manage", "settings.shop");
    list();
    expect(heading()).toBe("Documents for signing");
    cleanup();
    show("?screen=task-list");
    expect(heading()).not.toBe("Tasks and documents");
  });

  test("without the permission there is no way in, and nothing is asked for", () => {
    show("?screen=settings");
    expect(screen.getByText("Documents for signing")).toBeTruthy();
    cleanup();
    as("users.read", "settings.shop");
    show("?screen=settings");
    expect(heading()).toBe("Settings");
    expect(screen.queryByText("Documents for signing")).toBeNull();
    for (const search of ["?screen=papers", "?screen=paper&id=paper-1"]) {
      cleanup();
      show(search);
      expect(heading()).not.toMatch(/Documents for signing|can't be shown/);
    }
    expect(JSON.stringify(server.asked)).not.toContain("paperState:");
  });
});

describe("the list", () => {
  test("each document with who has it", () => {
    const pat = { name: "Pat Example" };
    list(
      row({ title: "New" }),
      row({ title: "Open", holder: { ...pat, state: "toDo" } }),
      row({ title: "Agreed", holder: { ...pat, state: "signed" } }),
      row({
        ...{ title: "Received", act: "received" },
        holder: { ...pat, state: "signed" },
      }),
      row({ title: "Closed", holder: { ...pat, state: "closed" } }),
      row({
        ...{ title: "Stopped", active: false },
        holder: { ...pat, state: "toDo" },
      }),
      row({ title: "Never used", active: false }),
    );
    const made = "Edition 1.0, Jan 2, 2027 · Published Jan 5, 2027";
    const rows = [...document.querySelectorAll("main .admin-row")].map(words);
    expect(rows).toEqual([
      `New${made}`,
      `Open${made}Pat Example: To do`,
      `Agreed${made}Pat Example: Agreed and signed here`,
      `Received${made}Pat Example: Received here`,
      `Closed${made}Pat Example: Closed`,
      `Stopped${made}No longer in use · Pat Example: To do`,
      `Never used${made}No longer in use`,
    ]);
  });

  test("says when nothing is published, but not while it loads", () => {
    show("?screen=papers");
    expect(heading()).toBe("Documents for signing");
    expect(main()).not.toContain("Nothing is published yet");
    cleanup();
    list();
    expect(main()).toContain("Nothing is published yet");
  });
});

describe("one document", () => {
  test("says what it is and who published it", () => {
    page();
    expect(main()).toContain(
      "Edition 1.0, Jan 2, 2027 · Published Jan 5, 2027 by Robin Example",
    );
    expect(notes()).toEqual(["Published. Nobody has it yet."]);
    expect(main()).toContain("Who can get itContractors only");
    expect(main()).toContain("I agree to the example.");
  });

  test("an unknown one can't be shown", () => {
    page(null);
    expect(heading()).toBe("This document can't be shown");
  });

  const now = day(8);
  const stop = { active: false, stopped: { by: "Robin Example", at: day(8) } };
  const gone = "Nobody can get it or sign it any more.";
  const old = "It can't be given to anyone new. Nothing was deleted.";
  test.each<[string, Partial<Paper>, string]>([
    [
      "withdrawn, never given",
      { withdrawnAt: now },
      `${gone} Nobody ever had it.`,
    ],
    [
      "withdrawn, signed",
      { withdrawnAt: now, holder: signed() },
      `${gone} The signed copy stays.`,
    ],
    [
      "withdrawn, open, for the two accounts",
      { withdrawnAt: now, holder: run() },
      "Nobody can sign it any more. Pat Example still has an open task. Close it, so that it doesn't wait for them.",
    ],
    [
      "withdrawn, open, for others",
      { withdrawnAt: now, holder: holder() },
      "Nobody can sign it any more. Pat Example still has an open task.",
    ],
    [
      "signing off, for the two accounts",
      { signingOn: false, holder: run() },
      "Signing is offPat Example can't sign it now. You can still close the task.",
    ],
    [
      "signing off, for others",
      { signingOn: false, holder: holder() },
      "Signing is offPat Example can't sign it now.",
    ],
    [
      "not in use, open, for the two accounts",
      { ...stop, holder: run() },
      `Stopped by Robin Example, Jan 8, 2027.${old} Pat Example can still sign it. To stop that, close the task.`,
    ],
    [
      "not in use, open, for others",
      { ...stop, holder: holder() },
      `${old} Pat Example can still sign it. To stop that, ask the owner.`,
    ],
    [
      "not in use, open, signing off",
      { ...stop, signingOn: false, holder: holder() },
      old,
    ],
    [
      "not in use, signed",
      { ...stop, holder: signed() },
      `${old} Signed copies stay and still open.`,
    ],
    [
      "not in use, by an account that is gone",
      { active: false, stopped: { by: null, at: day(8) } },
      `Stopped by someone, Jan 8, 2027.${old}`,
    ],
  ])("%s", (_, fields, note) => {
    page(fields);
    // What is wrong with the document or its person is said last, or alone.
    expect(notes().at(-1)?.slice(-note.length)).toBe(note);
  });
});
