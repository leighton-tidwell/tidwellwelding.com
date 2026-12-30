import { expect, test } from "vitest";
import { readExport, sameSha256, sha256 } from "./contents.mts";
import { exportEntries, PDF, zipOf } from "./made-up.ts";
import { readZip, writeZip } from "./zip.mts";

/** What Convex 1.52.0 exported from an empty local database. */
const EMPTY_EXPORT = `
UEsDBBQACAgIAAAAAAAAAAAA//////////8JABQAUkVBRE1FLm1kAQAQAAAAAAAAAAAAAAAAAAAA
AABUkMtKBDEQRff5iituHNDu/SBuHAZ0oYKC4CCSSapJnHSqSVXP4+8l3fhaVS3qHs6tc7xSctwT
lHHiseCW856OkGwHCayg48BFz4x5CVHwdveELiaC46w2ZoH9PeUOGghqt4kEMf8DehoSn3rK2hiz
YjfWVdBxAVkX5hRsIaQoSh5WkGImqdj758cHxGyup6uPbHu6af03pPkUzmnyksaYNRd4UhuTgPOk
1HHprcJmj8CH2nUUgtZGP/aHqAF5ONZqVTj2tfilcYHcDjwqNhXl2cn7RVAdZNlWB2nmQONp33qr
dmuF2jl9NX+vnccCXIyVHcbpO5tVFMfFz7Rl2/7hOO77MUc9LRrzBQAA//8DAFBLBwhJ1jgN////
//////9QSwMEFAAICAgAAAAAAAAAAAD//////////xcAFABfdGFibGVzL2RvY3VtZW50cy5qc29u
bAEAEAAAAAAAAAAAAAAAAAAAAAAAAwBQSwcIAAAAAP//////////UEsDBBQACAgIAAAAAAAAAAAA
//////////8YABQAX3N0b3JhZ2UvZG9jdW1lbnRzLmpzb25sAQAQAAAAAAAAAAAAAAAAAAAAAAAD
AFBLBwgAAAAA//////////9QSwECPwMUAAgICAAAAAAASdY4Df//////////CQAcAAAAAAAAAAAA
pAH/////UkVBRE1FLm1kAQAYAKQBAAAAAAAAEAEAAAAAAAAAAAAAAAAAAFBLAQI/AxQACAgIAAAA
AAAAAAAA//////////8XABwAAAAAAAAAAACkAf////9fdGFibGVzL2RvY3VtZW50cy5qc29ubAEA
GAAAAAAAAAAAAAIAAAAAAAAAWwEAAAAAAABQSwECPwMUAAgICAAAAAAAAAAAAP//////////GAAc
AAAAAAAAAAAApAH/////X3N0b3JhZ2UvZG9jdW1lbnRzLmpzb25sAQAYAAAAAAAAAAAAAgAAAAAA
AAC2AQAAAAAAAFBLBgYsAAAAAAAAAD8DLgAAAAAAAAAAAAMAAAAAAAAAAwAAAAAAAAAWAQAAAAAA
ABICAAAAAAAAUEsGBwAAAAAoAwAAAAAAAAEAAABQSwUGAAAAAAMAAwAWAQAAEgIAAAAA`;

test("reads an export that Convex itself made", () => {
  const zip = Buffer.from(EMPTY_EXPORT, "base64");
  expect([...readZip(zip).keys()].sort()).toEqual([
    "README.md",
    "_storage/documents.jsonl",
    "_tables/documents.jsonl",
  ]);
  const { tables, files } = readExport(zip);
  expect([...tables]).toEqual([["_storage", []]]);
  expect(files.size).toBe(0);
});

test("reads every table and file, also of components", () => {
  const { tables, files } = readExport(zipOf(exportEntries()));
  const counts = [...tables].map(([name, rows]) => [name, rows.length]);
  expect(Object.fromEntries(counts)).toEqual({
    _storage: 1,
    jobs: 2,
    "_components/agent/_storage": 0,
    "_components/agent/threads": 1,
  });
  expect([...files.keys()]).toEqual(["_storage/file1"]);
  expect(files.get("_storage/file1")).toEqual({
    bytes: PDF,
    sha256: sha256(PDF),
  });
});

const file = { _id: "file1", size: PDF.length };
test.each([
  ["a table without its rows", "jobs/documents.jsonl", undefined],
  ["a table that isn't listed", "people/documents.jsonl", []],
  ["a list of tables is missing", "_tables/documents.jsonl", undefined],
  ["a file without its row", "_storage/file2.pdf", PDF],
  ["a row without its file", "_storage/file1.pdf", undefined],
  ["other bytes of the same size", "_storage/file1.pdf", "%PDF made UP"],
  [
    "another size than in its row",
    "_storage/documents.jsonl",
    [{ ...file, size: 1, sha256: sha256(PDF) }],
  ],
  ["no SHA-256 in its row", "_storage/documents.jsonl", [file]],
  ["the same ID twice", "jobs/documents.jsonl", [{ _id: "a" }, { _id: "a" }]],
  ["a row without an ID", "jobs/documents.jsonl", [{}]],
  ["something unknown", "jobs/other.txt", "?"],
])("refuses an export with %s", (_what, name, content) => {
  const entries = exportEntries();
  if (content === undefined) delete entries[name];
  else entries[name] = content;
  expect(() => readExport(zipOf(entries))).toThrow();
});

test("refuses a ZIP that is cut off or damaged anywhere in a file", () => {
  const zip = zipOf(exportEntries());
  for (const length of [
    0,
    10,
    zip.length - 30,
    zip.length - 2,
    zip.length - 1,
  ]) {
    expect(() => readZip(zip.subarray(0, length))).toThrow();
  }
  expect(() => readZip(Buffer.concat([zip, Buffer.alloc(1)]))).toThrow();
  const damaged = Buffer.from(zip);
  damaged[45]! ^= 1; // In the packed bytes of README.md.
  expect(() => readZip(damaged)).toThrow();
});

test("a ZIP may hold more files than the older count of 65,535", () => {
  const names = Array.from({ length: 65_536 }, (_, i) => `_storage/${i}`);
  const files = new Map(names.map((name) => [name, Buffer.alloc(0)]));
  expect([...readZip(writeZip(files)).keys()]).toEqual(names);
});

test("a stored SHA-256 counts only as hex or base64 of the same bytes", () => {
  const hex = sha256(PDF);
  const base64 = Buffer.from(hex, "hex").toString("base64");
  expect(sameSha256(hex, hex)).toBe(true);
  expect(sameSha256(base64, hex)).toBe(true);
  for (const other of [
    "",
    "undefined",
    base64.replace("=", ""),
    `${base64}=`,
    ` ${hex}`,
    hex.slice(1),
    sha256(Buffer.from("other")),
  ]) {
    expect(sameSha256(other, hex)).toBe(false);
  }
});
