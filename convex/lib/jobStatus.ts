import { v } from "convex/values";

/**
 * Where a job stands, in the order work usually moves. Pure, so the console
 * imports it for labels and filters.
 */
export const JOB_STATUSES = [
  "lead",
  "quoted",
  "won",
  "in_progress",
  "complete",
  "invoiced",
  "closed",
  "lost",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const jobStatusValidator = v.union(
  ...JOB_STATUSES.map((s) => v.literal(s)),
);

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  lead: "Lead",
  quoted: "Quoted",
  won: "Won",
  in_progress: "In progress",
  complete: "Complete",
  invoiced: "Invoiced",
  closed: "Closed",
  lost: "Lost",
};

/** J-0001 for seq 1. Wider numbers simply grow a digit. */
export function jobNumber(seq: number): string {
  return `J-${String(seq).padStart(4, "0")}`;
}
