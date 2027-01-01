/** The biggest file that can be signed: what `cleanOriginal` takes and gives, and
 * what is checked again at signing. Here, and not in clean-original.ts, so that
 * the check at signing doesn't load the code that cleans a PDF. */
export const MAX_ORIGINAL_BYTES = 4 * 1024 * 1024;

/** What an uploaded document may be, for each kind: the file as it was sent, and
 * the cleaned one too. Another kind gets a set of its own here. */
export const UPLOAD_LIMITS = {
  /** Signed on signature pages that come after it. `work` is what reading it may
   * cost, which also caps what it unpacks to. No ordinary file this small comes
   * near it. */
  sign: { bytes: 128 * 1024, pages: 10, work: 8_000_000 },
} as const;
export type UploadKind = keyof typeof UPLOAD_LIMITS;
