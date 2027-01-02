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

// Most copies are made right after signing. This takes up the ones that weren't,
// until they have no tries left.
crons.hourly(
  "make missing signed copies",
  { minuteUTC: SWEEP_MINUTE },
  internal.signedCopies.sweep,
  {},
);

// An hour after the cleanup above, so it also sees what that removed.
crons.daily(
  "check signed files",
  { hourUTC: 10, minuteUTC: 0 },
  internal.signedFileCheck.start,
  {},
);

// A used ticket is gone at once. These are the ones nobody used.
crons.hourly(
  "delete ended read tickets",
  { minuteUTC: 15 },
  internal.fileReads.deleteEnded,
  {},
);

// Ask again for files that left the line, had no place or can be tried again.
crons.hourly(
  "ask to read video files",
  { minuteUTC: 55 },
  internal.fileJobs.askForAll,
  {},
);

// Every read plans the next one. This takes up what was left behind all the same.
crons.hourly(
  "start waiting file reads",
  { minuteUTC: 5 },
  internal.fileJobs.startNext,
  {},
);

// A quarter of an hour after `sweep`, so a copy it just made needs no email.
crons.hourly(
  "tell about late signed copies",
  { minuteUTC: 45 },
  internal.lateCopyEmails.send,
  {},
);

export default crons;
