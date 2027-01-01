import { editionDayOf, formatEditionDay } from "./figures";

/** A task's due date in words, and how it stands to today. Both days are
 * "2027-01-08", by the shop's calendar. */
export function dueOf(
  dueOn: string | undefined,
  today: string,
): { kind: "late" | "today" | "later" | "none"; words: string } {
  if (!dueOn) return { kind: "none", words: "No date" };
  if (dueOn === today) return { kind: "today", words: "Today" };
  const day = formatEditionDay(editionDayOf(dueOn));
  return dueOn < today
    ? { kind: "late", words: `Was due ${day}` }
    : { kind: "later", words: `Until ${day}` };
}

/** The soonest date first, so the late ones lead. Those without a date come
 * last, in the order they had. */
export const inDueOrder = <T extends { dueOn?: string }>(
  tasks: readonly T[],
): T[] =>
  [...tasks].sort((a, b) => {
    if (a.dueOn === b.dueOn) return 0;
    return (a.dueOn ?? "9999") < (b.dueOn ?? "9999") ? -1 : 1;
  });
