import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LIVE_URL } from "./load-sign-paper.mjs";
import { withdrawSignPaper } from "./withdraw-sign-paper.mjs";

const LOCAL_KEY = "tsws-local|made-up";
const SHA256 = "a".repeat(64);
const ACCEPTED = { result: "accepted", openTasks: 3, signatures: 0 };

/** A real server on this computer: what it got, and what it answers. */
let calls: { url?: string; authorization?: string; body: string }[];
let answer: (response: ServerResponse) => void;
let server: Server;
let site: string;

const says = (value: unknown) => (response: ServerResponse) => {
  response.end(JSON.stringify({ status: "success", value, logLines: [] }));
};

beforeEach(async () => {
  calls = [];
  answer = says(ACCEPTED);
  server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { authorization } = request.headers;
    calls.push({ url: request.url, authorization, body });
    answer(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level);
  }
});
afterEach(async () => {
  // Nothing is written, whatever happens.
  for (const level of ["log", "info", "warn", "error"] as const) {
    expect(console[level]).not.toHaveBeenCalled();
  }
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
});

type Paper = Parameters<typeof withdrawSignPaper>[0];
const withdraw = (change: Partial<Paper> = {}) =>
  withdrawSignPaper({
    ...{ site, key: LOCAL_KEY, sha256: SHA256, typedName: "Test Person" },
    ...change,
  });

test.each([{ version: "madeupversion" }, {}])(
  "sends the answers once, with the key as the site's own: %j",
  async (version) => {
    expect(await withdraw(version)).toEqual(ACCEPTED);
    expect(calls).toHaveLength(1);
    const [{ url, authorization, body } = { body: "" }] = calls;
    expect(url).toBe("/api/mutation");
    expect(authorization).toBe(`Convex ${LOCAL_KEY}`);
    expect(JSON.parse(body)).toEqual({
      path: "paperWithdrawing:withdrawPaper",
      format: "convex_encoded_json",
      args: [{ sha256: SHA256, typedName: "Test Person", ...version }],
    });
  },
);

test("a refusal is passed on", async () => {
  answer = says({ result: "refused" });
  expect(await withdraw()).toEqual({ result: "refused" });
});

test.each<[string, (response: ServerResponse) => void]>([
  ["the connection ends", (response) => response.destroy()],
  ["the key is refused", (response) => response.writeHead(401).end("made-up")],
  ["the server fails", (response) => response.writeHead(500).end("made-up")],
  ["no answer", says(null)],
  ["only the word", says("accepted")],
  ["a number is missing", says({ result: "accepted", openTasks: 3 })],
  ["a number that can't be", says({ ...ACCEPTED, signatures: -1 })],
])("no clear answer, and no second try: %s", async (_, reply) => {
  answer = reply;
  expect(await withdraw()).toEqual({ result: "unclear" });
  expect(calls).toHaveLength(1);
});

test("a redirect isn't followed", async () => {
  answer = (response) => {
    response.writeHead(307, { location: `${site}/other` }).end();
  };
  expect(await withdraw()).toEqual({ result: "unclear" });
  expect(calls.map(({ url }) => url)).toEqual(["/api/mutation"]);
});

test.each([
  ["live address, local key", { site: LIVE_URL }],
  ["another site", { site: "https://made-up-animal-1.convex.cloud" }],
  ["another site's key", { key: "prod:made-up-animal-1|made-up" }],
])("refused, with nothing sent: %s", async (_, change) => {
  const fetched = vi.spyOn(globalThis, "fetch");
  await expect(withdraw(change)).rejects.toThrow(
    /^Unknown site, or not its key\.$/,
  );
  expect(fetched).not.toHaveBeenCalled();
});
