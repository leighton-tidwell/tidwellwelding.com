import type { SignatureFacts } from "./page-texts";

/** For the tests. Every name, paper and wording here is made up. */
export const facts: SignatureFacts = {
  recordId: "k57sample0000000000000000000000a",
  title: "Sample paper",
  editionLabel: "1.0",
  editionDate: Date.UTC(2026, 0, 2),
  sha256: "ab".repeat(32),
  act: "agreed",
  statement: "I have read the sample.",
  consentWording: "Sample wording.",
  consentVersion: "sample-1",
  typedName: "Robin Sample",
  accountName: "Robin A. Sample",
  accountEmail: "robin@example.com",
  releasedAt: Date.UTC(2026, 0, 15, 18, 0, 0),
  passwordCheckedAt: Date.UTC(2026, 0, 15, 18, 1, 0),
  signedAt: Date.UTC(2026, 0, 15, 18, 2, 0),
  replaces: {
    recordId: "k57sample0000000000000000000000b",
    signedAt: Date.UTC(2025, 6, 4, 12, 0, 0),
  },
};
