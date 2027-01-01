/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accountEmails from "../accountEmails.js";
import type * as accounts from "../accounts.js";
import type * as adminQuotes from "../adminQuotes.js";
import type * as archive from "../archive.js";
import type * as auth from "../auth.js";
import type * as chat from "../chat.js";
import type * as crons from "../crons.js";
import type * as customers from "../customers.js";
import type * as emailTemplates from "../emailTemplates.js";
import type * as estimate from "../estimate.js";
import type * as estimateFallback from "../estimateFallback.js";
import type * as fieldLimits from "../fieldLimits.js";
import type * as fileJobs from "../fileJobs.js";
import type * as fileReads from "../fileReads.js";
import type * as history from "../history.js";
import type * as ics from "../ics.js";
import type * as invoiceLogo from "../invoiceLogo.js";
import type * as invoiceMath from "../invoiceMath.js";
import type * as invoicePdf from "../invoicePdf.js";
import type * as invoicePdfAction from "../invoicePdfAction.js";
import type * as invoicePdfData from "../invoicePdfData.js";
import type * as invoices from "../invoices.js";
import type * as jobs from "../jobs.js";
import type * as lateCopyEmails from "../lateCopyEmails.js";
import type * as lib_access from "../lib/access.js";
import type * as lib_accountLinks from "../lib/accountLinks.js";
import type * as lib_accountRules from "../lib/accountRules.js";
import type * as lib_archive from "../lib/archive.js";
import type * as lib_archiveAll from "../lib/archiveAll.js";
import type * as lib_audit from "../lib/audit.js";
import type * as lib_boxes from "../lib/boxes.js";
import type * as lib_consent from "../lib/consent.js";
import type * as lib_customers from "../lib/customers.js";
import type * as lib_dates from "../lib/dates.js";
import type * as lib_documentNumbers from "../lib/documentNumbers.js";
import type * as lib_documentStatus from "../lib/documentStatus.js";
import type * as lib_email from "../lib/email.js";
import type * as lib_emailIfAlike from "../lib/emailIfAlike.js";
import type * as lib_fileAttempts from "../lib/fileAttempts.js";
import type * as lib_fileTickets from "../lib/fileTickets.js";
import type * as lib_filesAreRead from "../lib/filesAreRead.js";
import type * as lib_financials from "../lib/financials.js";
import type * as lib_growOnly from "../lib/growOnly.js";
import type * as lib_jobStatus from "../lib/jobStatus.js";
import type * as lib_jobs from "../lib/jobs.js";
import type * as lib_lineItems from "../lib/lineItems.js";
import type * as lib_mergeLines from "../lib/mergeLines.js";
import type * as lib_milestones from "../lib/milestones.js";
import type * as lib_names from "../lib/names.js";
import type * as lib_onboarding from "../lib/onboarding.js";
import type * as lib_onboardingAssign from "../lib/onboardingAssign.js";
import type * as lib_onboardingCatalog from "../lib/onboardingCatalog.js";
import type * as lib_onboardingClose from "../lib/onboardingClose.js";
import type * as lib_onboardingDefaultLists from "../lib/onboardingDefaultLists.js";
import type * as lib_onboardingFiles from "../lib/onboardingFiles.js";
import type * as lib_onboardingGiveList from "../lib/onboardingGiveList.js";
import type * as lib_onboardingLock from "../lib/onboardingLock.js";
import type * as lib_onboardingLockNow from "../lib/onboardingLockNow.js";
import type * as lib_onboardingMessages from "../lib/onboardingMessages.js";
import type * as lib_onboardingUsualLists from "../lib/onboardingUsualLists.js";
import type * as lib_overview from "../lib/overview.js";
import type * as lib_paperAnswers from "../lib/paperAnswers.js";
import type * as lib_paperDrafts from "../lib/paperDrafts.js";
import type * as lib_paperJobs from "../lib/paperJobs.js";
import type * as lib_paperTrial from "../lib/paperTrial.js";
import type * as lib_paperWords from "../lib/paperWords.js";
import type * as lib_payRate from "../lib/payRate.js";
import type * as lib_permissions from "../lib/permissions.js";
import type * as lib_privateNumbers from "../lib/privateNumbers.js";
import type * as lib_proposalTerms from "../lib/proposalTerms.js";
import type * as lib_proposals from "../lib/proposals.js";
import type * as lib_punchLocation from "../lib/punchLocation.js";
import type * as lib_putAway from "../lib/putAway.js";
import type * as lib_quantity from "../lib/quantity.js";
import type * as lib_readFile from "../lib/readFile.js";
import type * as lib_reason from "../lib/reason.js";
import type * as lib_requestEstimate from "../lib/requestEstimate.js";
import type * as lib_resourceAccess from "../lib/resourceAccess.js";
import type * as lib_resources from "../lib/resources.js";
import type * as lib_server from "../lib/server.js";
import type * as lib_shopQuotes from "../lib/shopQuotes.js";
import type * as lib_signPapers from "../lib/signPapers.js";
import type * as lib_signRights from "../lib/signRights.js";
import type * as lib_signSwitches from "../lib/signSwitches.js";
import type * as lib_signing from "../lib/signing.js";
import type * as lib_siteAddress from "../lib/siteAddress.js";
import type * as lib_starterNow from "../lib/starterNow.js";
import type * as lib_starterTasks from "../lib/starterTasks.js";
import type * as lib_storedFile from "../lib/storedFile.js";
import type * as lib_timesheet from "../lib/timesheet.js";
import type * as lib_videoLength from "../lib/videoLength.js";
import type * as market from "../market.js";
import type * as noteLines from "../noteLines.js";
import type * as onboarding from "../onboarding.js";
import type * as onboardingChoices from "../onboardingChoices.js";
import type * as onboardingGroups from "../onboardingGroups.js";
import type * as onboardingLists from "../onboardingLists.js";
import type * as onboardingMessages from "../onboardingMessages.js";
import type * as onboardingMissing from "../onboardingMissing.js";
import type * as onboardingOpenFile from "../onboardingOpenFile.js";
import type * as onboardingProgress from "../onboardingProgress.js";
import type * as onboardingVideos from "../onboardingVideos.js";
import type * as overview from "../overview.js";
import type * as packingSlipPdf from "../packingSlipPdf.js";
import type * as packingSlipPdfAction from "../packingSlipPdfAction.js";
import type * as packingSlips from "../packingSlips.js";
import type * as paperCleaning from "../paperCleaning.js";
import type * as paperGiving from "../paperGiving.js";
import type * as paperHistory from "../paperHistory.js";
import type * as paperLoading from "../paperLoading.js";
import type * as paperLook from "../paperLook.js";
import type * as paperPublishing from "../paperPublishing.js";
import type * as paperSample from "../paperSample.js";
import type * as paperState from "../paperState.js";
import type * as paperTurn from "../paperTurn.js";
import type * as paperUpload from "../paperUpload.js";
import type * as paperWithdrawing from "../paperWithdrawing.js";
import type * as papers from "../papers.js";
import type * as pdfLayout from "../pdfLayout.js";
import type * as pdfText from "../pdfText.js";
import type * as people from "../people.js";
import type * as proposalMath from "../proposalMath.js";
import type * as proposalPages from "../proposalPages.js";
import type * as quotes from "../quotes.js";
import type * as rateLimits from "../rateLimits.js";
import type * as resourceTasks from "../resourceTasks.js";
import type * as resources from "../resources.js";
import type * as sessions from "../sessions.js";
import type * as settings from "../settings.js";
import type * as shopQuotes from "../shopQuotes.js";
import type * as signInLink from "../signInLink.js";
import type * as signedCopies from "../signedCopies.js";
import type * as signedCopyOpens from "../signedCopyOpens.js";
import type * as signedCopyPdf from "../signedCopyPdf.js";
import type * as signedFileCheck from "../signedFileCheck.js";
import type * as signing from "../signing.js";
import type * as signingAccount from "../signingAccount.js";
import type * as starterTasks from "../starterTasks.js";
import type * as timeClock from "../timeClock.js";
import type * as turnstile from "../turnstile.js";
import type * as uploadRules from "../uploadRules.js";
import type * as uploads from "../uploads.js";
import type * as w9Task from "../w9Task.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  accountEmails: typeof accountEmails;
  accounts: typeof accounts;
  adminQuotes: typeof adminQuotes;
  archive: typeof archive;
  auth: typeof auth;
  chat: typeof chat;
  crons: typeof crons;
  customers: typeof customers;
  emailTemplates: typeof emailTemplates;
  estimate: typeof estimate;
  estimateFallback: typeof estimateFallback;
  fieldLimits: typeof fieldLimits;
  fileJobs: typeof fileJobs;
  fileReads: typeof fileReads;
  history: typeof history;
  ics: typeof ics;
  invoiceLogo: typeof invoiceLogo;
  invoiceMath: typeof invoiceMath;
  invoicePdf: typeof invoicePdf;
  invoicePdfAction: typeof invoicePdfAction;
  invoicePdfData: typeof invoicePdfData;
  invoices: typeof invoices;
  jobs: typeof jobs;
  lateCopyEmails: typeof lateCopyEmails;
  "lib/access": typeof lib_access;
  "lib/accountLinks": typeof lib_accountLinks;
  "lib/accountRules": typeof lib_accountRules;
  "lib/archive": typeof lib_archive;
  "lib/archiveAll": typeof lib_archiveAll;
  "lib/audit": typeof lib_audit;
  "lib/boxes": typeof lib_boxes;
  "lib/consent": typeof lib_consent;
  "lib/customers": typeof lib_customers;
  "lib/dates": typeof lib_dates;
  "lib/documentNumbers": typeof lib_documentNumbers;
  "lib/documentStatus": typeof lib_documentStatus;
  "lib/email": typeof lib_email;
  "lib/emailIfAlike": typeof lib_emailIfAlike;
  "lib/fileAttempts": typeof lib_fileAttempts;
  "lib/fileTickets": typeof lib_fileTickets;
  "lib/filesAreRead": typeof lib_filesAreRead;
  "lib/financials": typeof lib_financials;
  "lib/growOnly": typeof lib_growOnly;
  "lib/jobStatus": typeof lib_jobStatus;
  "lib/jobs": typeof lib_jobs;
  "lib/lineItems": typeof lib_lineItems;
  "lib/mergeLines": typeof lib_mergeLines;
  "lib/milestones": typeof lib_milestones;
  "lib/names": typeof lib_names;
  "lib/onboarding": typeof lib_onboarding;
  "lib/onboardingAssign": typeof lib_onboardingAssign;
  "lib/onboardingCatalog": typeof lib_onboardingCatalog;
  "lib/onboardingClose": typeof lib_onboardingClose;
  "lib/onboardingDefaultLists": typeof lib_onboardingDefaultLists;
  "lib/onboardingFiles": typeof lib_onboardingFiles;
  "lib/onboardingGiveList": typeof lib_onboardingGiveList;
  "lib/onboardingLock": typeof lib_onboardingLock;
  "lib/onboardingLockNow": typeof lib_onboardingLockNow;
  "lib/onboardingMessages": typeof lib_onboardingMessages;
  "lib/onboardingUsualLists": typeof lib_onboardingUsualLists;
  "lib/overview": typeof lib_overview;
  "lib/paperAnswers": typeof lib_paperAnswers;
  "lib/paperDrafts": typeof lib_paperDrafts;
  "lib/paperJobs": typeof lib_paperJobs;
  "lib/paperTrial": typeof lib_paperTrial;
  "lib/paperWords": typeof lib_paperWords;
  "lib/payRate": typeof lib_payRate;
  "lib/permissions": typeof lib_permissions;
  "lib/privateNumbers": typeof lib_privateNumbers;
  "lib/proposalTerms": typeof lib_proposalTerms;
  "lib/proposals": typeof lib_proposals;
  "lib/punchLocation": typeof lib_punchLocation;
  "lib/putAway": typeof lib_putAway;
  "lib/quantity": typeof lib_quantity;
  "lib/readFile": typeof lib_readFile;
  "lib/reason": typeof lib_reason;
  "lib/requestEstimate": typeof lib_requestEstimate;
  "lib/resourceAccess": typeof lib_resourceAccess;
  "lib/resources": typeof lib_resources;
  "lib/server": typeof lib_server;
  "lib/shopQuotes": typeof lib_shopQuotes;
  "lib/signPapers": typeof lib_signPapers;
  "lib/signRights": typeof lib_signRights;
  "lib/signSwitches": typeof lib_signSwitches;
  "lib/signing": typeof lib_signing;
  "lib/siteAddress": typeof lib_siteAddress;
  "lib/starterNow": typeof lib_starterNow;
  "lib/starterTasks": typeof lib_starterTasks;
  "lib/storedFile": typeof lib_storedFile;
  "lib/timesheet": typeof lib_timesheet;
  "lib/videoLength": typeof lib_videoLength;
  market: typeof market;
  noteLines: typeof noteLines;
  onboarding: typeof onboarding;
  onboardingChoices: typeof onboardingChoices;
  onboardingGroups: typeof onboardingGroups;
  onboardingLists: typeof onboardingLists;
  onboardingMessages: typeof onboardingMessages;
  onboardingMissing: typeof onboardingMissing;
  onboardingOpenFile: typeof onboardingOpenFile;
  onboardingProgress: typeof onboardingProgress;
  onboardingVideos: typeof onboardingVideos;
  overview: typeof overview;
  packingSlipPdf: typeof packingSlipPdf;
  packingSlipPdfAction: typeof packingSlipPdfAction;
  packingSlips: typeof packingSlips;
  paperCleaning: typeof paperCleaning;
  paperGiving: typeof paperGiving;
  paperHistory: typeof paperHistory;
  paperLoading: typeof paperLoading;
  paperLook: typeof paperLook;
  paperPublishing: typeof paperPublishing;
  paperSample: typeof paperSample;
  paperState: typeof paperState;
  paperTurn: typeof paperTurn;
  paperUpload: typeof paperUpload;
  paperWithdrawing: typeof paperWithdrawing;
  papers: typeof papers;
  pdfLayout: typeof pdfLayout;
  pdfText: typeof pdfText;
  people: typeof people;
  proposalMath: typeof proposalMath;
  proposalPages: typeof proposalPages;
  quotes: typeof quotes;
  rateLimits: typeof rateLimits;
  resourceTasks: typeof resourceTasks;
  resources: typeof resources;
  sessions: typeof sessions;
  settings: typeof settings;
  shopQuotes: typeof shopQuotes;
  signInLink: typeof signInLink;
  signedCopies: typeof signedCopies;
  signedCopyOpens: typeof signedCopyOpens;
  signedCopyPdf: typeof signedCopyPdf;
  signedFileCheck: typeof signedFileCheck;
  signing: typeof signing;
  signingAccount: typeof signingAccount;
  starterTasks: typeof starterTasks;
  timeClock: typeof timeClock;
  turnstile: typeof turnstile;
  uploadRules: typeof uploadRules;
  uploads: typeof uploads;
  w9Task: typeof w9Task;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
  resend: import("@convex-dev/resend/_generated/component.js").ComponentApi<"resend">;
};
