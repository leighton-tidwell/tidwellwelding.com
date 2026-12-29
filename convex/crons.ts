import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
/** The minute of every hour at which `sweep` runs. */
const SWEEP_MINUTE = 30;

// 09:00 UTC is the middle of the night in Texas.
crons.daily(
  "delete abandoned uploads",
  { hourUTC: 9, minuteUTC: 0 },
  internal.uploads.deleteAbandoned,
  {},
);

// Most copies are made right after signing. This takes up the ones that weren't.
crons.hourly(
  "make missing signed copies",
  { minuteUTC: SWEEP_MINUTE },
  internal.signedCopies.sweep,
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
