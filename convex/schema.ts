import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { archiveFields } from "./lib/archive";
import { quoteStatusValidator } from "./lib/documentStatus";
import { jobStatusValidator } from "./lib/jobStatus";
import { lineItemValidator, slipLineValidator } from "./lib/lineItems";
import {
  assignmentStateValidator,
  audienceValidator,
  fileFailure,
  filePart,
  messageKindValidator,
  taskKindValidator,
  workTypeValidator,
} from "./lib/onboarding";
import { permissionValidator, roleValidator } from "./lib/permissions";
import { proposalValidator } from "./lib/proposals";
import { termsValidator } from "./lib/proposalTerms";
import { storedPunchLocationValidator } from "./lib/punchLocation";
import { reasonValidator } from "./lib/reason";
import { RESOURCE_TOPICS } from "./lib/resources";
import {
  signAct,
  signInvitedBy,
  signLoadReason,
  signPaperWords,
  signWithdrawReason,
} from "./lib/signPapers";
import { starterKeyValidator } from "./lib/starterTasks";
import { signCopyProblem } from "./signedCopies";

/** One stored file, fixed: the hash and size are of exactly what is under `key`. */
const pinnedFile = v.object({
  key: v.string(),
  sha256: v.string(),
  bytes: v.number(),
});
/** Only a resource's version has a key alone: the file is the resource's own.
 * `requireFiles` in lib/onboardingCatalog.ts refuses any other without both. */
const versionFile = v.union(pinnedFile, v.object({ key: v.string() }));
/** How many rows were looked at, and how many of their files aren't in storage or
 * don't match. */
const fileCount = v.object({
  checked: v.number(),
  missing: v.number(),
  changed: v.number(),
});

