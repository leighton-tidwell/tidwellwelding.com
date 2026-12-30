export const ACTS = {
  agreed: {
    tag: "You are agreeing",
    tick: "I agree",
  },
  received: {
    tag: "You are confirming you got this",
    tick: "I received this",
  },
};

// The next two are the server's own rules: `HIDDEN` in convex/lib/onboarding.ts
// and `BLANK` in convex/lib/signing.ts. Those files can't load in a browser.
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;
const BLANK = /[\u{1D159}\u{13441}\u{13442}\u{16FE4}\uFFFC]/u;
const MAX_NAME = 100;

/** Without the spaces that nobody sees. This is what gets signed. */
export const tidyName = (typed: string) => typed.trim().replace(/\s+/g, " ");

/** What is wrong with a tidy name, or "". The server has the last word. */
export function nameFault(name: string): string {
  // Long ones first: normalizing a very long one takes seconds.
  if (name.length > MAX_NAME * 4 || name.normalize("NFC").length > MAX_NAME) {
    return `Keep the name to ${MAX_NAME} characters or fewer.`;
  }
  if (!/\p{L}/u.test(name)) return "Type your full name.";
  return HIDDEN.test(name) || BLANK.test(name)
    ? "Your name has a hidden character in it. Type it instead of pasting it."
    : "";
}

export const NOT_OPENED =
  "Open the document first. You sign exactly that file.";
export const NOT_SIGNED = "Not signed. Nothing was recorded.";
