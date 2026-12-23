import { describe, expect, it } from "vitest";
import { matchesAdminKey } from "./admin-key";

describe("matchesAdminKey", () => {
  it("accepts the exact key", () => {
    expect(matchesAdminKey("correct-horse-42", "correct-horse-42")).toBe(true);
  });

  it("rejects a wrong key of the same length", () => {
    expect(matchesAdminKey("correct-horse-43", "correct-horse-42")).toBe(false);
  });

  it("rejects a prefix or extension of the key", () => {
    expect(matchesAdminKey("correct-horse", "correct-horse-42")).toBe(false);
    expect(matchesAdminKey("correct-horse-42x", "correct-horse-42")).toBe(
      false,
    );
  });

  it("rejects an empty key and a missing expected key", () => {
    expect(matchesAdminKey("", "correct-horse-42")).toBe(false);
    expect(matchesAdminKey("x", "")).toBe(false);
  });

  it("compares multi-byte characters by their bytes", () => {
    expect(matchesAdminKey("ключ-é", "ключ-é")).toBe(true);
    expect(matchesAdminKey("ключ-e", "ключ-é")).toBe(false);
  });
});
