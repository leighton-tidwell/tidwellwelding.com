import type { PdfFault } from "./use-pdf";

/** As the server works it out, in convex/lib/signing.ts. */
export async function sha256Hex(text: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export const ACTS = {
  agreed: {
    tag: "You are agreeing",
    tick: "I agree",
    says: "agree",
    after: "to it",
    sign: "Sign: I agree",
  },
  received: {
    tag: "You are confirming you got this",
    tick: "I received this",
    says: "received",
    after: "it",
    sign: "Sign: I received it",
  },
};

// The next three are the server's own rules: `HIDDEN` in
// convex/lib/onboarding.ts, `BLANK` and `plain` in convex/lib/signing.ts. Those
// files can't load in a browser.
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;
const BLANK = /[\u{1D159}\u{13441}\u{13442}\u{16FE4}\uFFFC]/u;
const plain = (name: string) =>
  name
    .replace(/\s/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFC")
    .replace(/ς/g, "σ")
    .replace(/[‘’]/g, "'");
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

export const sameName = (a: string, b: string) => plain(a) === plain(b);

/** Why it isn't signed, and where the person can put that right. */
export type Refusal = PdfFault & {
  at: "here" | "password" | "name" | "paper" | "consent" | "paused";
  /** It may be signed after all. */
  unclear?: boolean;
  /** Only the list can tell them, so they get a button to it. */
  toList?: boolean;
};

export const NOT_OPENED =
  "Open the document first. You sign exactly that file.";
export const NOT_SIGNED = "Not signed. Nothing was recorded.";
const CHANGED = "The document has changed. Open it and tick it again.";

/** The server's sentences that need more than to be shown. */
const KNOWN: Record<string, Refusal> = {
  "That password is incorrect.": {
    at: "password",
    title: "That password is not right. Try again.",
  },
  "Too many password tries. Try again later.": {
    at: "password",
    title: "Too many password tries. Try again later.",
  },
  "Give your password again.": {
    at: "password",
    title: "Please type your password again.",
  },
  "Open the document first.": { at: "paper", title: NOT_OPENED },
  "The statement has changed. Read it again.": { at: "paper", title: CHANGED },
  "That isn't the document you have to sign. Open it again.": {
    at: "paper",
    title: CHANGED,
  },
  "The consent wording has changed. Read it again.": {
    at: "consent",
    title: "",
  },
  "Signing here is off. Ask the office for paper.": {
    at: "paused",
    title: "Signing here is paused.",
    help: NOT_SIGNED,
  },
  "The wording to agree to before signing is still a draft. Ask the office for paper.":
    { at: "paused", title: "Signing here is paused.", help: NOT_SIGNED },
  "The document's file has changed. Tell the office.": {
    at: "here",
    title: NOT_SIGNED,
    help: "Something is wrong with this document. Please tell the office.",
  },
};

const LOOK_AGAIN = "Open this document again to see whether it was signed.";
const UNKNOWN = `Something went wrong. ${LOOK_AGAIN}`;
/** In some of the server's reasons. */
const NOTHING_SIGNED = " Nothing was signed.";
const NOT_OPEN = "That task is not open for you.";

/** For the server's sentences that mean something else once the task itself was
 * read again, after the refusal. */
function afterReading(reason: string, notSigned: boolean): Refusal | undefined {
  if (reason !== UNKNOWN && reason !== NOT_OPEN) return undefined;
  if (!notSigned) {
    return { at: "here", title: UNKNOWN, unclear: true, toList: true };
  }
  return reason === NOT_OPEN
    ? {
        at: "here",
        title: "This task was closed while you had it open.",
        help: "You didn't sign it here, and what you typed wasn't saved.",
      }
    : {
        at: "here",
        title: "Not signed yet.",
        help: "Something went wrong. Press the button again. You can't sign twice by mistake.",
        unclear: true,
      };
}

/** `reason` is the server's sentence, or "" when no answer came. `notSigned`:
 * the task was read again after it, and isn't signed. Without that, or when an
 * earlier unclear try can still be running, nothing here says that nothing was
 * recorded or signed. */
export function refusalFor(
  reason: string,
  { notSigned, wasUnclear }: { notSigned: boolean; wasUnclear: boolean },
): Refusal {
  if (!reason) {
    return {
      at: "here",
      title: "We didn't get an answer.",
      help: "Check the connection, then press the button again. You can't sign twice by mistake.",
      unclear: true,
    };
  }
  const known = afterReading(reason, notSigned) ?? KNOWN[reason];
  const refusal: Refusal =
    known ??
    (/^(Type your name|The name has|Keep the name)/.test(reason)
      ? { at: "name", title: reason }
      : { at: "here", title: NOT_SIGNED, help: reason });
  if (notSigned && !wasUnclear) return refusal;
  if (reason.includes(NOTHING_SIGNED)) {
    return {
      at: "here",
      title: reason.replace(NOTHING_SIGNED, ""),
      help: LOOK_AGAIN,
      toList: true,
    };
  }
  if (refusal.title === NOT_SIGNED) {
    return { at: refusal.at, title: refusal.help ?? "" };
  }
  return refusal.help === NOT_SIGNED
    ? { ...refusal, help: undefined }
    : refusal;
}
