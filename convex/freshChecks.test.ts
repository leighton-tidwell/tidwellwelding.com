import { type FunctionReference, getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import * as invoicePdfAction from "./invoicePdfAction";
import * as packingSlipPdfAction from "./packingSlipPdfAction";
import { argsOf, person, setup, type T } from "./testing.setup";

/** What actions, routes and pages ask the database, and in which way. */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const LINE = {
  qty: 2,
  unit: "ea" as const,
  description: "Guard rail section",
  rateCents: 45000,
  taxable: false,
};

/** Runs an action with the real database functions. */
function runner(t: T) {
  const said = new Map<string, unknown>();
  const ctx = {
    runQuery: async (
      asked: FunctionReference<"query", "internal">,
      args: object,
    ) => {
      const key = JSON.stringify([getFunctionName(asked), args]);
      if (!said.has(key)) said.set(key, await t.query(asked, args));
      return said.get(key);
    },
    runMutation: (asked: Parameters<T["mutation"]>[0], args: object) =>
      t.mutation(asked, args),
  };
  return (action: unknown, args: object) => {
    const { _handler } = action as {
      _handler: (ctx: object, args: object) => Promise<ArrayBuffer>;
    };
    return _handler(ctx, args);
  };
}

test.each([
  ["invoice", invoicePdfAction.generate],
  ["quote", invoicePdfAction.generateQuote],
  ["slip", packingSlipPdfAction.generate],
] as const)(
  "a PDF (%s) needs a session that counts, each time",
  async (paper, action) => {
    const t = setup();
    const { token } = await person(t, "owner");
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "company", name: "Example Grocers" },
    });
    const jobId = await t.mutation(api.jobs.create, {
      token,
      customerId,
      title: "Dock rail",
    });
    const quote = await t.mutation(api.shopQuotes.create, { token, jobId });
    await t.mutation(api.shopQuotes.update, {
      token,
      id: quote,
      lineItems: [LINE],
    });
    const invoice = await t.mutation(api.invoices.createFromQuote, {
      token,
      quoteId: quote,
    });
    const slip = await t.mutation(api.packingSlips.create, {
      token,
      for: { jobId },
    });
    const run = runner(t);
    const make = () =>
      run(action, { token, id: { quote, invoice, slip }[paper] });

    const pdf = await make();
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    const session = await t.run((ctx) =>
      ctx.db.query("adminSessions").unique(),
    );
    vi.setSystemTime((session?.expiresAt ?? 0) + 1);
    await expect(make()).rejects.toThrow("Not signed in.");
  },
);

const sources = Object.entries(
  import.meta.glob<string>(
    [
      "./**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
      "../src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
      "!./_generated/**",
    ],
    { query: "?raw", import: "default", eager: true },
  ),
).filter(([file]) => !/\.(test|setup)\.[^/]+$/.test(file));

/** The queries that code asks once, without following them: in an action, a
 * route or a page. Empty names are asked in a way this can't read. */
const askedOnce = sources.flatMap(([file, source]) => {
  const code = source.replace(/^import\b[^;]*;/gm, "");
  const calls = code.matchAll(
    /\b(?:(?:runQuery|fetchQuery|preloadQuery)\b|query(?=\(\s*(?:api|internal)\b))(?:\(\s*(?:api|internal)\.([\w.]+))?/g,
  );
  return [...calls].map(([, name = ""]) => ({ file, name }));
});

test("the queries that actions, routes and pages ask, and which of them take a token", async () => {
  const names = askedOnce.map(({ file, name }) => `${file} ${name}`);
  // A query that checks a staff session doesn't belong here: make it a mutation.
  expect([...new Set(names)].sort()).toEqual([
    "../src/app/admin/resources/session/route.ts people.signedIn",
    "../src/app/admin/set-password/page.tsx auth.checkSetupToken",
    "../src/app/admin/signed-now.ts onboarding.mine",
    "./chat.ts chat.getThreadContext",
    "./chat.ts sessions.isVerified",
    "./estimate.ts settings.getLaborRate",
    "./market.ts market.getLatestSnapshot",
    "./quotes.ts estimate.latestDraftForSession",
    "./quotes.ts sessions.isVerified",
    "./quotes.ts uploads.allFree",
    "./quotes.ts uploads.fileMeta",
    "./signedCopyPdf.ts signedCopies.load",
  ]);

  const modules = import.meta.glob<
    Record<string, Parameters<typeof argsOf>[0]>
  >(["./*.ts", "!./*.test.ts"]);
  const withToken = new Set<string>();
  for (const { name } of askedOnce) {
    const [file, fn = ""] = name.split(".");
    const made = (await modules[`./${file}.ts`]?.())?.[fn];
    if (!made) throw new Error(`No function ${name}`);
    if (/"token"/.test(argsOf(made))) withToken.add(name);
  }
  // `signedIn` is for the cookie, which only says who asks. `checkSetupToken`
  // only picks the page to show, and `onboarding.mine` runs in the browser.
  expect([...withToken].sort()).toEqual([
    "auth.checkSetupToken",
    "onboarding.mine",
    "people.signedIn",
  ]);
});