export default defineSchema({
  // What a visitor sent through the website's quote form. The shop's own priced
  // quote is a `shopQuotes` row.
  quoteRequests: defineTable({
    ...archiveFields,
    requestId: v.string(),
    name: v.string(),
    company: v.optional(v.string()),
    phone: v.string(),
    email: v.optional(v.string()),
    job: v.object({
      type: v.string(),
      material: v.optional(v.string()),
      desc: v.string(),
      dims: v.optional(v.string()),
      thickness: v.optional(v.string()),
      quantity: v.optional(v.string()),
      timeline: v.optional(v.string()),
      location: v.optional(v.string()),
      compQuote: v.optional(v.string()),
      photoNames: v.optional(v.array(v.string())),
    }),
    // Uploaded photos (any job) and drawings or CAD files (CNC). Older rows
    // only have photoNames. kind "competitor" marks the other shop's quote.
    files: v.optional(
      v.array(
        v.object({
          storageId: v.id("_storage"),
          name: v.string(),
          contentType: v.string(),
          size: v.number(),
          kind: v.optional(v.literal("competitor")),
        }),
      ),
    ),
    // AI draft estimate JSON (validated loosely; shape enforced at read time).
    estimate: v.optional(v.any()),
    slot: v.string(),
    status: v.string(),
    // Set when the operator saves this request as a customer. Optional because
    // every row written before the request inbox could link the two has none.
    customerId: v.optional(v.id("customers")),
    // The job this request opened. Optional: a request nobody has saved as a
    // customer yet is still a lead in the inbox, not a job.
    jobId: v.optional(v.id("jobs")),
    createdAt: v.number(),
  })
    .index("by_createdAt", ["createdAt"])
    .index("by_requestId", ["requestId"])
    .index("by_job", ["jobId"])
    .index("by_customer", ["customerId"]),

  /**
   * Submissions that did not persist as requests: verification refused, a cap
   * rejected, the rate limiter, anything. Recorded only when there is a way
   * to reach the person (a 10-digit phone or a valid email), so a lost lead
   * is still callable and the failure rate is measurable.
   *
   * A table of its own, never a status on `quoteRequests`: nothing that lists the
   * owner's real requests can start showing unverified attempts as though
   * they were confirmed. Every field but the reason is optional — the attempt
   * failed, so any of them may be missing or malformed. Values are clipped
   * before they are written. Rows are pruned 90 days after they land.
   */
  failedQuotes: defineTable({
    requestId: v.optional(v.string()),
    name: v.optional(v.string()),
    company: v.optional(v.string()),
    phone: v.optional(v.string()),
    email: v.optional(v.string()),
    job: v.optional(
      v.object({
        type: v.optional(v.string()),
        material: v.optional(v.string()),
        desc: v.optional(v.string()),
        dims: v.optional(v.string()),
        thickness: v.optional(v.string()),
        quantity: v.optional(v.string()),
        timeline: v.optional(v.string()),
        location: v.optional(v.string()),
        compQuote: v.optional(v.string()),
        photoNames: v.optional(v.array(v.string())),
      }),
    ),
    slot: v.optional(v.string()),
    sessionId: v.optional(v.string()),
    /** The message the visitor was shown, or the error text when there was
     * none. Says which check rejected the attempt. */
    reason: v.string(),
    /** Whether a Turnstile token was sent at all, which separates "clicked
     * before the widget solved" from "token rejected". */
    tokenPresent: v.boolean(),
    createdAt: v.number(),
  }).index("by_createdAt", ["createdAt"]),

  contactMessages: defineTable({
    name: v.string(),
    email: v.string(),
    phone: v.optional(v.string()),
    subject: v.optional(v.string()),
    message: v.string(),
    createdAt: v.number(),
  }).index("by_createdAt", ["createdAt"]),

  chatThreads: defineTable({
    sessionId: v.string(),
    createdAt: v.number(),
    messageCount: v.number(),
  }).index("by_sessionId", ["sessionId"]),

  chatMessages: defineTable({
    threadId: v.id("chatThreads"),
    role: v.union(v.literal("user"), v.literal("assistant")),
    text: v.string(),
    contact: v.optional(v.boolean()),
    createdAt: v.number(),
  }).index("by_thread", ["threadId"]),

  // Sessions that passed a Turnstile check recently. Lets submitQuote accept a
  // recently verified session without a second token.
  verifiedSessions: defineTable({
    sessionId: v.string(),
    expiresAt: v.number(),
  }).index("by_sessionId", ["sessionId"]),

  // Researched material-price snapshot injected into estimator prompts. One
  // web-search-enabled refresh per day (lazy), never one per quote.
  marketSnapshots: defineTable({
    content: v.string(),
    createdAt: v.number(),
    refreshRequestedAt: v.optional(v.number()),
  }).index("by_createdAt", ["createdAt"]),

  // Shop settings, one row for each key. They live in the database, never in
  // code, so the admin console can edit them without a deploy. The labor rate is
  // confidential: only settings.shop or financials.write can query it. The
  // server also reads it to price a quote made from a request, and for the AI
  // estimate.
  shopSettings: defineTable({
    key: v.string(),
    numberValue: v.optional(v.number()),
    /** What a new proposal starts with. */
    proposalDefaults: v.optional(
      v.object({ terms: termsValidator, daysToPay: v.number() }),
    ),
    /** Whether open onboarding tasks will lock the console. No row, two rows,
     * or anything but true, means off. Only `lockIsOn` (lib/onboardingLock.ts)
     * reads it, and nothing sets it yet. */
    onboardingLock: v.optional(v.boolean()),
    /** Nothing writes or reads this any more. It stays because a stored row may
     * still have it, and Convex refuses a schema that doesn't fit its rows. */
    onboardingDay: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // Full AI drafts (including dollars the customer may not have been shown on
  // low confidence) so the owner email always carries the numbers.
  // jobType keys the draft so a quote never carries a draft for another job
  // type. Optional: rows written before it existed have none and never match.
  estimateDrafts: defineTable({
    sessionId: v.string(),
    jobType: v.optional(v.string()),
    estimate: v.any(),
    createdAt: v.number(),
  }).index("by_sessionId", ["sessionId", "createdAt"]),

  // --- Admin console -------------------------------------------------------
  // Staff accounts. There is deliberately no public registration path: people
  // are invited by someone holding users.invite (convex/people.ts), and the
  // first owner or developer is created by hand through auth:createAdminUser.
  adminUsers: defineTable({
    email: v.string(),
    name: v.optional(v.string()),
    // Optional because the accounts that predate roles carry none, and Convex
    // rejects a schema that existing rows don't match. A row with no role gets
    // no access (convex/lib/access.ts); people:assignMissingRoles fills it in on the
    // production deploy. Make this required once that has run in production.
    // Every account created since carries a role.
    role: v.optional(roleValidator),
    // Missing on those same legacy rows; derived from passwordSetAt until then.
    status: v.optional(
      v.union(
        v.literal("invited"),
        v.literal("active"),
        v.literal("deactivated"),
      ),
    ),
    supervisorId: v.optional(v.id("adminUsers")),
    phone: v.optional(v.string()),
    title: v.optional(v.string()),
    hiredAt: v.optional(v.number()),
    // Missing means nobody has said yet. `workTypeOf` says what counts then. A
    // role change to employee, manager or hr fills in contractor
    // (docs/onboarding-work-type.md).
    workType: v.optional(workTypeValidator),
    // When they were given all starter tasks, by server time, and the role and
    // work type those were for. Nothing writes it yet, and only
    // `markIfOnboarded` reads it (docs/onboarding-due-dates.md).
    starterList: v.optional(
      v.object({
        at: v.number(),
        role: roleValidator,
        workType: workTypeValidator,
      }),
    ),
    // Server time at which they finished onboarding. Set once, only by
    // `markIfOnboarded` (lib/onboarding.ts), which needs `starterList`. Read
    // only there and by `closesFor` (lib/onboardingLock.ts).
    onboardedAt: v.optional(v.number()),
    passwordHash: v.optional(v.string()),
    passwordSalt: v.optional(v.string()),
    // When the current password was chosen. A set-password link works only while
    // this is what it was when the link was made (setupTokens.passwordSetAt).
    passwordSetAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_email", ["email"])
    .index("by_supervisor", ["supervisorId"]),

  // One-time set-password links. Only the hash is stored, so reading the table
  // does not yield a usable link. Burned by stamping usedAt: using one burns
  // every link of that person, and a new invite burns the older ones.
  setupTokens: defineTable({
    tokenHash: v.string(),
    userId: v.id("adminUsers"),
    // Optional: links minted before invites and resets were told apart.
    purpose: v.optional(v.union(v.literal("invite"), v.literal("reset"))),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    createdAt: v.number(),
    // The account's passwordSetAt when a reset was made. Missing when it had no
    // password then, on invites, and on links from before this was kept.
    passwordSetAt: v.optional(v.number()),
    // Missing on links from before this was kept.
    sentBy: v.optional(v.union(v.id("adminUsers"), v.literal("command line"))),
    // Its email surely never went out, so it counts toward no limit.
    notSent: v.optional(v.boolean()),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_user", ["userId"])
    .index("by_sender", ["sentBy", "createdAt"]),

  // Per-user exceptions on top of a role: one grant or deny of one permission.
  // Deny wins. Rules are in convex/lib/permissions.ts.
  permissionOverrides: defineTable({
    userId: v.id("adminUsers"),
    permission: permissionValidator,
    effect: v.union(v.literal("grant"), v.literal("deny")),
    reason: v.string(),
    grantedBy: v.id("adminUsers"),
    expiresAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_user", ["userId"]),

  // Every change to a person, role, override or supervisor, every record
  // archived or restored, every change of a quote's or invoice's status or of
  // what was paid, every invoice made, every change to the price, milestones or
  // terms of a quote or proposal that has been sent, every change of what new
  // proposals start with, every resource added, changed or deleted, and every
  // onboarding task made, renamed, retired, brought back, replaced, given a new
  // version, given to a person, started, finished or closed, every message
  // about one sent or handled, or whose text was removed, and every change of
  // the task behind a starter key.
  // Append-only.
  // convex/history.ts shows a record's own rows to whoever can read the record,
  // so nothing they may not see goes in here.
  auditLog: defineTable({
    // Missing for changes made by a migration or the CLI.
    actorId: v.optional(v.id("adminUsers")),
    action: v.string(),
    /** The person it was done to. A change of the shop's settings and a
     * withdrawn paper have neither this nor a record. */
    targetId: v.optional(v.id("adminUsers")),
    /** The job, quote, invoice, slip, request, customer, resource or
     * onboarding task it was done to. */
    recordId: v.optional(v.string()),
    before: v.optional(v.any()),
    after: v.optional(v.any()),
    /** Why, for a change that has to say so. */
    reason: v.optional(reasonValidator),
    at: v.number(),
  })
    .index("by_target", ["targetId", "at"])
    .index("by_target_action", ["targetId", "action", "at"])
    .index("by_record", ["recordId", "at"])
    .index("by_action", ["action", "at"])
    .index("by_at", ["at"]),

  // Who is signed in. Only the hash of the token is stored, so reading the
  // table does not yield a sign-in.
  adminSessions: defineTable({
    tokenHash: v.string(),
    userId: v.id("adminUsers"),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_user", ["userId"]),

  // Sign-in links sent by email (auth:requestSignInLink). A row starts as a
  // place held for one email. Only the hash of the link's code is stored, so
  // reading the table does not yield a usable link.
  signInLinks: defineTable({
    userId: v.id("adminUsers"),
    /** Missing until the email is about to be sent, and after a refused one. */
    tokenHash: v.optional(v.string()),
    expiresAt: v.number(),
    /** No other sign-in link is emailed to this account before then. */
    nextEmailAt: v.number(),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_user", ["userId"]),

  // How-to videos, PDFs and links for the crew. Deleted for good, not archived.
  resources: defineTable({
    kind: v.union(v.literal("video"), v.literal("pdf"), v.literal("link")),
    name: v.string(),
    description: v.optional(v.string()),
    topic: v.union(...RESOURCE_TOPICS.map((t) => v.literal(t))),
    /** The video or PDF. All three are keys in the R2 bucket. */
    file: v.optional(v.string()),
    captions: v.optional(v.string()),
    cover: v.optional(v.string()),
    url: v.optional(v.string()),
    /** How long the video runs. */
    seconds: v.optional(v.number()),
    /** Whose music or pictures it uses. */
    credit: v.optional(v.string()),
    // Who sees it, besides everyone with `resources.manage`.
    roles: v.array(roleValidator),
    people: v.array(v.id("adminUsers")),
    createdBy: v.id("adminUsers"),
    updatedAt: v.number(),
  })
    .index("by_file", ["file"])
    .index("by_captions", ["captions"])
    .index("by_cover", ["cover"]),

  // --- Required onboarding -------------------------------------------------
  // Five screens use these: a person's own list, the page of one task there, a
  // person's page in People, the page of one of that person's tasks, and Tasks
  // and documents. Tasks and versions are made in lib/onboardingCatalog.ts:
  // saving a video in Resources makes them, `resourceTasks.makeMissing` does for
  // videos from before that, and no public function makes one for a document
  // yet.
  // lib/onboardingAssign.ts gives tasks to people and starts a video, and
  // convex/onboardingVideos.ts checks that it was watched. No row here is ever
  // deleted, except in `fileReadTickets`. A database can still hold rows of the
  // tables that were here, `onboardingCopies` and `onboardingVideoLengths`.
  // Nothing reads them, so don't use those names again.

  // The catalog: one thing people can be asked to do.
  onboardingTasks: defineTable({
    /** Never changes after the task is made. */
    kind: taskKindValidator,
    title: v.string(),
    /** The video in Resources this task points at, at most one task for each.
     * Only `saveResourceTask` sets it, and it never changes. */
    resourceId: v.optional(v.id("resources")),
    /** Who a document is for. Never changes after the task is made. Only a
     * video has none; `documentFits` refuses a document without it. */
    audience: v.optional(audienceValidator),
    /** False: retired. Can't be assigned or given out from a usual list until
     * brought back. The W-9 is never retired. True can still be retired, when
     * its video is gone from Resources: `isInUse` (lib/onboardingCatalog.ts)
     * says. */
    active: v.boolean(),
    /** The document that took this one's place, because this one was published
     * with the wrong mark. Set once, never changed or cleared. */
    replacedBy: v.optional(v.id("onboardingTasks")),
    /** Set in the same mutation that makes the task. */
    currentVersion: v.optional(v.id("onboardingVersions")),
    createdBy: v.id("adminUsers"),
    updatedAt: v.number(),
  }).index("by_resource", ["resourceId"]),

  // What a task was at one moment. Never patched, and the only row that pins a
  // document's bytes.
  onboardingVersions: defineTable({
    taskId: v.id("onboardingTasks"),
    /** 1, 2, 3... */
    number: v.number(),
    title: v.string(),
    /** "resources" for a video, in that R2 bucket. "signing" for a document,
     * which is in Convex file storage, not in a bucket. */
    bucket: v.union(v.literal("resources"), v.literal("signing")),
    file: versionFile,
    // The rest is for videos only.
    captions: v.optional(versionFile),
    cover: v.optional(versionFile),
    /** What a browser said, not proof of how long it is. */
    seconds: v.optional(v.number()),
    /** Where it came from. That row may be gone later. */
    resourceId: v.optional(v.id("resources")),
    createdBy: v.id("adminUsers"),
    createdAt: v.number(),
  })
    .index("by_task", ["taskId", "number"])
    // A document's key is its file's storage ID, so that the cleanup in
    // convex/uploads.ts can find it here and keep the file.
    .index("by_file", ["file.key"])
    .index("by_captions", ["captions.key"])
    .index("by_cover", ["cover.key"])
    // Every version with one file. Not there on every video.
    .index("by_sha256", ["file.sha256"]),

  // Lets the site read one piece of a version's file, once
  // (docs/onboarding-video-files.md). `readFile` requests each ticket through
  // `makeTicket`, which calls `saveTicket` in fileReads.ts.
  fileReadTickets: defineTable({
    /** SHA-256 of the ticket. The ticket itself is never stored. */
    hash: v.string(),
    endsAt: v.number(),
    versionId: v.id("onboardingVersions"),
    part: filePart,
    /** The first and last byte of the piece. */
    first: v.number(),
    last: v.number(),
    /** What the file's etag has to be, without quotes. None: any will do. */
    etag: v.optional(v.string()),
    /** Which run, and which attempt in it, the piece is for. */
    run: v.number(),
    attempt: v.number(),
    /** Who asked for the read, copied from the file's row. */
    askedBy: v.optional(v.id("adminUsers")),
  })
    .index("by_hash", ["hash"])
    .index("by_version_part", ["versionId", "part"])
    .index("by_end", ["endsAt"]),

  // What a new person gets, at most one row for each role and work type. No row
  // means nothing.
  onboardingDefaults: defineTable({
    role: roleValidator,
    workType: workTypeValidator,
    /** In order, no repeats, at most 50. */
    taskIds: v.array(v.id("onboardingTasks")),
    updatedAt: v.number(),
  }).index("by_role_type", ["role", "workType"]),

  // Which task stands behind each starter key, at most one row for each. Only
  // `starterTasks.setTask`, run by hand, writes it. Besides that, only `isStarter`
  // (lib/onboardingCatalog.ts) reads it yet: for a task that is retired, replaced
  // or loses its video (docs/onboarding-starter-tasks.md), and for whether a
  // document to sign can be stopped (`changeOf` in paperState.ts).
  onboardingStarterTasks: defineTable({
    key: starterKeyValidator,
    taskId: v.id("onboardingTasks"),
    updatedAt: v.number(),
  }),

  // One person has to do one version of one task. Only an open one can change. The
  // first start of a resource's video sets its version and start time
  // (`startVideo` in lib/onboardingAssign.ts), and a refusal can be recorded while
  // it is open, so the row can change more than once. It ends once: endAssignment
  // makes the ending and saveEnding saves it (lib/onboarding.ts).
  onboardingAssignments: defineTable({
    userId: v.id("adminUsers"),
    taskId: v.id("onboardingTasks"),
    /** For a resource's task: the current one when it was given, until the
     * person starts it. Their first start sets it, with `startedAt`, to the
     * current one of then, and it never changes again. For every other task:
     * fixed when assigned. */
    versionId: v.id("onboardingVersions"),
    kind: taskKindValidator,
    order: v.number(),
    assignedBy: v.id("adminUsers"),
    assignedAt: v.number(),
    /** Server time of the first start. Read only by `isStarted`
     * (lib/onboardingAssign.ts): a video from before it has only a row in
     * `onboardingWatches`. */
    startedAt: v.optional(v.number()),
    /** Missing means required. Read only by `isRequired`
     * (lib/onboarding.ts). */
    required: v.optional(v.boolean()),
    /** Server time at which an open optional video became required. Missing on
     * every other row. Only `mine` tells it, as `givenAt`. */
    requiredSince: v.optional(v.number()),
    /** The last day to do it, "YYYY-MM-DD" on the shop's calendar. Missing
     * means no date. Saved by lib/onboardingAssign.ts and onboardingGroups.ts
     * (docs/onboarding-due-dates.md). */
    dueOn: v.optional(v.string()),
    state: assignmentStateValidator,
    /** Server time, only with "done". */
    finishedAt: v.optional(v.number()),
    /** They would not sign. Recorded while still open, and does not end it. */
    refusal: v.optional(
      v.object({
        by: v.id("adminUsers"),
        at: v.number(),
        /** The day it was given to them, and how. */
        givenOn: v.number(),
        how: v.union(v.literal("screen"), v.literal("paper")),
        /** Never the account of who recorded it or who it is about. A name
         * is for somebody with no account, at most 200 characters. */
        witness: v.union(
          v.object({ userId: v.id("adminUsers") }),
          v.object({ name: v.string() }),
        ),
      }),
    ),
    /** How it ended without being done here: "paper", "declined", "waived". */
    ended: v.optional(
      v.object({
        by: v.id("adminUsers"),
        at: v.number(),
        /** Required for "declined" and "waived". */
        reason: v.optional(v.string()),
        /** The date on the page. Required for "paper". */
        signedOn: v.optional(v.number()),
      }),
    ),
  })
    .index("by_user_state", ["userId", "state"])
    .index("by_user_task", ["userId", "taskId"])
    .index("by_task_version", ["taskId", "versionId"])
    .index("by_version_state", ["versionId", "state"])
    .index("by_kind", ["kind"]),

  // What somebody told HR about an open task of theirs. It never changes the
  // task, and only convex/lib/onboardingMessages.ts writes it. Only two
  // things change one: marking it handled, and removing its text.
  // Nothing deletes one: who may close the task depends on it
  // (lib/onboardingClose.ts).
  onboardingMessages: defineTable({
    userId: v.id("adminUsers"),
    assignmentId: v.id("onboardingAssignments"),
    kind: messageKindValidator,
    /** Plain text, at most 500 characters. A question always has one, unless
     * it was removed. */
    text: v.optional(v.string()),
    /** When the text was removed. auditLog has by whom. */
    textRemovedAt: v.optional(v.number()),
    at: v.number(),
    /** Set together, once. */
    handledAt: v.optional(v.number()),
    handledBy: v.optional(v.id("adminUsers")),
  })
    .index("by_assignment", ["assignmentId", "kind", "at"])
    .index("by_user", ["userId", "at"])
    .index("by_handled", ["handledAt", "at"]),

  // How far somebody got in an assigned video, at most one row for each
  // assignment. Only convex/onboardingVideos.ts writes it.
  onboardingWatches: defineTable({
    assignmentId: v.id("onboardingAssignments"),
    /** Whose it is, copied from the assignment. */
    userId: v.id("adminUsers"),
    /** True on the one video a person started last. No other one counts. */
    playing: v.boolean(),
    /** Everything up to here has had time to play. Never goes down. */
    furthestMs: v.number(),
    /** Which start of this video counts: the newest. 1, 2, 3... */
    play: v.number(),
    /** The last report taken from that play, 0 for none, with the place it
     * counted as (which can be before the one it gave) and the server's time. */
    report: v.number(),
    positionMs: v.number(),
    reportedAt: v.number(),
  })
    .index("by_assignment", ["assignmentId"])
    .index("by_user_playing", ["userId", "playing"]),

  // What the server read of one file of a video's version, at most one row for
  // each key. No row counts as waiting. Only lib/fileAttempts.ts writes it.
  // `filesAreRead` (lib/filesAreRead.ts) is still off, so only `fileJobs.tryOne`,
  // run by hand, has a file read. Until all files of a video are read, it can't be
  // given as required or started.
  // lib/onboardingFiles.ts says when a version's files are ready (`filesStateOf`)
  // and how long its video is (`lengthOf`). The site's server never sends the etag
  // to a browser. `onboardingOpenFile.openFile` gives it to that server with the
  // size, for the caller's own video, and only the size goes on, in the headers of
  // the file.
  onboardingFiles: defineTable({
    key: v.string(),
    state: v.union(
      v.literal("waiting"),
      v.literal("ready"),
      v.literal("failed"),
    ),
    // The rest is there only once it is known.
    /** Without the quotes around it that a header has. */
    etag: v.optional(v.string()),
    /** In bytes. */
    size: v.optional(v.number()),
    /** Of a video only, and the one length that counts. */
    lengthMs: v.optional(v.number()),
    readAt: v.optional(v.number()),
    /** The number of its newest run, also while that is still in line. */
    run: v.optional(v.number()),
    /** Which attempt of that run is going on, or was the last, and when it ends.
     * Another one, or one from its end on, gets no ticket and saves nothing.
     * `endsAt` is there only while the attempt holds a place, or when nothing
     * ended it in time. */
    attempt: v.optional(v.number()),
    endsAt: v.optional(v.number()),
    /** From when it is in line for a place, which can be later than now. Only
     * there while it is. */
    inLineSince: v.optional(v.number()),
    /** Who asked for the run, and the version and part it reads the file for. */
    askedBy: v.optional(v.id("adminUsers")),
    versionId: v.optional(v.id("onboardingVersions")),
    part: v.optional(filePart),
    /** Why it failed. One of these codes only, never a key, an address or the
     * text of an error. */
    reason: v.optional(fileFailure),
    /** When it failed. */
    failedAt: v.optional(v.number()),
  })
    .index("by_key", ["key"])
    .index("by_end", ["endsAt"])
    .index("by_line", ["inLineSince"]),

  // Whether people may sign W-9s here. One row at most. No row, or anything but
  // true, means off. Nothing writes it yet. convex/lib/signSwitches.ts reads it.
  signSettings: defineTable({
    w9On: v.optional(v.boolean()),
    updatedBy: v.id("adminUsers"),
    updatedAt: v.number(),
  }),

  // Someone gave their right password again, in this session. Rows are only ever
  // added. With an assignment, it was for that document, opened that one time, and
  // convex/lib/signing.ts says when it still counts. Without one, it counts for
  // no document.
  signChecks: defineTable({
    userId: v.id("adminUsers"),
    /** The session's row, never its token or the token's hash. */
    sessionId: v.id("adminSessions"),
    checkedAt: v.number(),
    /** The document it was given for. Set together with `releaseId`. */
    assignmentId: v.optional(v.id("onboardingAssignments")),
    /** The newest release of that document to this session at that moment. */
    releaseId: v.optional(v.id("signOpens")),
  }).index("by_session", ["sessionId", "checkedAt"]),

  // What signing one version of a document means, at most one row for each. Rows
  // are only ever added, by `makePaperTask` (convex/lib/onboardingCatalog.ts) with
  // the version itself. The index doesn't stop a second row, so whoever adds one
  // has to check. The file is pinned on the onboardingVersions row only.
  signVersions: defineTable({
    versionId: v.id("onboardingVersions"),
    act: signAct,
    /** The exact words they sign under. */
    statement: v.string(),
    /** As printed on the document, such as "1.0". Not our version number. */
    editionLabel: v.string(),
    /** The date printed on it, in milliseconds. Not when we added it. */
    editionDate: v.number(),
    /** How many pages the file has. */
    pages: v.number(),
    /** The consent wording in the sample that was approved. The version is opened,
     * signed and given only while this is the current one. */
    consentVersion: v.string(),
    consentSha256: v.string(),
  }).index("by_version", ["versionId"]),

  // The server released a document's file to one session. Rows are only ever
  // added, by `open` (convex/papers.ts). It doesn't say that anybody read it.
  signOpens: defineTable({
    userId: v.id("adminUsers"),
    assignmentId: v.id("onboardingAssignments"),
    versionId: v.id("onboardingVersions"),
    /** The session's row, never its token or the token's hash. */
    sessionId: v.id("adminSessions"),
    releasedAt: v.number(),
  }).index("by_release", [
    "sessionId",
    "userId",
    "assignmentId",
    "versionId",
    "releasedAt",
  ]),

  // One signature, with copies of what it was made under, so that it says the
  // same whatever happens to those rows. At most one for each assignment. Rows
  // are only ever added, by `saveSignature` (convex/lib/signing.ts).
  signRecords: defineTable({
    userId: v.id("adminUsers"),
    assignmentId: v.id("onboardingAssignments"),
    versionId: v.id("onboardingVersions"),
    /** When they signed, server time. */
    signedAt: v.number(),
    /** Which fields a row has. Goes up when they change, once there are rows. */
    schemaVersion: v.literal(1),
    /** Of the signature page these texts were checked for
     * (src/lib/signed-pdf/page-texts.ts). Always there on a new row. */
    layoutVersion: v.optional(v.number()),
    /** The fingerprint of those texts. Without it no lasting copy is made.
     * Always there on a new row. */
    textsSha256: v.optional(v.string()),
    /** The account's as it was then. No name: it had none. */
    accountEmail: v.string(),
    accountName: v.optional(v.string()),
    /** Exactly as typed. */
    typedName: v.string(),
    /** Of the document's file. */
    sha256: v.string(),
    act: signAct,
    statement: v.string(),
    consentVersion: v.string(),
    consentWording: v.string(),
    /** When the file was last released to this session. */
    releasedAt: v.number(),
    passwordCheckedAt: v.number(),
    // What `SignerEvidence` says each of these means.
    sessionId: v.id("adminSessions"),
    sessionStartedAt: v.number(),
    passwordSetAt: v.number(),
    passwordSetFrom: v.union(v.literal("invite"), v.literal("reset"), v.null()),
    earlierPasswordOnRecord: v.boolean(),
    linkSent: v.union(
      v.object({
        by: v.union(v.id("adminUsers"), v.literal("command line")),
        at: v.number(),
      }),
      v.null(),
    ),
    nameDiffers: v.boolean(),
    nameChanged: v.boolean(),
    earlierName: v.optional(v.union(v.string(), v.null())),
    /** The older record this one takes the place of, and why. Both or neither,
     * copied from signCorrections. */
    replaces: v.optional(v.id("signRecords")),
    reason: v.optional(v.string()),
  })
    .index("by_user_assignment", ["userId", "assignmentId"])
    .index("by_sha256", ["sha256"]),

  // The finished file of a signature, at most one for each. Rows are only ever
  // added, by `keep` (convex/signedCopies.ts). The cleanup in convex/uploads.ts
  // keeps every file named here.
  signFiles: defineTable({
    recordId: v.id("signRecords"),
    storageId: v.id("_storage"),
    sha256: v.string(),
    bytes: v.number(),
    madeAt: v.number(),
  })
    .index("by_record", ["recordId"])
    .index("by_storage", ["storageId"]),

  // The work of making that file, one row for each signature, added with it. The
  // record itself never changes.
  signCopyJobs: defineTable({
    recordId: v.id("signRecords"),
    /** When they signed. */
    queuedAt: v.number(),
    /** When the last try began. */
    startedAt: v.optional(v.number()),
    tries: v.number(),
    /** Why the last try made no copy. A try that lost its turn says nothing here. */
    problem: v.optional(signCopyProblem),
    doneAt: v.optional(v.number()),
    /** When an opening first found the finished file gone or another one. Taken
     * off again once an opening finds the right one. */
    wrongFileAt: v.optional(v.number()),
    /** That it is due and waits for the turn in paperTurns. */
    waits: v.optional(v.literal(true)),
  })
    .index("by_done_started", ["doneAt", "startedAt"])
    .index("by_done_queued", ["doneAt", "queuedAt"])
    .index("by_record", ["recordId"])
    .index("by_wrong_file", ["wrongFileAt"])
    .index("by_waiting", ["waits", "startedAt"]),

  // Whose turn it is to look at a paper, publish it or make a signed copy: one at
  // a time. At most one row. Only convex/paperTurn.ts writes it.
  paperTurns: defineTable({
    /** The number of the last turn. */
    turn: v.number(),
    /** When it is free again if nobody gives it back. Not there once somebody
     * did. */
    takenUntil: v.optional(v.number()),
  }),

  // Which signed copies somebody got an email about, because they weren't there a
  // day after signing. At most one row for each job. Only
  // convex/lateCopyEmails.ts writes it.
  lateCopyEmails: defineTable({
    jobId: v.id("signCopyJobs"),
    /** When a run last took it to send the email. */
    takenAt: v.number(),
    /** When the email went out. Without it, a later run tries again. */
    sentAt: v.optional(v.number()),
  }).index("by_job", ["jobId"]),

  // A paper that was loaded or uploaded, published since or not, at most one row
  // for each SHA-256. Of a loaded one only the file's storage ID can change. An
  // uploaded one can get other words, and goes when somebody throws it away. Only
  // convex/paperLoading.ts and convex/paperUpload.ts add one. The cleanup in
  // convex/uploads.ts keeps every file named here.
  signDrafts: defineTable({
    storageId: v.id("_storage"),
    sha256: v.string(),
    bytes: v.number(),
    pages: v.number(),
    /** The designated owner when it was loaded: the owner account whose id was
     * in ADMIN_OWNER_ID. Only for one from the command line. */
    ownerId: v.optional(v.id("adminUsers")),
    /** When it was loaded, or uploaded or changed last. */
    loadedAt: v.number(),
    /** Only for one that was uploaded, and cleaned by the server itself. */
    upload: v.optional(
      v.object({
        kind: v.literal("sign"),
        /** `RULES_VERSION` (src/lib/signed-pdf/upload-rules.ts) at that moment. */
        rulesVersion: v.number(),
        by: v.id("adminUsers"),
        /** Who gave it other words last, if anyone did. */
        changedBy: v.optional(v.id("adminUsers")),
        /** Of the file as it was sent, which is kept nowhere. */
        rawSha256: v.string(),
        /** One SHA-256 over the words. */
        wordsSha256: v.string(),
      }),
    ),
    /** What was approved with the file. A draft without them can't be published. */
    words: v.optional(signPaperWords),
    /** The day of the owner's yes to this file and these words, "YYYY-MM-DD". */
    yesOn: v.optional(v.string()),
  })
    .index("by_storage", ["storageId"])
    .index("by_sha256", ["sha256"])
    .index("by_raw_sha256", ["upload.rawSha256"]),

  // The last upload of each account, so that it can be canceled while the file is
  // checked. At most one row for each. Only convex/paperUpload.ts writes it.
  signUploads: defineTable({
    userId: v.id("adminUsers"),
    /** The number that the page gave it. */
    attempt: v.string(),
    /** Its turn (convex/paperTurn.ts). None when it was canceled before it began. */
    turn: v.optional(v.number()),
    state: v.union(
      v.literal("checking"),
      v.literal("canceled"),
      v.literal("saved"),
    ),
    /** Of the draft, once it is saved. */
    sha256: v.optional(v.string()),
    /** When its checks of the last hour began, for the limit of the whole site.
     * None in the row of an account that only canceled. */
    checks: v.optional(v.array(v.number())),
  }).index("by_user", ["userId"]),

  // Who looked at a draft and the sample of its signed copy. They always
  // get both at once. Rows are only ever added, by convex/paperLook.ts. It isn't in
  // signOpens, because looking at a paper is no step in signing it.
  signLooks: defineTable({
    userId: v.id("adminUsers"),
    sessionId: v.id("adminSessions"),
    /** Of the document's file. */
    sha256: v.string(),
    sampleSha256: v.string(),
    /** One SHA-256 over the paper's words at that moment. */
    wordsSha256: v.string(),
    lookedAt: v.number(),
  }).index("by_look", ["sessionId", "sha256", "lookedAt"]),

  // Each try at loading a paper that got an answer. Rows are only ever added,
  // by convex/paperLoading.ts. Never a title, wording or storage ID.
  signLoads: defineTable({
    at: v.number(),
    by: v.literal("command line"),
    /** As typed at the command line: it proves nothing about who that was. Not
     * there when it was refused as a name. */
    typedName: v.optional(v.string()),
    /** Not there when it was no SHA-256. */
    sha256: v.optional(v.string()),
    result: v.union(v.literal("accepted"), v.literal("refused")),
    reason: signLoadReason,
  }),

  // A paper's file that may no longer be uploaded, looked at, published, given,
  // opened to sign or signed, in any version, for good. At most one row for each
  // SHA-256. Rows are only ever added, by convex/paperWithdrawing.ts.
  signWithdrawals: defineTable({
    sha256: v.string(),
    /** The version it was asked for with. None for a draft that was never published. */
    versionId: v.optional(v.id("onboardingVersions")),
    /** The designated owner at that moment, if there was an active one. It doesn't
     * say who ran it. */
    ownerId: v.optional(v.id("adminUsers")),
    at: v.number(),
  }).index("by_sha256", ["sha256"]),

  // Each try at withdrawing a paper that got an answer. Rows are only ever added,
  // by convex/paperWithdrawing.ts. Never a title, wording or storage ID.
  signWithdrawTries: defineTable({
    at: v.number(),
    by: v.literal("command line"),
    /** As in signLoads: it proves nothing about who that was. */
    typedName: v.optional(v.string()),
    /** Not there when it was no SHA-256. */
    sha256: v.optional(v.string()),
    /** Not there when none was sent, or when there is no such version. */
    versionId: v.optional(v.id("onboardingVersions")),
    result: v.union(v.literal("accepted"), v.literal("refused")),
    reason: signWithdrawReason,
    /** Only when accepted: what the answer said, over every version with that
     * file. */
    openTasks: v.optional(v.number()),
    signatures: v.optional(v.number()),
  }),

  // This table and the next one stay empty: nothing reads or writes them any more.
  signTrialPapers: defineTable({
    taskId: v.id("onboardingTasks"),
    by: v.id("adminUsers"),
    at: v.number(),
  }),

  signTrialPeople: defineTable({
    userId: v.id("adminUsers"),
    /** The first time they were given it. */
    assignmentId: v.id("onboardingAssignments"),
    by: v.id("adminUsers"),
    at: v.number(),
    /** Of the account at that moment. */
    email: v.string(),
    accountCreatedAt: v.number(),
    invitedBy: signInvitedBy,
  }),

  // Somebody was asked to sign a document again, at most one row for each new
  // assignment. Rows are only ever added, and nothing adds one yet.
  signCorrections: defineTable({
    /** The new one. */
    assignmentId: v.id("onboardingAssignments"),
    /** The signature it will take the place of. */
    oldRecordId: v.id("signRecords"),
    reason: v.string(),
    askedBy: v.id("adminUsers"),
    askedAt: v.number(),
  }).index("by_assignment", ["assignmentId"]),

  // The exact wording people agree to before they sign on a screen. One row for
  // each version, only ever added, in convex/lib/signing.ts.
  signConsents: defineTable({
    version: v.string(),
    wording: v.string(),
    sha256: v.string(),
  }).index("by_version", ["version"]),

  // Files in the R2 bucket that nothing needs: sent and not saved yet, replaced,
  // taken off, or left by a deleted resource. Deleted there, then here, once
  // `deleteAt` has passed. One that turns out to be needed after all is only
  // deleted here.
  looseFiles: defineTable({
    key: v.string(),
    /** What was announced. Missing for a file that a resource had. */
    upload: v.optional(
      v.object({
        what: v.union(
          v.literal("video"),
          v.literal("pdf"),
          v.literal("captions"),
          v.literal("cover"),
        ),
        size: v.number(),
        arrived: v.optional(v.boolean()),
      }),
    ),
    /** The file's one upload in the bucket. Set once. */
    uploadId: v.optional(v.string()),
    deleteAt: v.number(),
  }).index("by_deleteAt", ["deleteAt"]),

  // Who Eric works for: a company, or one person paying for their own job.
  // Everything that bills or ships to them points here, so a corrected address
  // is corrected everywhere at once.
  customers: defineTable({
    kind: v.union(v.literal("company"), v.literal("individual")),
    /** The company's name, or the person's. */
    name: v.string(),
    address: v.optional(v.string()),
    /** The person's own, or a company's main line. A person at a company keeps
     * theirs on their contact. */
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    notes: v.optional(v.string()),
    status: v.optional(v.union(v.literal("active"), v.literal("archived"))),
    /** Missing on customers archived before their records went with them. */
    archiveBatch: archiveFields.archiveBatch,
    // Only a company has contacts, and one may have none on file yet.
    primaryContactId: v.optional(v.id("contacts")),
    /** Who invoices are addressed to, when that is not the job's contact. */
    billingContactId: v.optional(v.id("contacts")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_name", ["name"]),

  // The people at a company.
  contacts: defineTable({
    customerId: v.id("customers"),
    name: v.string(),
    title: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    // Deactivated, never deleted, so contact history keeps its names.
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_customer", ["customerId", "createdAt"]),

  // Every change of who to call, for a customer or a job. customerId is set
  // for both; jobId only on a job's rows.
  contactHistory: defineTable({
    subjectType: v.union(v.literal("customer"), v.literal("job")),
    customerId: v.id("customers"),
    jobId: v.optional(v.id("jobs")),
    // Set when it is who gets the customer's invoices that changed, and not the
    // primary contact. No contact then means the job's, or else the primary.
    purpose: v.optional(v.literal("invoice")),
    fromContactId: v.optional(v.id("contacts")),
    toContactId: v.optional(v.id("contacts")),
    // Their names at the time. Missing on rows from before these were kept.
    fromName: v.optional(v.string()),
    toName: v.optional(v.string()),
    // Missing on rows from the one-time move to one record per customer.
    changedBy: v.optional(v.id("adminUsers")),
    changedAt: v.number(),
  })
    .index("by_customer", ["customerId", "changedAt"])
    .index("by_job", ["jobId", "changedAt"]),

  // The unit of work. Quotes, invoices, packing slips, crew and hours hang off
  // a job, and every job belongs to a customer. Who may see one is decided in
  // convex/lib/access.ts.
  jobs: defineTable({
    ...archiveFields,
    // TSWS-J-MMDDYY, dated the day the job was opened.
    number: v.string(),
    customerId: v.id("customers"),
    title: v.string(),
    // What the crew is to do, in the shop's words. Drawings and files join
    // the job in a later PR.
    scope: v.optional(v.string()),
    status: jobStatusValidator,
    managerId: v.optional(v.id("adminUsers")),
    // Who to call about this job. Starts as the customer's primary; changes
    // are logged in contactHistory.
    primaryContactId: v.optional(v.id("contacts")),
    siteAddress: v.optional(v.string()),
    startsAt: v.optional(v.number()),
    dueAt: v.optional(v.number()),
    // Missing on jobs that the one-time move to one record per customer made
    // from older invoices.
    createdBy: v.optional(v.id("adminUsers")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_number", ["number"])
    .index("by_customer", ["customerId", "createdAt"])
    .index("by_status", ["status"])
    .index("by_manager", ["managerId"])
    .index("by_createdAt", ["createdAt"]),

  // Who is or was on a job. Taking someone off stamps `to` rather than
  // deleting the row, so past crews stay visible and hours keep a home.
  jobAssignments: defineTable({
    jobId: v.id("jobs"),
    userId: v.id("adminUsers"),
    assignedBy: v.id("adminUsers"),
    from: v.number(),
    to: v.optional(v.number()),
    unassignedBy: v.optional(v.id("adminUsers")),
  })
    .index("by_job", ["jobId", "from"])
    .index("by_user", ["userId", "from"]),

  // A price the shop has offered for a job. Money is integer cents throughout,
  // and totals are always recomputed from the line items server-side; a
  // client-supplied total is never trusted.
  shopQuotes: defineTable({
    ...archiveFields,
    // TSWS-Q-MMDDYY, or TSWS-P-MMDDYY for a proposal, then -2 for the second
    // that day.
    number: v.string(),
    // "expired" is stored only on a quote with no validUntil. With one, it is
    // read off the date.
    status: quoteStatusValidator,
    customerId: v.id("customers"),
    jobId: v.id("jobs"),
    /** Set on a proposal: a quote for a big job, paid in milestones. */
    proposal: v.optional(proposalValidator),
    /** The website request this answers, when there was one. */
    requestId: v.optional(v.id("quoteRequests")),
    /** The customer's purchase order number, if they gave one. */
    customerPo: v.optional(v.string()),
    issuedAt: v.number(),
    /** The last day the price holds. Without one it never expires by itself. */
    validUntil: v.optional(v.number()),
    lineItems: v.array(lineItemValidator),
    discountCents: v.number(),
    taxRateBasisPoints: v.number(),
    notes: v.optional(v.string()),
    pdfStorageId: v.optional(v.id("_storage")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_number", ["number"])
    .index("by_job", ["jobId", "createdAt"])
    .index("by_customer", ["customerId", "createdAt"])
    .index("by_request", ["requestId"])
    .index("by_pdf", ["pdfStorageId"])
    .index("by_issuedAt", ["issuedAt"])
    .index("by_createdAt", ["createdAt"]),

  // A bill. Same money rules as a quote.
  invoices: defineTable({
    ...archiveFields,
    number: v.string(),
    status: v.union(
      v.literal("draft"),
      v.literal("sent"),
      v.literal("paid"),
      v.literal("void"),
    ),
    customerId: v.id("customers"),
    /** The quote this bills, when it was made from one. */
    shopQuoteId: v.optional(v.id("shopQuotes")),
    /** The milestone of that proposal this bills, and its part of the
     * proposal's tax. Its price can't be changed. */
    milestone: v.optional(v.object({ id: v.string(), taxCents: v.number() })),
    /** The packing slips whose goods this bills (lib/archive.ts). */
    packingSlipIds: v.optional(v.array(v.id("packingSlips"))),
    /** The packing slip this was made to bill. Slips made from this invoice
     * are only in packingSlipIds. */
    fromPackingSlipId: v.optional(v.id("packingSlips")),
    // Optional: an invoice can be raised with no job behind it.
    jobId: v.optional(v.id("jobs")),
    /** The customer's purchase order number, if they gave one. */
    customerPo: v.optional(v.string()),
    issuedAt: v.number(),
    dueAt: v.optional(v.number()),
    lineItems: v.array(lineItemValidator),
    discountCents: v.number(),
    taxRateBasisPoints: v.number(),
    paymentsCents: v.number(),
    notes: v.optional(v.string()),
    /** A PDF from before they stopped being stored. Nothing sets it now. */
    pdfStorageId: v.optional(v.id("_storage")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_number", ["number"])
    .index("by_status", ["status", "createdAt"])
    .index("by_customer", ["customerId", "createdAt"])
    .index("by_shop_quote", ["shopQuoteId"])
    .index("by_job", ["jobId"])
    .index("by_pdf", ["pdfStorageId"])
    .index("by_issuedAt", ["issuedAt"])
    .index("by_createdAt", ["createdAt"]),

  // Goes in the box with a delivery: what shipped, no prices.
  packingSlips: defineTable({
    ...archiveFields,
    number: v.string(),
    customerId: v.id("customers"),
    // The invoice for this shipment, whichever of the two came first.
    invoiceId: v.optional(v.id("invoices")),
    // Optional for the same reason as on invoices.
    jobId: v.optional(v.id("jobs")),
    shipToName: v.string(),
    shipToAddress: v.optional(v.string()),
    shippedAt: v.number(),
    /** The customer's purchase order number, if they gave one. */
    customerPo: v.optional(v.string()),
    jobProject: v.optional(v.string()),
    shippedVia: v.optional(v.string()),
    tracking: v.optional(v.string()),
    packages: v.optional(v.string()),
    lineItems: v.array(slipLineValidator),
    notes: v.optional(v.string()),
    pdfStorageId: v.optional(v.id("_storage")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_number", ["number"])
    .index("by_invoice", ["invoiceId"])
    .index("by_job", ["jobId"])
    .index("by_pdf", ["pdfStorageId"])
    .index("by_customer", ["customerId", "createdAt"])
    .index("by_createdAt", ["createdAt"]),

  // --- Time clock (convex/timeClock.ts, docs/admin-rbac-jobs.md) -----------
  // One clock-in to clock-out. endedAt is missing while the shift is open; a
  // person has at most one open shift.
  shifts: defineTable({
    userId: v.id("adminUsers"),
    startedAt: v.number(),
    endedAt: v.optional(v.number()),
    // Where the device was at each punch, or why that is unknown. Captured at
    // the two punches only: a browser cannot follow a locked phone all day.
    // Optional for shifts recorded by the seed or added by hand.
    clockInLocation: v.optional(storedPunchLocationValidator),
    clockOutLocation: v.optional(storedPunchLocationValidator),
  })
    .index("by_user_open", ["userId", "endedAt"])
    .index("by_user_start", ["userId", "startedAt"]),

  // What the time inside a shift was spent on. Back to back: switching closes
  // the open entry and opens the next at the same instant. Breaks are unpaid.
  timeEntries: defineTable({
    shiftId: v.id("shifts"),
    userId: v.id("adminUsers"),
    // shop: worked, not on a job. job: worked on jobId. break: unpaid.
    kind: v.union(v.literal("shop"), v.literal("job"), v.literal("break")),
    // Set only when kind is "job".
    jobId: v.optional(v.id("jobs")),
    startedAt: v.number(),
    endedAt: v.optional(v.number()),
  })
    .index("by_shift", ["shiftId", "startedAt"])
    .index("by_user_start", ["userId", "startedAt"])
    .index("by_job", ["jobId", "startedAt"]),

  // Every correction to an entry (added, changed or removed), with who, why,
  // and the times before and after.
  timeEdits: defineTable({
    entryId: v.id("timeEntries"),
    userId: v.id("adminUsers"),
    editedBy: v.id("adminUsers"),
    reason: v.string(),
    // Each side says what the time was on. Rows written before that was always
    // recorded may lack kind and jobId.
    // An entry added by hand has no before; a removed one has no after, and
    // its entryId names a row that is gone. Removing the first or last stretch
    // of a shift also takes that punch off the shift, so where it was made is
    // kept here.
    before: v.optional(
      v.object({
        startedAt: v.number(),
        endedAt: v.optional(v.number()),
        kind: v.optional(
          v.union(v.literal("shop"), v.literal("job"), v.literal("break")),
        ),
        jobId: v.optional(v.id("jobs")),
        clockInLocation: v.optional(storedPunchLocationValidator),
        clockOutLocation: v.optional(storedPunchLocationValidator),
      }),
    ),
    after: v.optional(
      v.object({
        startedAt: v.number(),
        endedAt: v.optional(v.number()),
        kind: v.optional(
          v.union(v.literal("shop"), v.literal("job"), v.literal("break")),
        ),
        jobId: v.optional(v.id("jobs")),
      }),
    ),
    at: v.number(),
  })
    .index("by_user", ["userId", "at"])
    .index("by_entry", ["entryId"]),

  // One row per person per workweek once it has been approved. An approved
  // week is locked; HR reopens it to correct it, with a reason.
  timesheetApprovals: defineTable({
    userId: v.id("adminUsers"),
    weekStart: v.number(),
    // Append-only: each approval and reopen is its own row, and the newest
    // one is the week's status, so no reason or name is ever overwritten.
    status: v.union(v.literal("approved"), v.literal("reopened")),
    by: v.id("adminUsers"),
    at: v.number(),
    reason: v.optional(v.string()),
  }).index("by_user_week", ["userId", "weekStart"]),

  // Hourly pay history. The rate in effect at a moment is the latest one whose
  // effectiveFrom has passed. Read with wages.read, written with wages.write.
  payRates: defineTable({
    userId: v.id("adminUsers"),
    centsPerHour: v.number(),
    effectiveFrom: v.number(),
    setBy: v.id("adminUsers"),
    setAt: v.number(),
  }).index("by_user", ["userId", "effectiveFrom"]),

  // One daily check of the files that signing depends on, by
  // convex/signedFileCheck.ts. Numbers and times, and the IDs of the copies it found
  // wrong: no name, no title and no file's ID.
  signedFileChecks: defineTable({
    startedAt: v.number(),
    /** Set once every row was looked at. Without it the check is still going,
     * stopped halfway or was taken over by a newer one, and its numbers aren't
     * the whole. */
    finishedAt: v.optional(v.number()),
    documents: fileCount,
    signatures: fileCount,
    copies: fileCount.extend({
      /** Copies that storage has as their row says, but an opening found wrong
       * (`wrongFileAt` in signCopyJobs). Not there when it is none. */
      marked: v.optional(v.number()),
    }),
    /** The first copies it found wrong, at most `WRONG_COPIES`: missing, changed or
     * marked. Not there on a check from before they were saved. */
    wrongCopies: v.optional(
      v.array(
        v.object({
          copyId: v.id("signFiles"),
          state: v.union(
            v.literal("missing"),
            v.literal("changed"),
            v.literal("marked"),
          ),
        }),
      ),
    ),
    /** Signatures without a finished copy an hour after signing. */
    lateCopies: v.number(),
  }).index("by_finished", ["finishedAt"]),
});
