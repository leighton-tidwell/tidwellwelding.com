/**
 * Compares the `?key=` value from the URL with ADMIN_ACCESS_KEY without
 * returning early at the first differing character, so the response time does
 * not reveal how much of the key was right. Both inputs are read in full, and
 * a length mismatch counts as a difference rather than a shortcut.
 */
export function matchesAdminKey(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  const longest = Math.max(a.length, b.length);
  for (let i = 0; i < longest; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}
