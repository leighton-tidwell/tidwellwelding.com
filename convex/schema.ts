import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { quoteStatusValidator } from "./lib/documentStatus";
import { jobStatusValidator } from "./lib/jobStatus";
import { lineItemValidator } from "./lib/lineItems";
import { permissionValidator, roleValidator } from "./lib/permissions";
import { punchLocationValidator } from "./lib/punchLocation";

const quoteRequestFields = {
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
  // The job this request opened. Optional: a request nobody has saved to a
  // business yet is still a lead in the inbox, not a job.
  jobId: v.optional(v.id("jobs")),
  createdAt: v.number(),
};

export default defineSchema({
  // What a visitor sent through the website's quote form. The shop's own priced
  // quote is a `shopQuotes` row.
  quoteRequests: defineTable(quoteRequestFields)
    .index("by_createdAt", ["createdAt"])
    .index("by_requestId", ["requestId"])
    .index("by_job", ["jobId"]),

  // Until the migration has run: requests under their old table name. Nothing
  // writes here any more. See convex/migrations.ts.
  quotes: defineTable(quoteRequestFields)
    .index("by_createdAt", ["createdAt"])
    .index("by_status", ["status", "createdAt"])
    .index("by_requestId", ["requestId"])
    .index("by_job", ["jobId"]),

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

  // Who Eric works for: a company, or one person paying for their own job.
  // Everything that bills or ships to them points here, so a corrected address
  // is corrected everywhere at once.
  customers: defineTable({
    // Absent only on rows the migration has not reached. See migrations.ts.
    kind: v.optional(v.union(v.literal("company"), v.literal("individual"))),
    /** The company's name, or the person's. */
    name: v.string(),
    address: v.optional(v.string()),
    /** The person's own, or a company's main line. A person at a company keeps
     * theirs on their contact. */
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    notes: v.optional(v.string()),
    status: v.optional(v.union(v.literal("active"), v.literal("archived"))),
    // Only a company has contacts, and one may have none on file yet.
    primaryContactId: v.optional(v.id("contacts")),
    /** Who invoices are addressed to, when that is not the job's contact. */
    billingContactId: v.optional(v.id("contacts")),
    // Before the migration: the company, with `name` the person there.
    company: v.optional(v.string()),
    contact: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_name", ["name"]),

  // Before the migration: a second record per customer. Its fields move onto
  // `customers` and the row is deleted. Nothing writes here any more.
  businesses: defineTable({
    name: v.string(),
    address: v.optional(v.string()),
    notes: v.optional(v.string()),
    status: v.union(v.literal("active"), v.literal("archived")),
    customerId: v.id("customers"),
    primaryContactId: v.optional(v.id("contacts")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_customer", ["customerId"]),

  // The people at a company.
  contacts: defineTable({
    // Optional only until the migration has moved every row off businessId.
    customerId: v.optional(v.id("customers")),
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    title: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    // Deactivated, never deleted, so contact history keeps its names.
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_customer", ["customerId", "createdAt"])
    .index("by_business", ["businessId", "createdAt"]),

  // Every change of who to call, for a customer or a job. customerId is set
  // for both; jobId only on a job's rows.
  contactHistory: defineTable({
    subjectType: v.union(
      v.literal("customer"),
      v.literal("job"),
      // Before the migration.
      v.literal("business"),
    ),
    customerId: v.optional(v.id("customers")),
    businessId: v.optional(v.id("businesses")),
    jobId: v.optional(v.id("jobs")),
    fromContactId: v.optional(v.id("contacts")),
    toContactId: v.optional(v.id("contacts")),
    // Absent for the migration, which no person ran.
    changedBy: v.optional(v.id("adminUsers")),
    changedAt: v.number(),
  })
    .index("by_customer", ["customerId", "changedAt"])
    .index("by_business", ["businessId", "changedAt"])
    .index("by_job", ["jobId", "changedAt"]),

  // The unit of work. Quotes, invoices, packing slips, crew and hours hang off
  // a job, and every job belongs to a customer. Who may see one is decided in
  // convex/lib/access.ts.
  jobs: defineTable({
    // TSWS-J-MMDDYY, dated the day the job was opened.
    number: v.string(),
    // Optional only until the migration has moved every row off businessId.
    customerId: v.optional(v.id("customers")),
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
    // Absent for jobs the migration made from older records.
    createdBy: v.optional(v.id("adminUsers")),
    // Before the migration: J-0001 numbering, and a PO that now belongs to
    // each quote and invoice.
    seq: v.optional(v.number()),
    businessId: v.optional(v.id("businesses")),
    po: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_number", ["number"])
    .index("by_customer", ["customerId", "createdAt"])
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

  // A price the shop has offered for a job. Money is integer cents throughout,
  // and totals are always recomputed from the line items server-side; a
  // client-supplied total is never trusted.
  shopQuotes: defineTable({
    // TSWS-Q-MMDDYY, then -2 for the second that day.
    number: v.string(),
    // "Expired" is read off validUntil, never stored.
    status: quoteStatusValidator,
    customerId: v.id("customers"),
    jobId: v.id("jobs"),
    /** The website request this answers, when there was one. */
    requestId: v.optional(v.id("quoteRequests")),
    /** The customer's purchase order number, if they gave one. */
    customerPo: v.optional(v.string()),
    issuedAt: v.number(),
    validUntil: v.number(),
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
    .index("by_createdAt", ["createdAt"]),

  // A bill. Same money rules as a quote.
  invoices: defineTable({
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
    // Optional: an invoice can be raised with no job behind it.
    jobId: v.optional(v.id("jobs")),
    /** The customer's purchase order number, if they gave one. */
    customerPo: v.optional(v.string()),
    // Before the migration: a website request, and a box that held either a PO
    // or a job description.
    quoteId: v.optional(v.id("quotes")),
    jobPo: v.optional(v.string()),
    issuedAt: v.number(),
    dueAt: v.optional(v.number()),
    lineItems: v.array(lineItemValidator),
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
    .index("by_shop_quote", ["shopQuoteId"])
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
    /** The customer's purchase order number, if they gave one. */
    customerPo: v.optional(v.string()),
    // Before the migration: customerPo under its old name.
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

  // Every correction to an entry (added, changed or removed), with who, why,
  // and the times before and after.
  timeEdits: defineTable({
    entryId: v.id("timeEntries"),
    userId: v.id("adminUsers"),
    editedBy: v.id("adminUsers"),
    reason: v.string(),
    // kind and jobId are set when a correction moved the time between shop
    // time and a job, or between jobs.
    // An entry added by hand has no before; a removed one has no after, and
    // its entryId names a row that is gone. Only removal can touch a break's
    // kind: a break never becomes work.
    before: v.optional(
      v.object({
        startedAt: v.number(),
        endedAt: v.optional(v.number()),
        kind: v.optional(
          v.union(v.literal("shop"), v.literal("job"), v.literal("break")),
        ),
        jobId: v.optional(v.id("jobs")),
      }),
    ),
    after: v.optional(
      v.object({
        startedAt: v.number(),
        endedAt: v.optional(v.number()),
        kind: v.optional(v.union(v.literal("shop"), v.literal("job"))),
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
});
