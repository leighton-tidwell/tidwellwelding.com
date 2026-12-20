import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { jobStatusValidator } from "./lib/jobStatus";
import { permissionValidator, roleValidator } from "./lib/permissions";
import { punchLocationValidator } from "./lib/punchLocation";

export default defineSchema({
  quotes: defineTable({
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
    // every row written before the quotes inbox could link the two has none.
    customerId: v.optional(v.id("customers")),
    // The job this request opened. Optional: a request nobody has saved to a
    // business yet is still a lead in the inbox, not a job.
    jobId: v.optional(v.id("jobs")),
    createdAt: v.number(),
  })
    .index("by_createdAt", ["createdAt"])
    .index("by_status", ["status", "createdAt"])
    .index("by_requestId", ["requestId"])
    .index("by_job", ["jobId"]),

  /**
   * Submissions that did not persist as quotes: verification refused, a cap
   * rejected, the rate limiter, anything. Recorded only when there is a way
   * to reach the person (a 10-digit phone or a valid email), so a lost lead
   * is still callable and the failure rate is measurable.
   *
   * A table of its own, never a status on `quotes`: nothing that lists the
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

  // Operator-editable shop settings (labor rate today, more later). Lives in
  // the database, never in code, so the admin console can edit it without a
  // deploy. Values are confidential and never leave the server.
  shopSettings: defineTable({
    key: v.string(),
    numberValue: v.optional(v.number()),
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
    passwordHash: v.optional(v.string()),
    passwordSalt: v.optional(v.string()),
    // Set the first time a password is chosen. Its presence permanently blocks
    // the public set-password route, even if a token were somehow replayed.
    passwordSetAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_email", ["email"])
    .index("by_supervisor", ["supervisorId"]),

  // One-time set-password links. Only the hash is stored, so reading the table
  // does not yield a usable link. Burned by stamping usedAt; issuing a new one
  // burns every older one for the same user.
  setupTokens: defineTable({
    tokenHash: v.string(),
    userId: v.id("adminUsers"),
    // Optional: links minted before invites and resets were told apart.
    purpose: v.optional(v.union(v.literal("invite"), v.literal("reset"))),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_user", ["userId"]),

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

  // Every change to a person, role, override or supervisor. Append-only.
  auditLog: defineTable({
    // Missing for changes made by a migration or the CLI.
    actorId: v.optional(v.id("adminUsers")),
    action: v.string(),
    targetId: v.optional(v.id("adminUsers")),
    before: v.optional(v.any()),
    after: v.optional(v.any()),
    at: v.number(),
  })
    .index("by_target", ["targetId", "at"])
    .index("by_at", ["at"]),

  adminSessions: defineTable({
    token: v.string(),
    userId: v.id("adminUsers"),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_token", ["token"])
    .index("by_user", ["userId"]),

  // Saved customers so Eric never retypes billing details.
  customers: defineTable({
    name: v.string(),
    company: v.optional(v.string()),
    contact: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    address: v.optional(v.string()),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_name", ["name"]),

  // A business is who Eric works for; contacts are the people there. Each
  // business wraps exactly one `customers` row, which stays the bill-to record
  // invoices and packing slips point at, so no existing reference moves. Edits
  // made here are written through to that row (see convex/lib/businesses.ts).
  businesses: defineTable({
    name: v.string(),
    address: v.optional(v.string()),
    notes: v.optional(v.string()),
    status: v.union(v.literal("active"), v.literal("archived")),
    customerId: v.id("customers"),
    // Optional: a customer saved with no contact, email or phone has nobody
    // to make primary yet.
    primaryContactId: v.optional(v.id("contacts")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_name", ["name"])
    .index("by_customer", ["customerId"]),

  contacts: defineTable({
    businessId: v.id("businesses"),
    name: v.string(),
    title: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    // Deactivated, never deleted, so contact history keeps its names.
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business", ["businessId", "createdAt"]),

  // Every change of a primary contact, for a business or (from PR 4) a job.
  // businessId is set for both, so a business page can show its jobs' changes
  // too. jobId is set only on a job's rows.
  contactHistory: defineTable({
    subjectType: v.union(v.literal("business"), v.literal("job")),
    businessId: v.id("businesses"),
    jobId: v.optional(v.id("jobs")),
    fromContactId: v.optional(v.id("contacts")),
    toContactId: v.optional(v.id("contacts")),
    // Absent for the backfill, which no person ran.
    changedBy: v.optional(v.id("adminUsers")),
    changedAt: v.number(),
  })
    .index("by_business", ["businessId", "changedAt"])
    .index("by_job", ["jobId", "changedAt"]),

  // The unit of work. Quotes, invoices, packing slips, crew and (from the
  // time clock) hours hang off a job, and every job belongs to a business.
  // Who may see one is decided in convex/lib/access.ts.
  jobs: defineTable({
    // J-0001 is `seq` 1. The number is what people say; seq keeps ordering
    // and the next number right past J-9999.
    seq: v.number(),
    number: v.string(),
    businessId: v.id("businesses"),
    title: v.string(),
    // What the crew is to do, in the shop's words. Drawings and files join
    // the job in a later PR.
    scope: v.optional(v.string()),
    status: jobStatusValidator,
    managerId: v.optional(v.id("adminUsers")),
    // Who to call about this job. Starts as the business's primary; changes
    // are logged in contactHistory.
    primaryContactId: v.optional(v.id("contacts")),
    siteAddress: v.optional(v.string()),
    po: v.optional(v.string()),
    startsAt: v.optional(v.number()),
    dueAt: v.optional(v.number()),
    // Absent for jobs the backfill made from older records.
    createdBy: v.optional(v.id("adminUsers")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_seq", ["seq"])
    .index("by_business", ["businessId", "createdAt"])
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

  // Money is integer cents throughout. Totals are always recomputed from the
  // line items server-side; a client-supplied total is never trusted.
  invoices: defineTable({
    number: v.string(),
    status: v.union(
      v.literal("draft"),
      v.literal("sent"),
      v.literal("paid"),
      v.literal("void"),
    ),
    customerId: v.id("customers"),
    // The quote request this invoice was raised from, when it came from one.
    // Optional: an invoice started from the Invoices tab has no quote behind
    // it, and neither does any invoice written before this link existed.
    quoteId: v.optional(v.id("quotes")),
    // Optional: invoices written before jobs carry none until the backfill.
    jobId: v.optional(v.id("jobs")),
    jobPo: v.optional(v.string()),
    issuedAt: v.number(),
    dueAt: v.optional(v.number()),
    lineItems: v.array(
      v.object({
        qty: v.number(),
        unit: v.union(
          v.literal("hr"),
          v.literal("ea"),
          v.literal("ft"),
          v.literal("lb"),
          v.literal("lot"),
        ),
        description: v.string(),
        rateCents: v.number(),
        taxable: v.boolean(),
      }),
    ),
    discountCents: v.number(),
    taxRateBasisPoints: v.number(),
    paymentsCents: v.number(),
    notes: v.optional(v.string()),
    /** Last generated PDF. Replaced on every regeneration so downloads never
     * serve a stale file and old blobs do not accumulate. */
    pdfStorageId: v.optional(v.id("_storage")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_number", ["number"])
    .index("by_status", ["status", "createdAt"])
    .index("by_customer", ["customerId", "createdAt"])
    .index("by_quote", ["quoteId"])
    .index("by_job", ["jobId"])
    .index("by_createdAt", ["createdAt"]),

  // Goes in the box with a delivery: what shipped, no prices.
  packingSlips: defineTable({
    number: v.string(),
    customerId: v.id("customers"),
    // The invoice for this shipment, whichever of the two came first.
    invoiceId: v.optional(v.id("invoices")),
    // Optional for the same reason as on invoices.
    jobId: v.optional(v.id("jobs")),
    shipToName: v.string(),
    shipToAddress: v.optional(v.string()),
    shippedAt: v.number(),
    poNumber: v.optional(v.string()),
    jobProject: v.optional(v.string()),
    shippedVia: v.optional(v.string()),
    tracking: v.optional(v.string()),
    packages: v.optional(v.string()),
    lineItems: v.array(
      v.object({
        partNumber: v.string(),
        description: v.string(),
        qty: v.number(),
        unit: v.string(),
      }),
    ),
    notes: v.optional(v.string()),
    pdfStorageId: v.optional(v.id("_storage")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_number", ["number"])
    .index("by_invoice", ["invoiceId"])
    .index("by_job", ["jobId"])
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
    // Optional for shifts recorded by the seed.
    clockInLocation: v.optional(punchLocationValidator),
    clockOutLocation: v.optional(punchLocationValidator),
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

  // Every correction to an entry, with who, why, and the times before and after.
  timeEdits: defineTable({
    entryId: v.id("timeEntries"),
    userId: v.id("adminUsers"),
    editedBy: v.id("adminUsers"),
    reason: v.string(),
    // kind and jobId are set when a correction moved the time between shop
    // time and a job, or between jobs.
    before: v.object({
      startedAt: v.number(),
      endedAt: v.optional(v.number()),
      kind: v.optional(v.union(v.literal("shop"), v.literal("job"))),
      jobId: v.optional(v.id("jobs")),
    }),
    after: v.object({
      startedAt: v.number(),
      endedAt: v.optional(v.number()),
      kind: v.optional(v.union(v.literal("shop"), v.literal("job"))),
      jobId: v.optional(v.id("jobs")),
    }),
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
});
