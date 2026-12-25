import { printableNote } from "../../../convex/noteLines";

/** What is said when some of what was typed is not taken, or "". */
export const leftOutOf = (typed: string) =>
  printableNote(typed).length < typed.length
    ? "Characters the PDF can't print were left out."
    : "";

/** Puts what was accepted of the typed text in the box. React would do it too,
 * but leave the cursor at the end. */
export function putAccepted(
  box: HTMLInputElement | HTMLTextAreaElement,
  typed: string,
  accepted: string,
) {
  if (accepted === typed) return;
  // What is after the cursor is still there, so it is counted back.
  const after = printableNote(
    typed.slice(box.selectionStart ?? typed.length),
  ).length;
  box.value = accepted;
  const at = accepted.length - after;
  box.setSelectionRange(at, at);
}
