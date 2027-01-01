/** The tables whose rows are only ever added. A function made with ./server.ts
 * can't change or remove one of them. A table with a field that is filled in
 * later, or whose old rows are cleaned up, doesn't belong here. */
export const GROW_ONLY = [
  "auditLog",
  "onboardingVersions",
  "payRates",
  "signChecks",
  "signConsents",
  "signCorrections",
  "signFiles",
  "signOpens",
  "signRecords",
  "signVersions",
  "signWithdrawals",
  "taxForms",
  "timeEdits",
  "timesheetApprovals",
] as const;
