import { describe, expect, test } from "vitest";
import { PHONE_DISPLAY } from "../src/lib/business";
import {
  buildAccountNoticeEmail,
  buildCustomerEmail,
  buildOwnerEmail,
  buildSignInLinkEmail,
  esc,
  formatPhone,
  headerSafe,
  isEmail,
  phoneDigits,
  type QuotePayload,
} from "./emailTemplates";
import type { Estimate } from "./estimate";

function payload(overrides: Partial<QuotePayload> = {}): QuotePayload {
  return {
    requestId: "Q-2026-123",
    name: "Jane Walker",
    phone: "8175550123",
    email: "jane@example.com",
    job: {
      type: "Fabrication",
      desc: "Build a steel gate frame.",
    },
    slot: "Tomorrow morning",
    ...overrides,
  };
}

const sampleEstimate: Estimate = {
  title: "Steel gate fabrication",
  summary: "Cut and weld the frame. Hang and inspect on site.",
  line_items: [
    { task: "Prep and fit-up", crew: 1, hours: 2 },
    { task: "Weld-out", crew: 2, hours: 4 },
  ],
  hours_low: 6,
  hours_high: 10,
  dollars_low: 750,
  dollars_high: 1750,
  confidence: "medium" as const,
  questions: ["Exact dimensions"],
};

describe("esc", () => {
  test("escapes all five HTML special characters, ampersand first", () => {
    expect(esc(`<script>alert("x&y")</script>'`)).toBe(
      "&lt;script&gt;alert(&quot;x&amp;y&quot;)&lt;/script&gt;&#39;",
    );
  });

  test("leaves plain text untouched", () => {
    expect(esc("Plain gate frame, 6 ft.")).toBe("Plain gate frame, 6 ft.");
  });
});

