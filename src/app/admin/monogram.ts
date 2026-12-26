/** Two-letter mark for the workspace badge: the first letters of its first
 * two words ("Tidwell Specialty Welding" gives "TS"). */
export function monogram(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0]?.toUpperCase() ?? "")
    .join("");
}

/** The mark for a person: the same, without the brackets, dots and the like
 * that a name can start a word with. Empty when no letter or number is left. */
export function initials(name: string): string {
  return monogram(name.replace(/[^\p{L}\p{N}\s]/gu, ""));
}
