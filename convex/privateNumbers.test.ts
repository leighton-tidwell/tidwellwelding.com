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

test.each([
  "123.45.6789",
  "123/45/6789",
  "123_45_6789",
  "123\\45\\6789",
  "123\u00b745\u00b76789",
  "123 / 45 / 6789",
  "123. 45. 6789",
  "123 .45 .6789",
  "123.45 6789",
  "123.45-6789",
  "123 456 789",
  "123-456-789",
  "123.456.789",
  "12 3456789",
  "12.3456789",
  "12/3456789",
  "1 2 3 4 5 6 7 8 9",
  "1-2-3-4-5-6-7-8-9",
  "1.2.3.4.5.6.7.8.9",
  "12 34 56 789",
  "1234-56789",
  "1234.56789",
  "2026 1 2 3 4 5 6 7 8 9",
  "2026-12-24 123.45.6789",
  "12/24/2026 123 456 789",
  "4111.1111.1111.1111",
  "4111/1111/1111/1111",
  "4111_1111_1111_1111",
  "4111. 1111. 1111. 1111",
  "3782.822463.10005",
  "4000.0000.0004.2012 12.26",
  // Arabic, Persian, Devanagari and Bengali digits.
  "\u0661\u0662\u0663-\u0664\u0665-\u0666\u0667\u0668\u0669",
  "\u06f1\u06f2\u06f3 \u06f4\u06f5 \u06f6\u06f7\u06f8\u06f9",
  "\u0967\u0968-\u0969\u096a\u096b\u096c\u096d\u096e\u096f",
  `\u09ea${"\u09e7".repeat(15)}`,
])("refuses %s too, alone and inside a sentence", (number) => {
  for (const text of [number, `Theirs is ${number}, on file`, `(${number})`]) {
    expect(hasPrivateNumber(text), text).toBe(true);
  }
});

test("dates, years, prices, hours, phone and job numbers still pass, and the same dots and slashes don't hide a number", () => {
  const passes = [
    "12.24.2026",
    "2026.12.24",
    "2026/12/24",
    "24/12/26",
    "12/10/2026 - 12/16/2026",
    "Shift 2 12.10.2026 - 12.16.2026",
    "Order 81722 12/24/2026",
    "PO 716757046 12.24.2026",
    "2026-12-24 1234567",
    "555.010.1234",
    "555/010-1234",
    "1.555.010.1234",
    "555.010.1234 555.010.1235",
    "+48 512 345 678",
    "+351 912 345 678",
    "12345.6789",
    "12345/6789",
    "12345 6789",
    "$1250.00",
    "$1,250.00",
    "1234567.89",
    "Paid 125.00 12.50",
    "Paid 125.00 2026-12-24",
    "Paid 125.00 in 2026",
    "Paid 125.00 2026",
    "1250.00 1250.00 1250.00",
    // Its digits together would pass the check of a card.
    "Jobs 81739 81740 125.50",
    "2023/2024",
    "Shift 2 2023 2024",
    "2023 2024 5",
    "Shift 5 2023/2024",
    "2023/2024 5",
    "Done in 2024. 81700 is the job",
    "Order 26_1042",
    "2161 81700",
    "Jobs 2161 81700 2026",
    "Hours 7.5 8.25 8 7.75",
    "2026 7.5 8.25 8 7.75",
    "8.00 7.50 8.25",
    "\u0662\u0660\u0662\u0666/\u0661\u0662/\u0662\u0664",
  ];
  expect(passes.filter(hasPrivateNumber)).toEqual([]);
  const refused = [
    "123.45.6789",
    "123/45/6789",
    "12.3456789",
    "123 456 789",
    "+123 456 789",
    "2026 1234-56789",
  ];
  expect(refused.filter(hasPrivateNumber)).toEqual(refused);
});

