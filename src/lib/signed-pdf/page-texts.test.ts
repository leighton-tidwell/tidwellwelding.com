import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FIRST_DAY,
  FIRST_TIME,
  fingerprint,
  isPageTime,
  isRecordId,
  LAST_TIME,
  type PageTexts,
  pageRows,
  pageTexts,
  RECORD_ID_STAND_IN,
  SIGNED_AT_STAND_IN,
  type SignatureFacts,
  timeText,
} from "./page-texts";
import { facts } from "./sample-facts";

const print = (change: Partial<SignatureFacts> = {}) =>
  fingerprint(pageTexts({ ...facts, ...change }));
const textOf = (name: string, change: Partial<SignatureFacts>) =>
  pageTexts({ ...facts, ...change }).fields.find((f) => f.name === name)?.text;

describe("pageTexts", () => {
  it("gives every text with its name, always in the same order", () => {
    const names = (texts: PageTexts) => texts.fields.map(({ name }) => name);
    const all = names(pageTexts(facts));
    expect(all).toEqual([
      "recordId",
      "title",
      "editionLabel",
      "editionDate",
      "sha256",
      "act",
      "statement",
      "consentWording",
      "consentVersion",
      "typedName",
      "accountName",
      "accountEmail",
      "releasedAt",
      "passwordCheckedAt",
      "signedAt",
      "replacedRecordId",
      "replacedSignedAt",
    ]);
    const turned = Object.fromEntries(Object.entries(facts).reverse());
    expect(names(pageTexts(turned as SignatureFacts))).toEqual(all);
    const first = pageTexts({ ...facts, replaces: undefined });
    expect(names(first)).toEqual(all.slice(0, -2));
  });

  it("keeps the record ID out of the rows", () => {
    const { recordId, lines } = pageRows(pageTexts(facts));
    expect(recordId).toBe(facts.recordId);
    expect(lines.map(({ label }) => label)).not.toContain("Record ID");
    expect(lines).toHaveLength(16);
  });

  it.each([undefined, "", "  "])("prints %j as no name", (accountName) => {
    expect(textOf("accountName", { accountName })).toBe("no name");
  });

  it.each(["statement", "consentWording"] as const)(
    "drops only the empty lines at the end of the %s",
    (name) => {
      for (const end of ["\n", "\r\n\r\n", "\n  \n\n"]) {
        const text = `One.\n\nTwo. ${end}`;
        expect(textOf(name, { [name]: text })).toBe("One.\n\nTwo. ");
      }
    },
  );

  it("prints the document's date as its UTC day", () => {
    for (const time of ["00:00:00.000", "23:59:59.999"]) {
      const editionDate = Date.parse(`2026-01-15T${time}Z`);
      expect(textOf("editionDate", { editionDate })).toBe("January 15, 2026");
    }
    expect(textOf("editionDate", { editionDate: FIRST_DAY })).toBe(
      "January 1, 1900",
    );
  });

  it.each(["", "a".repeat(65), "sample 1", "sample1\n", "sampl\u00e9", "a;b"])(
    "refuses %j as a record ID",
    (recordId) => {
      expect(isRecordId(recordId)).toBe(false);
      expect(() => pageTexts({ ...facts, recordId })).toThrow(
        /^recordId: not a valid ID$/,
      );
      const replaces = { recordId, signedAt: facts.releasedAt };
      expect(() => pageTexts({ ...facts, replaces })).toThrow(
        /^replacedRecordId: not a valid ID$/,
      );
    },
  );

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    facts.releasedAt + 0.5,
    FIRST_TIME - 1,
    LAST_TIME + 1,
  ])("refuses %d as a time", (ms) => {
    expect(isPageTime(ms)).toBe(false);
    expect(() => timeText(ms)).toThrow(/^not a valid time$/);
    for (const name of ["releasedAt", "passwordCheckedAt", "signedAt"]) {
      expect(() => pageTexts({ ...facts, [name]: ms })).toThrow(
        new RegExp(`^${name}: not a valid time$`),
      );
    }
    const replaces = { recordId: facts.recordId, signedAt: ms };
    expect(() => pageTexts({ ...facts, replaces })).toThrow(
      /^replacedSignedAt: not a valid time$/,
    );
  });

  it("takes times from 2007 in Central time to 2100 in UTC", () => {
    const first = Date.parse("2007-01-01T06:00:00.000Z");
    const last = Date.parse("2100-12-31T23:59:59.999Z");
    const taken = [first - 1, first, last, last + 1].map(isPageTime);
    expect(taken).toEqual([false, true, true, false]);
  });

  it("refuses an act it has no text for", () => {
    for (const act of ["declined", "Agreed", "", "toString"]) {
      expect(() => pageTexts({ ...facts, act: act as "agreed" })).toThrow(
        /^act: not a valid act$/,
      );
    }
    expect(textOf("act", { act: "received" })).toBe("Received");
    expect(textOf("act", { act: "agreed" })).toBe("Agreed");
  });

  it("refuses a SHA-256 that isn't 64 lower-case hex digits", () => {
    const hash = facts.sha256;
    for (const sha256 of [
      "",
      hash.slice(1),
      `${hash}a`,
      `${hash}\n`,
      hash.toUpperCase(),
      `g${hash.slice(1)}`,
    ]) {
      expect(() => pageTexts({ ...facts, sha256 })).toThrow(
        /^sha256: not a valid hash$/,
      );
    }
  });

  it("refuses a document's date outside its range", () => {
    for (const editionDate of [FIRST_DAY - 1, LAST_TIME + 1, Number.NaN]) {
      expect(() => pageTexts({ ...facts, editionDate })).toThrow(
        /^editionDate: not a valid day$/,
      );
    }
  });

  it("takes the stand-ins, which are never real values", () => {
    const signedAt = SIGNED_AT_STAND_IN;
    const recordId = RECORD_ID_STAND_IN;
    expect(textOf("signedAt", { signedAt })).toBe(signedAt);
    expect(textOf("recordId", { recordId })).toBe(recordId);
    expect(isRecordId(recordId)).toBe(false);
    const replaces = { recordId, signedAt: facts.releasedAt };
    expect(() => pageTexts({ ...facts, replaces })).toThrow("not a valid ID");
  });
});

