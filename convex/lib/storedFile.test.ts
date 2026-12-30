import { expect, test } from "vitest";
import { sameSha256, storedState } from "./storedFile";

// SHA-256 of "abc", as published with the standard.
const HEX = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const BASE64 = "ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=";

test("a SHA-256 is the same in hex and in base64", () => {
  expect(sameSha256(HEX, HEX)).toBe(true);
  expect(sameSha256(BASE64, HEX)).toBe(true);
  expect(sameSha256(HEX.toUpperCase(), HEX)).toBe(true);
});

test.each([
  ["one other digit in hex", `${HEX.slice(0, -1)}e`, HEX],
  ["one other letter in base64", BASE64.replace("u", "v"), HEX],
  ["only the start of it", HEX.slice(0, 32), HEX],
  ["nothing from storage", "", HEX],
  ["base64 without its last sign", BASE64.slice(0, -1), HEX],
  ["base64 in other capitals", BASE64.toLowerCase(), HEX],
  ["nothing in the row", BASE64, ""],
  ["nothing on either side", "", ""],
  ["the same 63 characters", HEX.slice(1), HEX.slice(1)],
  ["the same 65 characters", `${HEX}0`, `${HEX}0`],
  ["the same 64 characters, not all hex", "g".repeat(64), "g".repeat(64)],
  ["the same base64 on both sides", BASE64, BASE64],
])("%s is not the same", (_, stored, ours) => {
  expect(sameSha256(stored, ours)).toBe(false);
});

// The test backend takes only one spelling of an ID, so this storage is made up.
test("a file under another spelling of its ID is missing", async () => {
  const system = {
    normalizeId: (_: string, id: string) => id.toLowerCase(),
    get: async () => ({ size: 3, sha256: HEX }),
  };
  const ctx = { db: { system } } as unknown as Parameters<
    typeof storedState
  >[0];
  const facts = { bytes: 3, sha256: HEX };
  expect(await storedState(ctx, { key: "file1", ...facts })).toBe("fine");
  expect(await storedState(ctx, { key: "FILE1", ...facts })).toBe("missing");
});