test("days without a year and inch sizes pass in a row of numbers, and don't hide a private one", () => {
  const passes = [
    "Job 81700 12/24",
    "Job TSWS-J-122126 12/3",
    "I was off 12/1 12/2 12/3",
    "Off 12/24 12/25 1 day",
    "Off 1/2, back 01/03 81700",
    "Used 7018 3/32 1/8 rod",
    "Out of E7018 1/8 3/32",
    "Sockets 5/16 1/4 3/8 1/2",
    "Plate 48 96 3 / 16 100",
    "Off 12/24-12/26 3 days",
    "Off 12/24 \u2013 12/26 2 days",
    "Pipe 1-1/2 1-1/4 1-3/4 is short",
    "Off 9/28-10/12/26",
    "Off 12/28 \u2013 1/10/2027",
    "Off 12/24/26-1/12",
    "Used 7018 3/32-1/8 rod",
  ];
  expect(passes.filter(hasPrivateNumber)).toEqual([]);
  const refused = [
    "123.45.6789 12/24",
    "12/24 123 456 789",
    "1/8 12/3456789",
    "4111.1111.1111.1111 3/8",
    "1/2/3/4/5/6/7/8/9",
    "1-2/3-4-5-6-7-8-9",
    "13/24 81700",
    "12/34/56789",
    "9/28-10/12/26 123.45.6789",
    "3/32-1/8 12 3456789",
  ];
  expect(refused.filter(hasPrivateNumber)).toEqual(refused);
});

test("hours, amps and volts that add up to nine digits are refused, unless commas are between them", () => {
  const rows = [
    ["10", "10", "10", "10", "5"],
    ["10", "10", "10", "10", "8"],
    ["100", "200", "300"],
    ["120", "130", "140"],
    ["208", "240", "480"],
  ];
  const written = (between: string) => rows.map((row) => row.join(between));
  const refused = [...written(" "), ...written("/")];
  expect(refused.filter(hasPrivateNumber)).toEqual(refused);
  expect(written(", ").filter(hasPrivateNumber)).toEqual([]);
});

test("a dot with a space after it doesn't hide the rest of a number", () => {
  const refused = [
    "123. 45 6789",
    "123 . 45 6789",
    "123. 45-6789",
    "3782. 822463. 10005",
    "3782. 822463 10005",
    "3782 822463. 10005",
    "3782.822463. 10005",
    "41111111. 11111111",
    "4111 1111. 11111111",
  ];
  for (const number of refused) {
    for (const text of [number, `Theirs is ${number}, on file`]) {
      expect(hasPrivateNumber(text), text).toBe(true);
    }
  }
  const passes = [
    "Done in 2024. 81700 is the job",
    "Paid 123.45 1987",
    "Took 100. 25 are left",
    "41111111. 11111112",
  ];
  expect(passes.filter(hasPrivateNumber)).toEqual([]);
});

test("brackets around the first digits don't hide 3-2-4 digits", () => {
  const refused = [
    "(123) 45-6789",
    "(123)-45-6789",
    "(123) 45 6789",
    "(123)45-6789",
    "( 123 ) - 45 - 6789",
    "[123] 45-6789",
    "\uff08123\uff0945-6789",
    "(817) 123-45-6789",
    // A number in brackets right after a private one.
    "123-45-6789(2) 12-2026",
    "123-45-6789(12) 24 2026",
    "12-3456789(1) 12-2026",
    "4111111111111111(123) 12-2028",
    "4111111111111111[123] 12-2028",
    "4111 1111 1111 1111(737) 12 2028",
  ];
  expect(refused.filter(hasPrivateNumber)).toEqual(refused);
  const passes = ["(555) 010-1234", "(555) 01-12345", "(2) 12-24-2026"];
  expect(passes.filter(hasPrivateNumber)).toEqual([]);
});

test("a phone number with its area code in brackets passes beside another number, and doesn't hide a private one", () => {
  const passes = [
    "Call me at (817) 555-0142 10 am",
    "Call (817)555-0142 10 am",
    "(817) 555.0142 81",
    "1 (817) 555 0142 10",
    "(817) 555-0142. 10 am is best",
    "10 (817) 555-0142 (817) 555-0143 10",
  ];
  expect(passes.filter(hasPrivateNumber)).toEqual([]);
  const refused = [
    "(817) 555-0142 123.45.6789",
    "123 456 789 (817) 555-0142",
    "(817) 555-0142 4111.1111.1111.1111",
    // The first four digits of a card look like the end of a phone number.
    "(817) 204 3782 822463 10005",
    "(817) 204-3782 822463 10005",
    "(817) 204 3782 8224 6310 005",
    "(817) 204 4984 893179 799697",
    "(817) 204 4984 893179 799697 9/28-10/12/26",
    // More digits are joined to it, so it is no phone number.
    "(817) 555-0142-10",
    "(817) 555-0142/10",
  ];
  expect(refused.filter(hasPrivateNumber)).toEqual(refused);
});