describe("fingerprint", () => {
  it("changes with every field but the record's own ID and time", async () => {
    const older = { recordId: "sample-2", signedAt: facts.releasedAt };
    const changes: Partial<SignatureFacts>[] = [
      {},
      { title: "Sample papers" },
      { editionLabel: "1.1" },
      { editionDate: Date.UTC(2026, 0, 3) },
      { sha256: "ac".repeat(32) },
      { act: "received" },
      { statement: "I have read the sample!" },
      { consentWording: "Sample wording" },
      { consentVersion: "sample-2" },
      { typedName: "robin Sample" },
      { accountName: "Robin B. Sample" },
      { accountName: undefined },
      { accountEmail: "robin@example.org" },
      { releasedAt: facts.releasedAt + 1000 },
      { passwordCheckedAt: facts.passwordCheckedAt + 1000 },
      { replaces: older },
      { replaces: { ...older, recordId: "sample-3" } },
      { replaces: { ...older, signedAt: older.signedAt + 1000 } },
      { replaces: undefined },
      // Names that read like the lines left out.
      { typedName: "January 15, 2026, 6:02:00 PM UTC" },
      { typedName: "January 15, 2026, 6:03:00 PM UTC" },
      { typedName: "Record ID: sample-1" },
      { typedName: "Record ID: sample-2" },
      { typedName: "signedAt" },
      { typedName: "recordId" },
    ];
    const prints = await Promise.all(changes.map(print));
    expect(new Set(prints).size).toBe(changes.length);
  });

  it("stays the same with another record ID or time of signing", async () => {
    const same = await print();
    expect(await print({ recordId: "sample-9" })).toBe(same);
    expect(await print({ recordId: RECORD_ID_STAND_IN })).toBe(same);
    expect(await print({ signedAt: FIRST_TIME })).toBe(same);
    expect(await print({ signedAt: SIGNED_AT_STAND_IN })).toBe(same);
  });

  it("changes with the layout version, and any name or label", async () => {
    const texts = pageTexts(facts);
    const prints = [
      await fingerprint(texts),
      await fingerprint({ ...texts, layoutVersion: texts.layoutVersion + 1 }),
    ];
    for (const [i, field] of texts.fields.entries()) {
      const label = { ...field, label: `${field.label}.` };
      const name = { ...field, name: `${field.name}2` as typeof field.name };
      for (const changed of [label, name]) {
        const fields = texts.fields.with(i, changed);
        prints.push(await fingerprint({ ...texts, fields }));
      }
    }
    expect(new Set(prints).size).toBe(2 + 2 * texts.fields.length);
  });

  it("changes when text moves from one field to the next", async () => {
    const texts = pageTexts(facts);
    const prints = [await fingerprint(texts)];
    for (const [i, field] of texts.fields.entries()) {
      const next = texts.fields[i + 1];
      if (!next) break;
      const fields = texts.fields
        .with(i, { ...field, text: field.text.slice(0, -1) })
        .with(i + 1, { ...next, text: field.text.slice(-1) + next.text });
      prints.push(await fingerprint({ ...texts, fields }));
    }
    expect(new Set(prints).size).toBe(texts.fields.length);
  });

  it("tells apart two broken characters that UTF-8 writes the same", async () => {
    expect(await print({ typedName: "Robin\ud800" })).not.toBe(
      await print({ typedName: "Robin\ud801" }),
    );
  });
});

