/** Made-up exports for the tests, laid out as Convex lays them out. */
import { createHash } from "node:crypto";
import { writeZip } from "./zip.mts";

export const PDF = Buffer.from("%PDF made up");

type Entries = Record<string, string | Buffer | object[]>;

export function exportEntries(): Entries {
  const sha256 = createHash("sha256").update(PDF).digest("base64");
  const file = { _id: "file1", sha256, size: PDF.length };
  return {
    "README.md": "made up",
    "_tables/documents.jsonl": [{ name: "jobs", id: 10001 }],
    "_storage/documents.jsonl": [file],
    "_storage/file1.pdf": PDF,
    "jobs/documents.jsonl": [
      { _id: "job1", title: "Gate for Test Person" },
      { _id: "job2" },
    ],
    "jobs/generated_schema.jsonl": '"any"\n',
    "_components/agent/_tables/documents.jsonl": [
      { name: "threads", id: 10001 },
    ],
    "_components/agent/_storage/documents.jsonl": [],
    "_components/agent/threads/documents.jsonl": [{ _id: "thread1" }],
  };
}

/** A ZIP of these entries. An array becomes one line for each item. */
export function zipOf(entries: Entries): Buffer {
  const files = Object.entries(entries).map(([name, content]) => {
    const text = Array.isArray(content)
      ? content.map((row) => `${JSON.stringify(row)}\n`).join("")
      : content;
    return [name, Buffer.from(text as string)] as const;
  });
  return writeZip(new Map(files));
}
