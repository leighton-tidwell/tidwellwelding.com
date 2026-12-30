import { expect, test } from "vitest";
import {
  hasPrivateNumber,
  refusePrivateNumbers,
  refusePrivateNumbersAndNineDigits,
} from "./lib/privateNumbers";

// Made up. The cards are the ones card companies publish for testing.
test.each([
  "123-45-6789",
  "123 45 6789",
  "123-45 6789",
  "123 - 45 - 6789",
  "123\u201345\u20136789",
  "123\u00a045\u00a06789",
  "123\u200b-45-6789",
  "\uff11\uff12\uff13-\uff14\uff15-\uff16\uff17\uff18\uff19",
  "12-3456789",
  "12\u20113456789",
  "4222222222222",
  "4111111111111111",
  "4111 1111 1111 1111",
  "4111-1111-1111-1111",
  "4111  1111 - 1111  1111",
  "3782 822463 10005",
  "6304000000000000000",
  "4111 1111 1111 1111 123",
  "2026 4111 1111 1111 1111",
  "2026-12-24 4111 1111 1111 1111",
  "4111-1111-1111-1111 12-24-26",
  "2026-12-24 123-45-6789",
  // The last group and what comes after it look like a date.
  "4000 0000 0004 2012 - 12-26",
  "4000-0000-0004-2012 12-26",
  "4000 0000 0004 2012-12-26",
  "1234 4000 0000 0004 2012 - 12-26",
  "3000 000006 2012 - 12-26",
  "3056 9309 0259 04 - 12-26",
  "3056 - 9309 - 0259 - 04-12-26",
  // Next to a number in brackets.
  "(555) 4111 1111 1111 1111",
  "4111111111111111(555) 010-1234",
])("refuses %s, alone and inside a sentence", (number) => {
  for (const text of [number, `Theirs is ${number}, on file`, `(${number})`]) {
    expect(hasPrivateNumber(text), text).toBe(true);
  }
});

test.each([
  "123456789",
  "1234567890",
  "555-010-1234",
  "(555) 010-1234",
  "1-555-010-1234",
  "+1 555 010 1234",
  "555 010 1234",
  "12345",
  "12345-6789",
  "2026-12-24",
  "12-24-2026",
  "12/24/2026",
  "Order 26-1042",
  "PO 4500012345",
  "4111111111111112",
  "4111 1111 1111 1112",
  // 20 digits, which would pass the check of a card.
  "41111111111111110000",
  "Did this in 2024 and 2025",
  // Together these are as long as a card, and would pass its check.
  "2026-12-24 2026-12-22",
  "2023 2024 2025 2026",
  "555-010-1234 555-010-1235",
  "Shift 2 2026-12-06 2026-02-26",
  "PO 716757046 2026-10-17",
  "12345-6789 12345-6789",
  "Shift 2 2026-12-06 - 2026-12-12",
  "Shift 2 12-10-2026 \u2013 12-16-2026",
  "Job 2161 2026-06-18 - 2026-08-16",
  "Order 81722 2026-09-12 - signed on paper",
  "Signed - 2026-12-24 81701",
  "Order 81000 - 2026-12-10",
  "Done in shift 1 - 2026-12-10 - 2026-12-10",
  "81700 - 2026-12-13",
  "2026-12-10 - 81700",
  "(512) 555-0100 - 2026-04-14",
  "2022 2023 2028-03-19",
])("lets through %s", (text) => {
  expect(hasPrivateNumber(text)).toBe(false);
  expect(() => refusePrivateNumbers(text)).not.toThrow();
});

test("a long text is checked in no time", () => {
  const blank = " ".repeat(300_000);
  const from = performance.now();
  expect(hasPrivateNumber(`123${blank}45${blank}6789`)).toBe(true);
  // Years and dates that can be told apart in very many ways.
  hasPrivateNumber(`${"2020-2020-1-1-".repeat(35)}1`);
  expect(performance.now() - from).toBeLessThan(2000);
});

test("no two dates, phone numbers or ZIP codes after each other are taken for a card", () => {
  const all: string[] = [];
  for (let i = 10; i < 29; i++) {
    all.push(`2026-12-${i}`, `12-${i}-2026`, `555-010-12${i}`, `12345-67${i}`);
  }
  const taken = all
    .flatMap((one) =>
      all.map((other) => [`${one} ${other}`, `${one} - ${other}`]),
    )
    .flat()
    .filter(hasPrivateNumber);
  expect(taken).toEqual([]);
});

test("no range of dates next to a short number is taken for a card", () => {
  const taken: string[] = [];
  for (let shift = 1; shift < 10; shift++) {
    for (let i = 10; i < 29; i++) {
      for (let j = 10; j < 29; j++) {
        const text = `Shift ${shift} 2026-12-${i} - 2026-12-${j}`;
        if (hasPrivateNumber(text)) taken.push(text);
      }
    }
  }
  expect(taken).toEqual([]);
});

test("no order number with a dash and a date is taken for a card", () => {
  const taken: string[] = [];
  for (let order = 81000; order < 81100; order++) {
    for (let i = 10; i < 29; i++) {
      const date = `2026-12-${i}`;
      for (const text of [`${order} - ${date}`, `${date} - ${order}`]) {
        if (hasPrivateNumber(text)) taken.push(text);
      }
    }
  }
  expect(taken).toEqual([]);
});

test("the refusal doesn't repeat the text", () => {
  expect(() => refusePrivateNumbers("Theirs is 123-45-6789")).toThrow(
    expect.objectContaining({
      data: "This looks like a Social Security, tax or card number. Take it out, then send again.",
    }),
  );
});

test("nine digits in a row can be refused too, but not eight or ten", () => {
  const found =
    "This looks like a Social Security, tax or card number. Take it out, then send again.";
  for (const text of [
    "123456789",
    "Mine is 123456789.",
    "12345\u200b6789",
    "\uff11\uff12\uff13\uff14\uff15\uff16\uff17\uff18\uff19",
    "123-45-6789",
  ]) {
    expect(() => refusePrivateNumbersAndNineDigits(text), text).toThrow(found);
  }
  for (const text of ["Order 12345678", "Call 5550101234", "12-24-2026"]) {
    expect(() => refusePrivateNumbersAndNineDigits(text), text).not.toThrow();
  }
});