describe("timeText", () => {
  const byIntl = (timeZone: string) => {
    const format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      dateStyle: "long",
      timeStyle: "long",
    });
    return (ms: number) => {
      const parts = format.formatToParts(ms);
      const part = (type: string) => parts.find((p) => p.type === type)?.value;
      return `${part("month")} ${part("day")}, ${part("year")}, ${part("hour")}:${part("minute")}:${part("second")} ${part("dayPeriod")} ${part("timeZoneName")}`;
    };
  };
  const [utc, central] = [byIntl("UTC"), byIntl("America/Chicago")];
  const expectSame = (ms: number) =>
    expect(timeText(ms)).toBe(`${utc(ms)}\n${central(ms)} (Central)`);

  /** The first instant with another zone name than `from`, as Intl has it. */
  function clockChange(from: number, to: number): number {
    const zone = (ms: number) => central(ms).slice(-3);
    expect(zone(from)).not.toBe(zone(to));
    let [before, after] = [from, to];
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (zone(middle) === zone(from)) before = middle;
      else after = middle;
    }
    return after;
  }

  it("agrees with Intl around every clock change, in every year", () => {
    for (let year = 2007; year <= 2100; year++) {
      const [winter, summer, end] = [0, 6, 11].map((month) =>
        Date.UTC(year, month, 15),
      ) as [number, number, number];
      for (const change of [
        clockChange(winter, summer),
        clockChange(summer, end),
      ]) {
        expectSame(change - 1);
        expectSame(change);
      }
    }
  });

  it("agrees with Intl in every hour of a year, and at both ends", () => {
    for (let hour = 0; hour < 366 * 24; hour++) {
      expectSame(Date.UTC(2028, 0, 1, hour, hour % 60, (hour * 7) % 60));
    }
    expectSame(FIRST_TIME);
    expectSame(LAST_TIME);
  });
});

describe("page-texts.ts", () => {
  it("loads nothing, so that a mutation can use it", () => {
    // No import of any kind, not even of a type: that is the simplest to check.
    const loads = /\bimport\b|\brequire\b|\bexport\s*(?:type\s*)?[*{]/;
    for (const code of [
      'import {\n  // It\'s "one".\n  a,\n} from "pdf-lib";',
      'import type, { a } from "pdf-lib";',
      'import "pdf-lib";',
      'export * from "./noto-sans";',
      'export { a } from "./noto-sans";',
      'const a = await import("pdf-lib");',
      'const a = require("pdf-lib");',
    ]) {
      expect(code).toMatch(loads);
    }
    const code = readFileSync("src/lib/signed-pdf/page-texts.ts", "utf8");
    expect(code).not.toMatch(loads);
  });

  it("asks the runtime for no clock, time zone or chance", () => {
    const asks =
      /Intl|toLocale|Date\.now|\bDate\(\)|performance|random|\.get(?!UTC)|\.to(?:Date|Time)?String\(\)/;
    for (const code of [
      "Date()",
      "new Date()",
      "performance.now()",
      "new Date(ms).getHours()",
      "new Date(ms).toString()",
      "new Date(ms).toTimeString()",
    ]) {
      expect(code).toMatch(asks);
    }
    const code = readFileSync("src/lib/signed-pdf/page-texts.ts", "utf8");
    expect(code).not.toMatch(asks);
  });
});
