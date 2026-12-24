import type { MutationCtx } from "../_generated/server";

/**
 * Every number the shop hands out is a prefix and the day, dated in Central
 * Time because that is the day the work was done: TSWS-J-122126 for a job,
 * TSWS-Q-122126 for a quote, TSWS-P-122126 for a proposal, TSWS-122126 for an
 * invoice and PS-122126 for a packing slip. The first of a day has no suffix,
 * the second gets -2.
 */
const PREFIX = {
  jobs: "TSWS-J",
  shopQuotes: "TSWS-Q",
  proposals: "TSWS-P",
  invoices: "TSWS",
  packingSlips: "PS",
} as const;
type Numbered = keyof typeof PREFIX;

function dateStamp(at: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "2-digit",
    day: "2-digit",
    year: "2-digit",
  }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("month")}${get("day")}${get("year")}`;
}

/** The next number for a day, given the numbers already used. One past the
 * highest, not a count, so deleting one never hands its number out twice while
 * a later one is still in use. */
export function nextNumberAfter(
  kind: Numbered,
  at: number,
  used: readonly string[],
): string {
  const base = `${PREFIX[kind]}-${dateStamp(at)}`;
  let highest = 0;
  for (const number of used) {
    if (number === base) highest = Math.max(highest, 1);
    else if (number.startsWith(`${base}-`)) {
      const count = Number(number.slice(base.length + 1));
      if (Number.isInteger(count)) highest = Math.max(highest, count);
    }
  }
  return highest === 0 ? base : `${base}-${highest + 1}`;
}

/** Mutations are serialized, so reading the day's numbers and writing the next
 * one cannot hand out a number twice. */
export async function nextNumber(
  ctx: Pick<MutationCtx, "db">,
  kind: Numbered,
  at: number,
): Promise<string> {
  const base = `${PREFIX[kind]}-${dateStamp(at)}`;
  const sameDay = await ctx.db
    // Proposals are rows among the quotes, with numbers of their own.
    .query(kind === "proposals" ? "shopQuotes" : kind)
    .withIndex("by_number", (q) =>
      q.gte("number", base).lt("number", `${base}~`),
    )
    .collect();
  return nextNumberAfter(
    kind,
    at,
    sameDay.map((row) => row.number),
  );
}
