import { v } from "convex/values";
import { estimateSchema } from "../estimate";

/** The AI draft on a website request, as the console renders it. Stored as
 * v.any(), so the shape is enforced here at read time: a row written by an
 * older estimator, or one whose draft was truncated, comes back as null
 * instead of crashing the page. */
export const estimateValidator = v.object({
  title: v.string(),
  summary: v.string(),
  lineItems: v.array(
    v.object({ task: v.string(), crew: v.number(), hours: v.number() }),
  ),
  hoursLow: v.number(),
  hoursHigh: v.number(),
  dollarsLow: v.number(),
  dollarsHigh: v.number(),
  confidence: v.union(v.literal("high"), v.literal("medium"), v.literal("low")),
  questions: v.array(v.string()),
});

/** snake_case on the wire from the model, camelCase everywhere in the app. */
export function readEstimate(
  raw: unknown,
): typeof estimateValidator.type | null {
  if (raw === undefined || raw === null) return null;
  const parsed = estimateSchema.safeParse(raw);
  if (!parsed.success) return null;
  const e = parsed.data;
  return {
    title: e.title,
    summary: e.summary,
    lineItems: e.line_items.map((line) => ({
      task: line.task,
      crew: line.crew,
      hours: line.hours,
    })),
    hoursLow: e.hours_low,
    hoursHigh: e.hours_high,
    dollarsLow: e.dollars_low,
    dollarsHigh: e.dollars_high,
    confidence: e.confidence,
    questions: e.questions,
  };
}
