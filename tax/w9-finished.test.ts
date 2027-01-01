import { readFileSync } from "node:fs";
import { PDFRawStream } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { readPdf } from "../src/lib/signed-pdf/read-back";
import { whyNotPrintable } from "../src/lib/signed-pdf/signature-page";
import { contents, drawn, text } from "./read-back";
import { makeSignedW9, makeUnsignedW9 } from "./w9-finished";
import {
  drawTaxNumber,
  fillW9,
  MAX_W9_BYTES,
  saveW9,
  type W9Answers,
} from "./w9-form";

vi.mock("../src/lib/signed-pdf/signature-page", { spy: true });
vi.setConfig({ testTimeout: 30_000 });

const blank = new Uint8Array(readFileSync("tax/fw9.pdf"));

// Every person, business and number here is made up.
const SSN = "987-65-4321";
const EIN = "00-1234567";
const person: W9Answers = {
  name: "Robin Sample",
  business: { kind: "individual" },
  foreignPartners: false,
  address: "Example Street",
  cityStateZip: "Sampletown",
  numberKind: "ssn",
  crossOutItem2: false,
};
// In UTC it is already the next day.
const signedAt = Date.UTC(2026, 8, 27, 3, 13, 5);
const TIME = "September 26, 2026, 10:13:05 PM CDT (Central)";

const input = (answers: object = {}, change: object = {}) => ({
  blank,
  answers: { ...person, ...answers },
  taxNumber: "numberKind" in answers ? EIN : SSN,
  test: false,
  typedName: "Robin Sample",
  signedAt,
  ...change,
});
const refusal = (made: Promise<unknown>) =>
  made.then(
    () => "no error",
    (error) => String(error),
  );
const pagesOf = async (bytes: Uint8Array) =>
  (await readPdf(bytes)).getPages().map(drawn);

/** The last page's paragraphs: lines of one paragraph are 14 points apart. */
async function lastPage(bytes: Uint8Array) {
  const { texts = [], code = "" } = (await pagesOf(bytes)).at(-1) ?? {};
  const paragraphs: string[] = [];
  let last = 0;
  for (const { text, y } of texts) {
    if (Math.abs(last - y - 14) < 0.01) {
      paragraphs.push(`${paragraphs.pop()}${text}`);
    } else paragraphs.push(text);
    last = y;
  }
  // Each line drawn on the page, as the text it goes through.
  const crossedOut = Array.from(
    code.matchAll(/ m\n(\S+) (\S+) l\nS/g),
    ([, , at]) =>
      texts.find(({ y }) => Number(at) > y && Number(at) < y + 7)?.text,
  );
  return { paragraphs, crossedOut: crossedOut.join("") };
}

/** Part II as the official form's own page prints it, line by line. */
const formCode = contents((await readPdf(blank)).getPage(0)).join("\n");
const certification = formCode
  .slice(
    formCode.indexOf("(Under penalties of perjury"),
    formCode.indexOf("(Certification instructions"),
  )
  .replace(/\\[\r\n]+/g, "")
  .match(/\((?:\\.|[^\\)])*\)(?=Tj)/g)
  ?.map((part) => part.slice(1, -1).replace(/\\(.)/g, "$1"))
  .join("")
  .replace(/(?=\d\. )/g, "\n")
  .split("\n");

describe("the unsigned form", () => {
  it("has the answers and the number, and nothing else", async () => {
    for (const answers of [{}, { numberKind: "ein", crossOutItem2: true }]) {
      const made = input(answers);
      const pdf = await fillW9(blank, made.answers);
      await drawTaxNumber(pdf, made.taxNumber);
      expect(await makeUnsignedW9(made)).toEqual(await saveW9(pdf));
    }
  });

  it("is the same to the byte for the same answers, whenever it is made", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.1);
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    try {
      for (const test of [true, false]) {
        const given = input({ businessName: "Sample & Co." }, { test });
        const first = await makeUnsignedW9(given);
        // Later, in another order, and while another form is being made.
        vi.setSystemTime(new Date("2040-01-01"));
        random.mockReturnValue(0.9);
        const answers = Object.fromEntries(
          Object.entries(given.answers).reverse(),
        ) as typeof given.answers;
        const [again] = await Promise.all([
          makeUnsignedW9({ ...given, answers }),
          makeUnsignedW9(input({ name: "Zed" }, { test })),
        ]);
        expect(again).toEqual(first);
      }
    } finally {
      vi.useRealTimers();
      random.mockRestore();
    }
  });
});

