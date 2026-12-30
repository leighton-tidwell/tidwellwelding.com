import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as papers from "../../convex/lib/signPapers";
import {
  isKeyFor,
  LIVE_URL,
  loadSignPaper,
  MAX_PAPER_BYTES,
} from "./load-sign-paper.mjs";

const LIVE_KEY = "prod:resilient-mockingbird-325|made-up";
const LOCAL_KEY = "tsws-local|made-up";
const FILE = new TextEncoder().encode("a made-up paper");
const sha256Of = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** A real server on this computer: what it got, and what it answers. */
let calls: { url?: string; authorization?: string; body: string }[];
let answer: (response: ServerResponse) => void;
let server: Server;
let site: string;
let folder: string;
let written: string[];

const says = (value: unknown) => (response: ServerResponse) => {
  response.end(JSON.stringify({ status: "success", value, logLines: [] }));
};

beforeEach(async () => {
  calls = [];
  answer = says("accepted");
  server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { authorization } = request.headers;
    calls.push({ url: request.url, authorization, body });
    answer(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  folder = await mkdtemp(path.join(tmpdir(), "load-paper-"));
  written = [];
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...words) => {
      written.push(words.join(" "));
    });
  }
});
afterEach(async () => {
  // Nothing is written, whatever happens.
  expect(written).toEqual([]);
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await rm(folder, { recursive: true });
});

/** A file in the test's own folder. */
async function saved(name: string, bytes: Uint8Array) {
  const file = path.join(folder, name);
  await writeFile(file, bytes);
  return file;
}
type Paper = Parameters<typeof loadSignPaper>[0];
const load = (change: Partial<Paper> = {}) =>
  loadSignPaper({
    site,
    key: LOCAL_KEY,
    path: path.join(folder, "paper"),
    sha256: sha256Of(FILE),
    typedName: "Test Person",
    storeLostFileAgain: false,
    ...change,
  });
/** The size of the one file that was sent. */
function sentBytes() {
  expect(calls).toHaveLength(1);
  const { file } = JSON.parse(calls[0]?.body ?? "").args[0];
  return Buffer.from(file.$bytes, "base64").byteLength;
}

test("the address and the limit are the ones the job has", () => {
  expect(LIVE_URL).toBe(papers.LIVE_URL);
  expect(MAX_PAPER_BYTES).toBe(papers.MAX_PAPER_BYTES);
});

