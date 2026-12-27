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

// Midnight in Texas is 05:00 UTC in summer and 06:00 UTC in winter.
crons.hourly(
  "save which day it is",
  { minuteUTC: 5 },
  internal.onboardingDay.saveToday,
  {},
);

export default crons;