describe("the signed copies", () => {
  it("have the name, the time and the date on the signature line", async () => {
    const { full, hidden } = await makeSignedW9(input());
    for (const bytes of [full, hidden]) {
      const [form] = await pagesOf(bytes);
      expect(form?.texts.slice(-3)).toEqual([
        { text: "Robin Sample", x: 122, y: 204.5, size: 9 },
        { text: `Electronically signed, ${TIME}`, x: 122, y: 196.2, size: 6.5 },
        { text: "September 26, 2026", x: 406, y: 196.2, size: 9 },
      ]);
    }
  });

  it("end with one page that says what was signed", async () => {
    const { full, hidden } = await makeSignedW9(input());
    const signed = [
      "Electronic signature",
      ...(certification ?? []),
      'By typing your name and pressing "Sign and send my W-9", you sign this form and make the certification above under penalties of perjury.',
      "Typed name: Robin Sample",
      `Electronically signed: ${TIME}`,
    ];
    expect(signed).toHaveLength(9);
    expect(await lastPage(full)).toEqual({
      paragraphs: [
        ...signed,
        "To the best of our knowledge, this electronic Form W-9 was submitted by the payee named on it.",
      ],
      crossedOut: "",
    });
    expect(await lastPage(hidden)).toEqual({
      paragraphs: [
        ...signed,
        "Number hidden. The signed original is kept by Tidwell Specialty Welding Services, LLC",
      ],
      crossedOut: "",
    });
    expect((await readPdf(full)).getPageCount()).toBe(7);
    expect((await readPdf(hidden)).getPageCount()).toBe(7);
  });

  it("cross out item 2 on the last page too", async () => {
    const made = await makeSignedW9(input({ crossOutItem2: true }));
    for (const bytes of [made.full, made.hidden]) {
      expect((await lastPage(bytes)).crossedOut).toBe(certification?.[2]);
    }
  });

  it("say CST in winter", async () => {
    const winter = { signedAt: Date.UTC(2026, 11, 27, 2, 13, 5) };
    const { full } = await makeSignedW9(input({}, winter));
    expect((await lastPage(full)).paragraphs.at(-2)).toBe(
      "Electronically signed: December 26, 2026, 8:13:05 PM CST (Central)",
    );
  });

  it.each([
    ["a Social Security number", {}, SSN],
    ["an employer number", { numberKind: "ein" }, EIN],
  ])(
    "differ only in the number and the notes, with %s",
    async (_, kind, number) => {
      const answers = {
        ...kind,
        businessName: "Sample & Co.",
        business: { kind: "other", text: "Club" },
        exemptPayeeCode: "13",
        fatcaCode: "M",
        crossOutItem2: true,
      };
      const made = await makeSignedW9(input(answers, { test: true }));
      const [full, hidden] = [
        await pagesOf(made.full),
        await pagesOf(made.hidden),
      ];
      let digits = "";
      const [form, last] = [full[0], full[6]];
      if (!form || !last) throw new Error("no pages");
      form.code = form.code.replace(
        /q\nBT\n0 0 0 rg\n12 Tf\n[^(]*\((\d)\) Tj\nT\*\nET\nQ\n+/g,
        (_, digit) => {
          digits += digit;
          return "";
        },
      );
      expect(digits).toBe(number.replaceAll("-", ""));
      const [note] = last.texts.slice(-2);
      const [otherNote] = hidden[6]?.texts.slice(-2) ?? [];
      last.code = last.code.replace(note?.text ?? "", otherNote?.text ?? "");
      expect(full.map(({ code }) => code)).toEqual(
        hidden.map(({ code }) => code),
      );
    },
  );

  it.each([
    ["a Social Security number", {}, SSN, "123-45-6789"],
    ["an employer number", { numberKind: "ein" }, EIN, "98-7654321"],
  ])(
    "are the same hidden copy for every number, without %s",
    async (_, kind, number, other) => {
      const { full, hidden } = await makeSignedW9(input(kind));
      const second = await makeSignedW9(input(kind, { taxNumber: other }));
      expect(second.hidden).toEqual(hidden);
      expect(second.full).not.toEqual(full);

      // Each digit of the number is drawn by itself, in 12 points.
      const digits = async (bytes: Uint8Array) =>
        (await pagesOf(bytes))
          .flatMap(({ texts }) => texts)
          .filter(({ size }) => size === 12)
          .map(({ text }) => text)
          .join("");
      const plain = number.replaceAll("-", "");
      expect(await digits(full)).toBe(plain);
      expect(await digits(hidden)).toBe("");

      const { context } = await readPdf(hidden);
      const parts = context
        .enumerateIndirectObjects()
        .map(([, object]) =>
          object instanceof PDFRawStream &&
          !String(object.dict).includes("/DCTDecode")
            ? text(object)
            : String(object),
        );
      const all = [Buffer.from(hidden).toString("latin1"), ...parts];
      for (const spelled of [number, plain]) {
        expect(all.filter((part) => part.includes(spelled))).toEqual([]);
      }
    },
  );

  it("don't change when the caller changes what it gave", async () => {
    const given = input({}, { blank: blank.slice() });
    const making = makeSignedW9(given);
    given.blank.fill(0);
    given.answers.name = "Zed";
    given.taxNumber = EIN;
    given.typedName = "Zed";
    given.test = true;
    expect(await making).toEqual(await makeSignedW9(input()));
  });

  it("are filled in from the blank form, never from an unsigned file", async () => {
    const given = input({ name: "Fresh Sample" });
    const signed = await makeSignedW9(given);
    const unsigned = new Uint8Array(await makeUnsignedW9(given));
    expect(await makeSignedW9(given)).toEqual(signed);
    expect(await refusal(makeSignedW9({ ...given, blank: unsigned }))).toBe(
      "W9Error: This is not the official form.",
    );
  });
});

describe("the typed name", () => {
  const TOO_LONG = "Keep the name to 100 characters or fewer.";
  const HIDDEN_CHARACTER =
    "The name has a hidden character in it. Type it instead of pasting it.";
  const sign = (typedName: string) =>
    makeSignedW9(input({}, { typedName, test: true }));

  it.each(["Nguyễn Thị Ánh Tuyết Đặng", "Święcisława Żółć-Gęślą O'Neil Jr."])(
    "keeps the accents of %s, typed whole or apart",
    async (name) => {
      for (const form of ["NFC", "NFD"]) {
        const { full, hidden } = await sign(name.normalize(form));
        for (const bytes of [full, hidden]) {
          const pages = await pagesOf(bytes);
          expect(pages[0]?.texts.at(-4)?.text).toBe(name);
          expect(pages[6]?.texts.map(({ text }) => text)).toContain(
            `Typed name: ${name}`,
          );
          expect(bytes.length).toBeLessThan(MAX_W9_BYTES);
        }
      }
    },
  );

  it("is whole on the signature line or refused", async () => {
    // 30 of these are 252 points wide, and the line has 260.
    const { full } = await sign("m".repeat(30));
    expect((await pagesOf(full))[0]?.texts.at(-4)?.text).toBe("m".repeat(30));
    expect(await refusal(sign("m".repeat(31)))).toBe(
      "W9Error: Typed name: too long",
    );
    for (const [name, why] of [
      ["", "Type your name."],
      ["Robin 漢", "has a character that can't be printed"],
    ] as const) {
      expect(await refusal(sign(name))).toBe(`W9Error: Typed name: ${why}`);
    }
  });

  it("is refused before the print check sees more than one line", async () => {
    vi.mocked(whyNotPrintable).mockClear();
    for (const [name, why] of [
      ["Zed ".repeat(200), TOO_LONG],
      ["Zed ".repeat(30), TOO_LONG],
      ["Zed\nZed", HIDDEN_CHARACTER],
      ["Zed\u2028Zed", HIDDEN_CHARACTER],
      ["Zed  Zed", "has two spaces in a row"],
      ["Zed\u00a0\u2003Zed", "has two spaces in a row"],
    ] as const) {
      expect(await refusal(sign(name))).toBe(`W9Error: Typed name: ${why}`);
    }
    expect(vi.mocked(whyNotPrintable).mock.calls.flat().join()).not.toContain(
      "Zed",
    );
  });
});

it("refuses a time that is none", async () => {
  for (const signedAt of [Number.NaN, 0, 1.5]) {
    expect(await refusal(makeSignedW9(input({}, { signedAt })))).toBe(
      "W9Error: Signing time: not a valid time",
    );
  }
});

describe("the tax number in a typed text", () => {
  it.each([
    ["Line 1", (name: string) => ({ name })],
    ["Line 2", (businessName: string) => ({ businessName })],
    ["Line 3a", (text: string) => ({ business: { kind: "other", text } })],
    ["Line 5", (address: string) => ({ address })],
    ["Line 6", (cityStateZip: string) => ({ cityStateZip })],
  ])("is refused on %s, however it is spelled", async (box, on) => {
    for (const spelled of [
      "987654321",
      "No. 987-65-4321 B",
      "9 8 7 6 5 4 3 2 1",
      "98.76–54/321",
      "1987654321",
      "⁹⁸⁷₆₅4321",
    ]) {
      for (const make of [makeUnsignedW9, makeSignedW9]) {
        expect(await refusal(make(input(on(spelled))))).toBe(
          `W9Error: ${box}: contains the tax number`,
        );
      }
    }
    // Another number is fine.
    expect(await refusal(makeSignedW9(input(on("987-65-4320"))))).toBe(
      "no error",
    );
  });

  it("is refused in line 4 and in the typed name", async () => {
    // Too narrow for nine digits, so these are refused for that.
    expect(await refusal(makeUnsignedW9(input({ exemptPayeeCode: SSN })))).toBe(
      "W9Error: Line 4, exempt payee code: too long",
    );
    expect(await refusal(makeUnsignedW9(input({ fatcaCode: SSN })))).toBe(
      "W9Error: Line 4, FATCA code: contains the tax number",
    );
    expect(
      await refusal(makeSignedW9(input({}, { typedName: "Robin 98765 4321" }))),
    ).toBe("W9Error: Typed name: contains the tax number");
  });

  it("is refused as an employer number too, and a wrong one is named first", async () => {
    const ein = { numberKind: "ein", address: "0 0 Example 1234567" };
    expect(await refusal(makeSignedW9(input(ein)))).toBe(
      "W9Error: Line 5: contains the tax number",
    );
    expect(await refusal(makeSignedW9(input({}, { taxNumber: "" })))).toBe(
      "W9Error: Part I: not a valid number",
    );
  });
});

describe("the test mark", () => {
  it("is large on every page of every file, and only with its option", async () => {
    for (const test of [true, false]) {
      const made = input({}, { test });
      const { full, hidden } = await makeSignedW9(made);
      const files = [await makeUnsignedW9(made), full, hidden];
      const marks = [];
      for (const bytes of files) {
        const pages = await pagesOf(bytes);
        marks.push(
          pages.map(
            ({ texts }) =>
              texts.filter(({ text, size }) => text === "TEST" && size === 240)
                .length,
          ),
        );
      }
      const each = test ? 1 : 0;
      expect(marks).toEqual([6, 7, 7].map((n) => Array(n).fill(each)));
    }
  });
});
