import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { run } from "./run.mts";
import { convex, liveSource, localSource } from "./source.mts";

const env = (url: string) => ({
  NODE_ENV: "test" as const,
  CONVEX_SELF_HOSTED_URL: url,
  CONVEX_SELF_HOSTED_ADMIN_KEY: "made-up-key",
});

vi.mock("./run.mts", { spy: true }); // The real one, unless a test says so.
afterEach(() => vi.unstubAllEnvs());

test("an address on this computer is fine", () => {
  for (const url of [
    "http://localhost:3210",
    "http://127.0.0.1:3210/",
    "http://[::1]:3210",
  ]) {
    expect(localSource(env(url)).url).toBe(new URL(url).origin);
  }
});

test.each([
  "https://happy-otter-123.convex.cloud",
  "http://localhost.example.com:3210",
  "http://127.0.0.1.example.com",
  "http://127.0.0.10:3210",
  "http://localhost@example.com",
  "http://user:pass@localhost:3210",
  "http://example.com/?http://localhost:3210",
  "http://0.0.0.0:3210",
  "ftp://localhost",
  "localhost:3210",
  "not an address",
])("%s is refused as a local address", (url) => {
  expect(() => localSource(env(url))).toThrow("isn't on this computer");
});

test("a missing address or key is said, not guessed", () => {
  const { CONVEX_SELF_HOSTED_ADMIN_KEY: _, ...noKey } = env("http://localhost");
  expect(() => localSource(noKey)).toThrow("Set CONVEX_SELF_HOSTED_URL");
  expect(() => localSource(env(""))).toThrow("Set CONVEX_SELF_HOSTED_URL");
});

test("the live site is refused until January 1, 2027 (UTC)", () => {
  const first = Date.UTC(2027, 0, 1);
  const name = "happy-otter-123";
  expect(() => liveSource(name, new Date(first - 1))).toThrow("before January");
  expect(() => liveSource(name, new Date(Number.NaN))).toThrow("Refused");
  expect(liveSource(name, new Date(first))).toEqual({ live: name });
  for (const other of ["prod", "--prod", "dev:happy-otter-123", `${name} -y`]) {
    expect(() => liveSource(other, new Date(first))).toThrow("name of the");
  }
});

test("Convex's command goes only to the given database, whatever the shell or an env file says", async () => {
  const requests: { url?: string; key?: string }[] = [];
  const server = createServer((request, response) => {
    const { url, headers } = request;
    requests.push({ url, key: headers.authorization });
    response.writeHead(400).end("{}");
  });
  const others: string[] = [];
  const other = createServer((request, response) => {
    others.push(request.url ?? "");
    response.writeHead(400).end("{}");
  });
  const portOf = async (s: typeof server) => {
    await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  };
  const url = await portOf(server);
  const wrong = await portOf(other);
  const scratch = mkdtempSync(path.join(tmpdir(), "backup-test-"));
  const elsewhere = {
    CONVEX_SELF_HOSTED_URL: wrong,
    CONVEX_SELF_HOSTED_ADMIN_KEY: "other-key",
    CONVEX_DEPLOY_KEY: "prod:happy-otter-123|made-up",
    CONVEX_DEPLOYMENT: "prod:happy-otter-123",
  };
  for (const [name, value] of Object.entries(elsewhere)) {
    vi.stubEnv(name, value);
  }
  const lines = Object.entries(elsewhere).map((pair) => pair.join("="));
  writeFileSync(path.join(scratch, ".env.local"), lines.join("\n"));
  try {
    const run = convex(
      ["export", "--path", path.join(scratch, "export.zip")],
      { url, adminKey: "made-up-key" },
      scratch,
      new AbortController().signal,
    );
    await expect(run).rejects.toThrow("Convex's own command failed");
    expect(requests.map((request) => request.url)).toContainEqual(
      expect.stringContaining("/api/export/request/zip"),
    );
    for (const { key } of requests) {
      if (key) expect(key).toBe("Convex made-up-key");
    }
    expect(others).toEqual([]);
    expect(readdirSync(scratch).sort()).toEqual([".env.local", "convex"]);
  } finally {
    server.close();
    other.close();
    rmSync(scratch, { recursive: true });
  }
});

test("for the live site, Convex's command gets that name and the saved sign-in only", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "backup-test-"));
  vi.stubEnv("HOME", scratch);
  vi.stubEnv("CONVEX_DEPLOY_KEY", "prod:other-otter-456|made-up");
  vi.stubEnv("CONVEX_DEPLOYMENT", "prod:other-otter-456");
  vi.mocked(run).mockResolvedValueOnce("");
  const { signal } = new AbortController();
  await convex(["export"], { live: "happy-otter-123" }, scratch, signal);
  const [, args, options] = vi.mocked(run).mock.lastCall!;
  expect(args.slice(1)).toEqual(["export", "--deployment", "happy-otter-123"]);
  expect(options?.env?.HOME).toBe(scratch);
  expect(JSON.stringify(options?.env)).not.toContain("CONVEX_");
  rmSync(scratch, { recursive: true });
});

test("a stopped command has ended before the work after it goes on", async () => {
  const stop = new AbortController();
  const waits = `const { writeFileSync } = require("node:fs");
  const [ready, ended] = process.argv.slice(1);
  process.on("SIGTERM", () => setTimeout(() => {
    writeFileSync(ended, ""); process.exit(1);
  }, 200)); writeFileSync(ready, ""); setInterval(() => {}, 1000)`;
  const dir = mkdtempSync(path.join(tmpdir(), "backup-test-"));
  const [ready, ended] = ["ready", "ended"].map((name) => path.join(dir, name));
  const work = run(process.execPath, ["-e", waits, ready!, ended!], {
    signal: stop.signal,
  });
  const failed = expect(work).rejects.toThrow("ended with");
  await vi.waitFor(() => expect(existsSync(ready!)).toBe(true), 30_000);
  stop.abort();
  await failed;
  expect(existsSync(ended!)).toBe(true);
  rmSync(dir, { recursive: true });
});
