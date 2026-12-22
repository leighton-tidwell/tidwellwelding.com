import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// 09:00 UTC is the middle of the night in Texas.
crons.daily(
  "delete abandoned uploads",
  { hourUTC: 9, minuteUTC: 0 },
  internal.uploads.deleteAbandoned,
  {},
);

export default crons;