describe("HTML escaping of user strings in built emails", () => {
  const hostile = payload({
    name: `<script>alert("pwn")</script>`,
    job: {
      type: "Repair",
      desc: `<img src=x onerror=alert(1)> & "quotes" 'apostrophes'`,
    },
  });

  test("owner email HTML never contains raw injected tags", () => {
    const { html } = buildOwnerEmail(hostile);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain(
      "&lt;script&gt;alert(&quot;pwn&quot;)&lt;/script&gt;",
    );
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  test("customer email HTML never contains raw injected tags", () => {
    const { html } = buildCustomerEmail(hostile);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
  });

  test("estimate fields relayed from the model are escaped too", () => {
    const { html } = buildOwnerEmail(
      payload({
        estimate: {
          ...sampleEstimate,
          title: `<b>bold</b> title`,
          summary: `<i>summary</i>`,
          questions: [`<u>question</u>`],
        },
      }),
    );
    expect(html).not.toContain("<b>bold</b>");
    expect(html).not.toContain("<i>summary</i>");
    expect(html).not.toContain("<u>question</u>");
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt; title");
  });
});

describe("plain-text newline collapsing", () => {
  const sneaky = payload({
    job: {
      type: "Repair",
      desc: "line one\nPhone: 999-999-9999\nline three",
    },
  });

  test("owner text collapses newlines inside values to ' / '", () => {
    const { text } = buildOwnerEmail(sneaky);
    expect(text).toContain(
      "Description: line one / Phone: 999-999-9999 / line three",
    );
    // The spoofed field must never appear as its own line.
    expect(/^Phone: 999-999-9999$/m.test(text)).toBe(false);
  });

  test("customer text collapses newlines inside values to ' / '", () => {
    const { text } = buildCustomerEmail(sneaky);
    expect(text).toContain(
      "Description: line one / Phone: 999-999-9999 / line three",
    );
    expect(/^Phone: 999-999-9999$/m.test(text)).toBe(false);
  });

  test("windows-style and padded newlines collapse to a single separator", () => {
    const { text } = buildOwnerEmail(
      payload({ job: { type: "Repair", desc: "a  \n  b\n\nc" } }),
    );
    expect(text).toContain("Description: a / b / c");
  });

  test("blank lines at the start and end leave no stray separator", () => {
    const { text } = buildOwnerEmail(
      payload({
        job: { type: "Repair", desc: "\u0085 \n a \u0085 \u0085 b \r\n\u0085" },
      }),
    );
    expect(text).toMatch(/^Description: a \/ b$/m);
  });
});

describe("typed text cannot start a line of its own in a plain-text email", () => {
  const breaks = ["\n", "\r", "\r\n", "\v", "\f", "\u0085", "\u2028", "\u2029"];
  const spoof = (b: string) => `one${b}Phone: 999-999-9999`;
  const lines = (text: string) =>
    text.split(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/);

  test.each(breaks)("line break %j, in every box and the estimate", (b) => {
    const typed = spoof(b);
    const q = payload({
      name: typed,
      company: typed,
      job: { type: typed, desc: typed, location: typed },
      files: [{ name: typed, url: "https://files.test/gate" }],
      slot: typed,
      estimate: {
        ...sampleEstimate,
        title: typed,
        summary: typed,
        line_items: [{ task: typed, crew: 1, hours: 2 }],
        questions: [typed],
      },
    });
    for (const { text } of [buildOwnerEmail(q), buildCustomerEmail(q)]) {
      expect(text).toContain("Description: one / Phone: 999-999-9999");
      const spoofed = lines(text).filter((l) => l.startsWith("Phone: 999"));
      expect(spoofed).toEqual([]);
    }
  });
});

describe("customer email description truncation at 300 chars", () => {
  test("long description is cut to 300 chars plus ellipsis", () => {
    const desc = "x".repeat(310);
    const { html, text } = buildCustomerEmail(
      payload({ job: { type: "Repair", desc } }),
    );
    expect(html).toContain(`${"x".repeat(300)}…`);
    expect(html).not.toContain("x".repeat(301));
    expect(text).toContain(`${"x".repeat(300)}…`);
    expect(text).not.toContain("x".repeat(301));
  });

  test("exactly 300 chars passes through without an ellipsis", () => {
    const desc = "y".repeat(300);
    const { text } = buildCustomerEmail(
      payload({ job: { type: "Repair", desc } }),
    );
    expect(text).toContain("y".repeat(300));
    expect(text).not.toContain("…");
  });

  test("owner email keeps the full description", () => {
    const desc = "z".repeat(310);
    const { html, text } = buildOwnerEmail(
      payload({ job: { type: "Repair", desc } }),
    );
    expect(html).toContain("z".repeat(310));
    expect(text).toContain("z".repeat(310));
  });

  test("trailing whitespace at the cut point is trimmed before the ellipsis", () => {
    const desc = `${"a".repeat(298)}  padded out past the limit`;
    const { text } = buildCustomerEmail(
      payload({ job: { type: "Repair", desc } }),
    );
    expect(text).toContain(`${"a".repeat(298)}…`);
    expect(text).not.toContain(`${"a".repeat(298)} …`);
  });
});

describe("isEmail (replyTo validation)", () => {
  test.each([
    ["jane@example.com", true],
    ["a.b+tag@sub.domain.co", true],
    ["no-at-sign.com", false],
    ["two@@example.com", false],
    ["spaces in@example.com", false],
    ["jane@example", false], // no TLD
    ["jane@example.c", false], // TLD under 2 chars
    ["@example.com", false],
    ["jane@.com", false], // nothing between @ and the dot
    ["", false],
  ])("isEmail(%j) === %s", (input, expected) => {
    expect(isEmail(input)).toBe(expected);
  });

  test("rejects addresses over 200 chars", () => {
    const long = `${"a".repeat(195)}@example.com`;
    expect(long.length).toBeGreaterThan(200);
    expect(isEmail(long)).toBe(false);
  });
});

describe("headerSafe and subject hardening", () => {
  test("strips control characters and newlines", () => {
    expect(headerSafe("Bad\r\nName\u0000!")).toBe("Bad Name !");
  });

  test("strips the line breaks and control characters outside ASCII", () => {
    expect(headerSafe("Dale\u0085Bcc: a\u2028b\u2029c\u009bd")).toBe(
      "Dale Bcc: a b c d",
    );
  });

  test("strips text direction marks", () => {
    const DIRECTION_MARKS =
      "\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
    expect(headerSafe(`${DIRECTION_MARKS} Dale${DIRECTION_MARKS} B`)).toBe(
      "Dale B",
    );
  });

  test("caps length at max", () => {
    expect(headerSafe("a".repeat(100), 10)).toHaveLength(10);
  });

  test("owner subject cannot be split by a newline in the name", () => {
    const { subject } = buildOwnerEmail(
      payload({ name: "Alice\r\nBcc: evil@evil.example" }),
    );
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toContain("Alice Bcc: evil@evil.example");
  });
});

describe("requestId in subjects", () => {
  test("owner subject carries the requestId, job type, and name", () => {
    const { subject } = buildOwnerEmail(payload());
    expect(subject).toBe(
      "Quote request Q-2026-123 — Fabrication — Jane Walker",
    );
  });

  test("customer subject carries the requestId", () => {
    const { subject } = buildCustomerEmail(payload());
    expect(subject).toBe(
      "Request Q-2026-123 received — Tidwell Specialty Welding",
    );
  });
});

describe("estimate rendering", () => {
  test("owner email renders totals and line items when an estimate exists", () => {
    const { html, text } = buildOwnerEmail(
      payload({ estimate: sampleEstimate }),
    );
    expect(html).toContain("$750");
    expect(html).toContain("$1,750");
    expect(html).toContain("Weld-out");
    expect(text).toContain("Total man-hours 6-10 | $750 - $1,750");
  });

  test("no estimate section when the estimate is absent", () => {
    const { html, text } = buildOwnerEmail(payload());
    expect(html).not.toContain("AI draft estimate");
    expect(text).not.toContain("AI DRAFT ESTIMATE");
  });
});

describe("phone helpers", () => {
  test("phoneDigits strips a leading US 1 from 11-digit numbers", () => {
    expect(phoneDigits("1-817-555-0123")).toBe("8175550123");
    expect(phoneDigits("(817) 555-0123")).toBe("8175550123");
  });

  test("formatPhone renders 10-digit numbers and passes others through", () => {
    expect(formatPhone("8175550123")).toBe("(817) 555-0123");
    expect(formatPhone("123")).toBe("123");
  });

  test("the owner email's call link leaves out an extension and keeps a country code", () => {
    const html = (phone: string) => buildOwnerEmail(payload({ phone })).html;
    expect(html("817-555-0142 x5")).toContain('href="tel:+18175550142"');
    // Ten digits, but not a US number.
    expect(html("+45 55 50 01 00")).toContain('href="tel:+4555500100"');
    expect(html("+376 312 345")).toContain('href="tel:+376312345"');
  });

  test("the owner email shows words typed after the phone, escaped", () => {
    const { html, text } = buildOwnerEmail(
      payload({ phone: '817-555-0100 ask for <b title="x">Sam</b>' }),
    );
    const shown =
      "817-555-0100 ask for &lt;b title=&quot;x&quot;&gt;Sam&lt;/b&gt;";
    // The phone's own row and the call link.
    expect(html.split(shown)).toHaveLength(3);
    expect(html).not.toContain("<b title");
    expect(html).toContain('href="tel:+18175550100"');
    expect(text).toContain('817-555-0100 ask for <b title="x">Sam</b>');
  });

  test("anything beyond a plain US number is shown as typed", () => {
    const cases: [string, string][] = [
      ["817-555-0100 ask for Sam", "8175550100"],
      ["817-555-0100 12", "8175550100"],
      ["817-555-0100 ask for Sam at 5", "8175550100"],
      ["817-555-0100 or 817-555-0142", "8175550100"],
      ["cell 817-555-0100", "8175550100"],
      ["1 817 555 0100 12", "8175550100"],
      ["+1 817 555 0100 12", "8175550100"],
      // Too short, or too long, to be a US number.
      ["555-0100 Sam", "5550100"],
      ["817-555-01001", "81755501001"],
      // Another country's, some with ten digits or in groups of 3, 3 and 4.
      ["+52 55 1234 5678", "+525512345678"],
      ["+45 12 34 56 78", "+4512345678"],
      ["+65 6123 4567", "+6561234567"],
      ["+604 261 1234", "+6042611234"],
      ["+354 555 1234", "+3545551234"],
      ["+469 201 2345", "+4692012345"],
      ["+254 201 2345", "+2542012345"],
      ["+44 (0)20 7946 0958", "+442079460958"],
      // Starts with 817, but not as an area code or not with ten digits.
      ["+81 75 555 0100", "+81755550100"],
      ["+817 555 01001", "+81755501001"],
      ["+817 555 0100 12", "+817555010012"],
      ["+817 155 0100", "+8171550100"],
      // No area code starts with 0 or 1.
      ["017-555-0100 12", "017555010012"],
    ];
    expect(
      cases.map(([typed]) => [formatPhone(typed), phoneDigits(typed)]),
    ).toEqual(cases);
  });

  test("a plain US number is laid out, with a slipped plus or not", () => {
    for (const phone of [
      "+817 555 0142",
      "+8175550142",
      "+(817) 555-0142",
      "+1 817 555 0142",
      "18175550142",
      // Copied from a phone's contacts, with marks that cannot be seen.
      "\u202a+1 (817) 555\u20110142\u202c",
    ]) {
      expect([formatPhone(phone), phoneDigits(phone)]).toEqual([
        "(817) 555-0142",
        "8175550142",
      ]);
    }
    for (const area of ["214", "682", "817", "940", "945", "972"]) {
      expect(formatPhone(`+${area}5550142`)).toBe(`(${area}) 555-0142`);
      expect(phoneDigits(`+${area}5550142`)).toBe(`${area}5550142`);
    }
    // A mark that cannot be seen never changes which number is dialed.
    for (const phone of ["+817 555 01\u202d00", "817-555-0100\u202a12"]) {
      expect(phoneDigits(phone)).toBe(phoneDigits(formatPhone(phone)));
    }
  });
});

describe("competitor quote upload", () => {
  const q = payload({
    job: { type: "Fabrication", desc: "Gate.", compQuote: "4,800" },
    files: [{ name: "gate.jpg", url: "https://files.test/gate" }],
    competitorFile: { name: "bid.pdf", url: "https://files.test/bid" },
  });

  test("owner email links it as Competitor quote, apart from the files", () => {
    const { html, text } = buildOwnerEmail(q);
    expect(html).toContain(
      '<a href="https://files.test/bid" style="color: #c90314;">bid.pdf</a>',
    );
    expect(text).toContain(
      "Quote they got: $4,800\nCompetitor quote: bid.pdf <https://files.test/bid>",
    );
    expect(text).not.toContain("File: bid.pdf");
  });

  test("customer email does not carry it", () => {
    const { html, text } = buildCustomerEmail(q);
    expect(html).not.toContain("Competitor quote");
    expect(html).not.toContain("files.test/bid");
    expect(text).not.toContain("bid.pdf");
  });
});

describe("sign-in link email", () => {
  test("has the whole link in both versions, and a name can't add markup", () => {
    const link = `https://shop.example/admin#link=${"ab".repeat(32)}`;
    const { html, text } = buildSignInLinkEmail({ name: "<b>Ana</b>", link });
    expect(html).toContain(`href="${link}"`);
    expect(html).toContain("Hi &lt;b&gt;Ana&lt;/b&gt;,");
    expect(html).not.toContain("<b>Ana");
    expect(text).toContain(`\n${link}\n`);
  });
});

test("an account notice shows a name as text, never as markup", () => {
  const { html, text } = buildAccountNoticeEmail({
    to: "<b>Reader</b>",
    own: false,
    account: "<img src=x>\nCall 555-0100 (a@example.com)",
    event: "off",
    when: "Jan 15, 2027, 2:05 PM",
  });
  expect(html).not.toContain("<b>");
  expect(html).not.toContain("<img src=x>");
  // It can't start a line of its own.
  expect(text).toContain("Account: <img src=x> Call 555-0100 (a@example.com)");
  // The office's number stays on one line, and plain text has no markup.
  expect(html).toContain(`nowrap;">${PHONE_DISPLAY}</span>.`);
  expect(text).toContain(`call the office now: ${PHONE_DISPLAY}.`);
});
