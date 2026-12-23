import { describe, expect, test } from "vitest";
import { mailtoHref } from "./mailto";

describe("mailtoHref", () => {
  test("an ordinary address reads as written", () => {
    expect(mailtoHref("m@serrano.example", "Your quote request Q-1")).toBe(
      "mailto:m@serrano.example?subject=Your%20quote%20request%20Q-1",
    );
    expect(mailtoHref("dale@bishop.example")).toBe(
      "mailto:dale@bishop.example",
    );
  });

  test("an address cannot add fields to the draft", () => {
    const href = mailtoHref(
      "a@b.example?cc=boss@shop.example&body=Pay%20here#x",
      "Hi",
    );
    const url = new URL(href);
    expect([...url.searchParams.keys()]).toEqual(["subject"]);
    expect(url.hash).toBe("");
    expect(decodeURIComponent(url.pathname)).toBe(
      "a@b.example?cc=boss@shop.example&body=Pay%20here#x",
    );
  });
});