test("a phone number passes after a number of three digits, and three groups of three are still refused", () => {
  const passes = [
    "Room 204 817-555-0142",
    "My ext is 204. 817-555-0142 is my cell",
    "Suite 204\n817-555-0142",
    "204 817 555 0142",
    "Wire 0.035 817-555-0142",
    "204 (817) 555-0142",
  ];
  expect(passes.filter(hasPrivateNumber)).toEqual([]);
  const refused = [
    "123-456-789 7018",
    "123 456 789-7018",
    "123 456 789 2024",
    "123-456-789 12-24-2026",
    "123 456 789 2026-12-24",
    "123 456 789 81700",
    "123 456 789 817-555-0142",
  ];
  expect(refused.filter(hasPrivateNumber)).toEqual(refused);
});

test("no two dates, prices, phone numbers or ZIP codes with dots or slashes are taken for a private number", () => {
  const all: string[] = [];
  for (let i = 10; i < 29; i++) {
    all.push(`2026.12.${i}`, `12/${i}/2026`, `12.${i}.26`, `555.010.12${i}`);
    all.push(`12345.67${i}`, `${i}5.00`, `12${i}.50`, `20${i}`);
  }
  const taken = all
    .flatMap((one) =>
      all.flatMap((other) => [`${one} ${other}`, `${one}, ${other}`]),
    )
    .filter(hasPrivateNumber);
  expect(taken).toEqual([]);
  // Beside a private number, none of them hides it.
  const hiding = all.filter((one) => !hasPrivateNumber(`${one}, 123.45.6789`));
  expect(hiding).toEqual([]);
});

test("the longest message is checked in no time, whatever is in it", () => {
  const from = performance.now();
  for (const part of [
    "1 ",
    "1.",
    "1/",
    "2020.",
    "2020-1-1.",
    "12.34 ",
    "4111 ",
    ". ",
    "1. ",
    "1/8 ",
    "1-1/2 ",
    "12/1-12/3 ",
    "9/28-10/12/26 ",
    "(1) 12 ",
    "(1) ",
    "(123) 45 ",
    "(817) 555-0142 ",
    "\u0661 ",
    "\u0661",
  ]) {
    hasPrivateNumber(`${part.repeat(500)}`.slice(0, 499).concat("x"));
    hasPrivateNumber(`${part.repeat(500)}`.slice(0, 499).concat("1"));
  }
  expect(hasPrivateNumber(`${"1. ".repeat(160)}x 123.45.6789`)).toBe(true);
  expect(performance.now() - from).toBeLessThan(1000);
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

test("more ways to write a private number are refused, and everyday sizes still pass", () => {
  for (const text of [
    "123456789\u00b2",
    "123-45-6789\u00b3",
    "12-3456789\u00b9\u00b2",
    "\u00b2123456789",
    "4111111111111111\u2082",
    "123456789\u200b\u00b2",
    "123456789\u00bd",
    "123-45-6789\u00bd",
    "12345\u00016789",
    "123\u0000-45-6789",
    "4111\u007f111111111111",
    "12345\ufff96789",
    // Refused before too, in one sign for each digit or for a few of them.
    "\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079",
    "1234\u2075\u2076\u2077\u2078\u2079",
    "12345\u2076\u2077\u2078\u2079",
    "123\u2074\u20756789",
    // Refused before too, with another number beside it.
    "123-45-678\u2079 5",
    "Item 12 123-4\u2075-6789",
    "Item 12 12-345678\u2079",
    "12345678\u2079 5",
    "123-45-6789\u00855 people",
    "Item 5\u0085123-45-6789",
    "123456789\u001e5",
    "5\u0001123456789",
    "4111111111111111\u00015",
    "123-45-6789\u0663",
    "\u0663123-45-6789",
    "12-3456789\u0967",
    "123456789\u0663",
    "\u0663123456789",
    "4111 1111 1111 1111\u0e55",
    "\u0661\u0662\u0663-\u0664\u0665-\u0666\u0667\u0668\u0669\u00015",
    "\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669\u00015",
  ]) {
    expect(() => refusePrivateNumbersAndNineDigits(text), text).toThrow(
      "Take it out, then send again.",
    );
  }
  for (const text of [
    "10\u00b2 + 20\u00b2",
    "Call 5550101234\u00b9",
    "Call 555-010-1234\u00b9",
    "Order 1234567\u00b2",
    "5\u00bd x 6\u00bc",
    "10\u00bd 12\u00bc 5",
    "Job 46906 needs 92\u00bd in",
    "Job 81700 at 5\u00bd-6\u00bd",
    "Order\u000112345678",
  ]) {
    expect(() => refusePrivateNumbersAndNineDigits(text), text).not.toThrow();
  }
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
