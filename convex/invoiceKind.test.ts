import { describe, expect, it } from "vitest";
import { documentKindFor } from "./invoiceKind";

describe("what an invoice's PDF calls itself", () => {
  it("is a quote while the invoice is a draft", () => {
    expect(documentKindFor("draft")).toBe("quote");
  });

  it.each(["sent", "paid", "void"] as const)(
    "is an invoice once the status is %s",
    (status) => {
      expect(documentKindFor(status)).toBe("invoice");
    },
  );
});
