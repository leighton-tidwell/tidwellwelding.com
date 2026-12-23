import { describe, expect, test } from "vitest";
import { buildCallbackIcs } from "./ics";

/** The invite as text, the way a calendar app reads it. */
function invite(over: Partial<Parameters<typeof buildCallbackIcs>[0]>) {
  const built = buildCallbackIcs({
    requestId: "Q-1001",
    slot: "Thu, Aug 20 · Morning",
    name: "Dale Bishop",
    phone: "8175550142",
    jobType: "Repair",
    desc: "Cracked trailer tongue",
    attendeeEmail: "owner@example.com",
    ...over,
  });
  if (!built) throw new Error("no invite built");
  const bytes = Uint8Array.from(atob(built.contentBase64), (c) =>
    c.charCodeAt(0),
  );
  return new TextDecoder().decode(bytes);
}

describe("callback invite", () => {
  test("text from the quote form cannot start a calendar line of its own", () => {
    const lines = invite({
      desc: "Gate repair\rATTENDEE:mailto:someone@else.example\r\nORGANIZER:mailto:x@y.example\nEND:VEVENT",
      name: "Dale\rSTATUS:CANCELLED",
    }).split(/\r\n|\r|\n/);
    expect(lines.filter((l) => l.startsWith("ATTENDEE"))).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith("ORGANIZER"))).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith("END:VEVENT"))).toHaveLength(1);
    expect(lines).not.toContain("STATUS:CANCELLED");
    expect(lines.find((l) => l.startsWith("DESCRIPTION:"))).toContain(
      "Gate repair\\nATTENDEE:mailto:someone@else.example\\nORGANIZER",
    );
  });

  test("Unicode line breaks are escaped like any other", () => {
    const text = invite({
      desc: "One\u0085STATUS:CANCELLED\u2028Two\u2029Three\u009b",
    });
    expect(text).not.toMatch(/[\u0085\u2028\u2029\u009b]/);
    expect(text).toContain("One\\nSTATUS:CANCELLED\\nTwo\\nThree\\nReference");
  });

  test("text direction marks are dropped", () => {
    const DIRECTION_MARKS =
      "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
    const text = invite({
      name: `Dale${DIRECTION_MARKS} Bishop`,
      phone: `${DIRECTION_MARKS}8175550142`,
    });
    expect(text).toContain("SUMMARY:Quote callback — Dale Bishop (Q-1001)");
    expect(text).toContain("LOCATION:Phone: 8175550142");
  });

  test("control characters are dropped and tabs kept", () => {
    const description = invite({ desc: "Weld\u0000 two\u001b\ttabs\u007f" })
      .split("\r\n")
      .find((l) => l.startsWith("DESCRIPTION:"));
    expect(description).toContain("Weld two\ttabs\\nReference");
  });
});