describe("a site and its key", () => {
  test("the live site and a local one go with their own key", () => {
    expect(isKeyFor(LIVE_URL, LIVE_KEY)).toBe(true);
    expect(isKeyFor("http://127.0.0.1:3210", LOCAL_KEY)).toBe(true);
    expect(isKeyFor("http://localhost:3210", LOCAL_KEY)).toBe(true);
  });

  test.each([
    ["live address, local key", LIVE_URL, LOCAL_KEY],
    ["local address, live key", "http://127.0.0.1:3210", LIVE_KEY],
    ["another site's key", LIVE_URL, "prod:made-up-animal-1|made-up"],
    ["a development key", LIVE_URL, "dev:resilient-mockingbird-325|made-up"],
    ["a preview key", LIVE_URL, "preview:resilient-mockingbird-325|made-up"],
    ["no secret", LIVE_URL, "prod:resilient-mockingbird-325|"],
    ["no line in between", LIVE_URL, "prod:resilient-mockingbird-325"],
    ["two lines in between", LIVE_URL, `${LIVE_KEY}|more`],
    ["a line break in the key", LIVE_URL, `${LIVE_KEY}\nmore`],
    ["an empty key", LIVE_URL, ""],
    ["another site", "https://made-up-animal-1.convex.cloud", LIVE_KEY],
    ["another site, its name missing", "https://example.com", "undefined|x"],
    ["the live address without https", LIVE_URL.replace("s:", ":"), LIVE_KEY],
    ["a longer live address", `${LIVE_URL}.example.com`, LIVE_KEY],
    ["a path after it", `${LIVE_URL}/`, LIVE_KEY],
    ["a local address with a path", "http://127.0.0.1:3210/x", LOCAL_KEY],
    ["a name before another host", "http://localhost:1@example.com", LOCAL_KEY],
    ["a local-looking host", "http://localhost.example.com:80", LOCAL_KEY],
    ["no port", "http://127.0.0.1", LOCAL_KEY],
    ["a line break after it", "http://127.0.0.1:3210\n", LOCAL_KEY],
  ])("refused, with nothing sent: %s", async (_, address, key) => {
    const fetched = vi.spyOn(globalThis, "fetch");
    expect(isKeyFor(address, key)).toBe(false);
    await expect(load({ site: address, key })).rejects.toThrow(
      /^Unknown site, or not its key\.$/,
    );
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("the call", () => {
  beforeEach(() => saved("paper", FILE));

  test.each([true, false])(
    "sends the file and the answers once, with the key as the site's own: store again %s",
    async (storeLostFileAgain) => {
      expect(await load({ storeLostFileAgain })).toBe("accepted");
      expect(calls).toHaveLength(1);
      const [{ url, authorization, body } = { body: "" }] = calls;
      expect(url).toBe("/api/mutation");
      expect(authorization).toBe(`Convex ${LOCAL_KEY}`);
      expect(JSON.parse(body)).toEqual({
        path: "paperLoading:loadPaper",
        format: "convex_encoded_json",
        args: [
          {
            file: { $bytes: Buffer.from(FILE).toString("base64") },
            sha256: sha256Of(FILE),
            typedName: "Test Person",
            storeLostFileAgain,
          },
        ],
      });
    },
  );

  test("a refusal is passed on", async () => {
    answer = says("refused");
    expect(await load()).toBe("refused");
  });

  test.each<[string, (response: ServerResponse) => void]>([
    ["the connection ends", (response) => response.destroy()],
    [
      "the key is refused",
      (response) => response.writeHead(401).end("made-up"),
    ],
    ["the server fails", (response) => response.writeHead(500).end("made-up")],
    [
      "the job ends with an error",
      (response) =>
        response.end(
          JSON.stringify({
            status: "error",
            errorMessage: "made-up",
            logLines: ["made-up"],
          }),
        ),
    ],
    ["another answer", says("stored")],
    ["no answer", says(null)],
    ["not JSON", (response) => response.end("made-up")],
  ])("no clear answer, and no second try: %s", async (_, reply) => {
    answer = reply;
    expect(await load()).toBe("unclear");
    expect(calls).toHaveLength(1);
  });

  test("a redirect isn't followed", async () => {
    answer = (response) => {
      response.writeHead(307, { location: `${site}/other` }).end();
    };
    expect(await load()).toBe("unclear");
    expect(calls.map(({ url }) => url)).toEqual(["/api/mutation"]);
  });
});

describe("the wrong file is never sent, but the try is", () => {
  test("another file", async () => {
    await saved("paper", new TextEncoder().encode("another paper"));
    await load();
    expect(sentBytes()).toBe(0);
  });

  test("no file", async () => {
    await load();
    expect(sentBytes()).toBe(0);
  });

  test("a folder", async () => {
    await mkdir(path.join(folder, "paper"));
    await load();
    expect(sentBytes()).toBe(0);
  });

  test("a link to the right file", async () => {
    await symlink(await saved("real", FILE), path.join(folder, "paper"));
    await load();
    expect(sentBytes()).toBe(0);
  });

  test("one of exactly 4 MiB is sent, one byte more isn't even read", async () => {
    const file = await saved("paper", FILE);
    const handle = await open(file);
    const reads = vi.spyOn(Object.getPrototypeOf(handle), "read");
    await handle.close();

    const most = new Uint8Array(4_194_304).fill(1);
    await saved("paper", most);
    await load({ sha256: sha256Of(most) });
    expect(sentBytes()).toBe(4_194_304);
    expect(reads).toHaveBeenCalled();

    calls = [];
    reads.mockClear();
    const more = new Uint8Array(4_194_305).fill(1);
    await saved("paper", more);
    await load({ sha256: sha256Of(more) });
    expect(sentBytes()).toBe(0);
    expect(reads).not.toHaveBeenCalled();
  });
});
