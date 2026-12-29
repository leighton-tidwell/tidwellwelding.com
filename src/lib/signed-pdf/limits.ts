/** The biggest file that can be signed: what `cleanOriginal` takes and gives, and
 * what is checked again at signing. Here, and not in clean-original.ts, so that
 * the check at signing loads no PDF package. */
export const MAX_ORIGINAL_BYTES = 4 * 1024 * 1024;
