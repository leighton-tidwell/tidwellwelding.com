import { ConvexError, type ObjectType, v } from "convex/values";
import { components, internal } from "./_generated/api";
import {
  type ActionCtx,
  action,
  internalMutation,
  type MutationCtx,
} from "./_generated/server";
import {
  buildCustomerEmail,
  buildOwnerEmail,
  isEmail,
  type QuotePayload,
} from "./emailTemplates";
import { type Estimate, estimateSchema, rejectOversize } from "./estimate";
import {
  FIELD_MAX,
  isQuotePhone,
  MAX_PHOTO_NAME_CHARS,
  MAX_PHOTO_NAMES,
} from "./fieldLimits";
import { buildCallbackIcs } from "./ics";
import { emailSdk, ResendLog } from "./lib/email";
import { assertSessionId, limitQuoteSubmit } from "./rateLimits";
import { verifyTurnstile } from "./turnstile";
import {
  isSafeType,
  MAX_UPLOAD_FILES,
  rejectCompetitorFile,
  rejectFile,
} from "./uploadRules";
import { filesInUse, storedFiles } from "./uploads";

const OWNER_EMAIL = "eric@tidwellwelding.com";
export const FROM = "TSWS Website <quotes@tidwellwelding.com>";

// Test mode stays on until RESEND_TEST_MODE is explicitly set to "false", so
// nothing real sends before the domain and API key are configured.
export const resend: ResendLog = new ResendLog(components.resend, {
  testMode: process.env.RESEND_TEST_MODE !== "false",
});

const jobValidator = v.object({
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
});

/** The same job, as it sits on a failed attempt: every field optional,
 * because the attempt failed and any of them may be missing or malformed. */
const failedJobValidator = v.object({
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
});

/** A file as it sits on the request row. */
const storedFileValidator = v.object({
  storageId: v.id("_storage"),
  name: v.string(),
  contentType: v.string(),
  size: v.number(),
  kind: v.optional(v.literal("competitor")),
});
type StoredFile = typeof storedFileValidator.type;

/** For a file that is not in storage, and for one that a record holds. */
const NOT_UPLOADED = "A file did not upload. Try again.";

/** The customer-facing request id format, as the client may also send it. */
const REQUEST_ID_FORMAT = /^Q-\d{4}-\d{3,4}$/;

/** Candidates tried per digit width before widening the space. A random
 * 3-digit id collides with p = taken/900, so eight draws miss a free slot
 * only once the year is almost full — at which point the 4-digit space
 * (another 9000 ids) takes over and the error below is the honest answer. */
const ID_ATTEMPTS_PER_WIDTH = 8;

/** A random id in the `digits`-wide space for `year`, e.g. Q-2026-104. */
function randomRequestId(year: number, digits: 3 | 4): string {
  const min = 10 ** (digits - 1);
  return `Q-${year}-${Math.floor(min + Math.random() * min * 9)}`;
}

/** Whether any request already carries this id. `first()`, never `unique()`:
 * rows written before ids were claimed transactionally may already hold a
 * duplicate, and a check for collisions must not itself throw on one. */
async function requestIdTaken(
  ctx: MutationCtx,
  requestId: string,
): Promise<boolean> {
  const existing = await ctx.db
    .query("quoteRequests")
    .withIndex("by_requestId", (q) => q.eq("requestId", requestId))
    .first();
  return existing !== null;
}

/**
 * The id this request will be filed under: the caller's preference when it is
 * free, otherwise a generated one that is not in use.
 *
 * Must run inside the inserting mutation. Convex mutations are transactional,
 * so a check here and the insert that follows cannot be interleaved with
 * another submission; choosing an id in the action and inserting later could
 * be, which is exactly how two requests came to share one.
 */
async function claimRequestId(
  ctx: MutationCtx,
  preferred: string | undefined,
): Promise<string> {
  if (preferred && !(await requestIdTaken(ctx, preferred))) return preferred;
  const year = new Date().getFullYear();
  for (const digits of [3, 4] as const) {
    for (let attempt = 0; attempt < ID_ATTEMPTS_PER_WIDTH; attempt++) {
      const candidate = randomRequestId(year, digits);
      if (!(await requestIdTaken(ctx, candidate))) return candidate;
    }
  }
  // Bounded on purpose: no unbounded loop, and a duplicate is never the
  // fallback. Reaching this needs ~9900 requests in one year.
  throw new ConvexError(
    "We could not file your request. Call us and we will take it down.",
  );
}

const clip = (s: string, n: number) => s.trim().slice(0, n);
const clipOpt = (s: string | undefined, n: number) => {
  const out = s?.trim().slice(0, n);
  return out ? out : undefined;
};

export const insertQuote = internalMutation({
  args: {
    /** The id to file this under if it is free; a fresh one is generated
     * when it is taken or absent. The stored id comes back in the return. */
    requestId: v.optional(v.string()),
    name: v.string(),
    company: v.optional(v.string()),
    phone: v.string(),
    email: v.optional(v.string()),
    job: jobValidator,
    files: v.optional(v.array(storedFileValidator)),
    estimate: v.optional(v.any()),
    slot: v.string(),
  },
  returns: v.object({ id: v.id("quoteRequests"), requestId: v.string() }),
  handler: async (ctx, args) => {
    // The ids come from the visitor's browser, and the form uploads its files
    // again for each try, so one that a record holds is not this visitor's.
    const uploads = await storedFiles(
      ctx,
      (args.files ?? []).map((file) => file.storageId),
    );
    const inUse = await filesInUse(ctx, uploads);
    if (uploads.some(({ _id }) => inUse.has(_id))) {
      throw new ConvexError(NOT_UPLOADED);
    }
    const requestId = await claimRequestId(ctx, args.requestId);
    const id = await ctx.db.insert("quoteRequests", {
      ...args,
      requestId,
      status: "new",
      createdAt: Date.now(),
    });
    return { id, requestId };
  },
});

const submitArgs = {
  requestId: v.optional(v.string()),
  name: v.string(),
  company: v.optional(v.string()),
  phone: v.string(),
  email: v.optional(v.string()),
  job: jobValidator,
  // Uploaded via uploads.generateUploadUrl; checked and described here.
  // kind "competitor" is the other shop's quote (one photo or PDF).
  files: v.optional(
    v.array(
      v.object({
        storageId: v.id("_storage"),
        name: v.string(),
        kind: v.optional(v.literal("competitor")),
      }),
    ),
  ),
  estimate: v.optional(v.any()),
  slot: v.string(),
  sessionId: v.string(),
  turnstileToken: v.optional(v.string()),
};

type SubmitArgs = ObjectType<typeof submitArgs>;

/** Rows in `failedQuotes` are pruned this long after they land: contact
 * details from people who never completed a submission do not sit here
 * indefinitely. */
const FAILED_QUOTE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** Bounded so one submission never pays for an unbounded sweep. */
const PRUNE_BATCH = 50;

export const insertFailedQuote = internalMutation({
  args: {
    requestId: v.optional(v.string()),
    name: v.optional(v.string()),
    company: v.optional(v.string()),
    phone: v.optional(v.string()),
    email: v.optional(v.string()),
    job: v.optional(failedJobValidator),
    slot: v.optional(v.string()),
    sessionId: v.optional(v.string()),
    reason: v.string(),
    tokenPresent: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    await ctx.db.insert("failedQuotes", { ...args, createdAt: now });
    const stale = await ctx.db
      .query("failedQuotes")
      .withIndex("by_createdAt", (q) =>
        q.lt("createdAt", now - FAILED_QUOTE_TTL_MS),
      )
      .take(PRUNE_BATCH);
    for (const row of stale) {
      await ctx.db.delete(row._id);
    }
    return null;
  },
});

/** The message a ConvexError carries, else the error's own text. */
function reasonFor(err: unknown): string {
  if (err instanceof ConvexError && typeof err.data === "string") {
    return err.data;
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * A submission that did not persist must still leave a callable lead rather
 * than vanishing. Logs which check rejected it and whether a token was sent,
 * then records the attempt — but only when there is some way to reach the
 * person, since contact details with no contact method serve nobody.
 *
 * Never throws: the visitor's own error is the one that matters.
 */
async function recordFailedQuote(
  ctx: ActionCtx,
  args: SubmitArgs,
  err: unknown,
): Promise<void> {
  const reason = reasonFor(err);
  const phone = clipOpt(args.phone, FIELD_MAX.phone);
  const email = clipOpt(args.email, 200);
  // Looser than isQuotePhone on purpose: a foreign number is refused, but it
  // can still be called.
  const reachable =
    (phone?.replace(/\D/g, "").length ?? 0) >= 10 ||
    (!!email && isEmail(email));
  const tokenPresent = !!args.turnstileToken;
  console.error("submitQuote rejected the attempt", {
    reason,
    tokenPresent,
    reachable,
    sessionId: clipOpt(args.sessionId, 80),
  });
  if (!reachable) return;
  try {
    // Everything is clipped on the way in: the attempt may be the oversize
    // one that was just rejected.
    await ctx.runMutation(internal.quotes.insertFailedQuote, {
      requestId: clipOpt(args.requestId, 40),
      name: clipOpt(args.name, 120),
      company: clipOpt(args.company, 120),
      phone,
      email,
      job: {
        type: clipOpt(args.job.type, 80),
        material: clipOpt(args.job.material, 80),
        desc: clipOpt(args.job.desc, 4000),
        dims: clipOpt(args.job.dims, 200),
        thickness: clipOpt(args.job.thickness, 40),
        quantity: clipOpt(args.job.quantity, 40),
        timeline: clipOpt(args.job.timeline, 80),
        location: clipOpt(args.job.location, 300),
        compQuote: clipOpt(args.job.compQuote, 40),
        photoNames: args.job.photoNames
          ?.slice(0, 20)
          .map((n) => clip(n, 200))
          .filter(Boolean),
      },
      slot: clipOpt(args.slot, 80),
      sessionId: clipOpt(args.sessionId, 80),
      reason: clip(reason, 300),
      tokenPresent,
    });
  } catch (saveErr) {
    console.error("Recording the failed quote attempt failed", saveErr);
  }
}

/**
 * Delete the uploads this attempt pushed to storage, including the
 * competitor quote. Only safe while no request row references them.
 *
 * Never throws: the visitor's own error is the one that matters.
 */
async function discardUploads(ctx: ActionCtx, args: SubmitArgs): Promise<void> {
  const storageIds = (args.files ?? []).map((f) => f.storageId);
  if (!storageIds.length) return;
  try {
    await ctx.runMutation(internal.uploads.discardFiles, { storageIds });
  } catch (err) {
    console.error("Discarding the uploads of a rejected quote failed", err);
  }
}

/** Whether the request row has landed. Until it has, the uploaded files belong
 * to nothing and a failure must delete them; once it has, the row owns them
 * and deleting would strip Eric's own request of its photos. Set next to the
 * insert, read only in the handler's catch. */
type UploadOwner = { byQuote: boolean };

export const submitQuote = action({
  args: submitArgs,
  handler: async (ctx, args): Promise<{ ok: boolean; requestId: string }> => {
    // The browser uploads its files before it calls this action, so a
    // submission rejected below leaves them with nothing pointing at them.
    const owner: UploadOwner = { byQuote: false };
    try {
      return await runSubmit(ctx, args, owner);
    } catch (err) {
      // Any failure at all, anticipated or not: the orphaned uploads go and
      // the lead is kept, both before the error goes back to the visitor.
      if (!owner.byQuote) await discardUploads(ctx, args);
      await recordFailedQuote(ctx, args, err);
      throw err;
    }
  },
});

/** The submission proper. Throws a ConvexError carrying the message the
 * visitor is shown; nothing here persists a request until every check has
 * passed. */
async function runSubmit(
  ctx: ActionCtx,
  args: SubmitArgs,
  owner: UploadOwner,
): Promise<{ ok: boolean; requestId: string }> {
  assertSessionId(args.sessionId);

  if (!args.name.trim()) throw new ConvexError("Enter your name.");
  if (!isQuotePhone(args.phone)) {
    throw new ConvexError("Enter a 10-digit number.");
  }
  if (!args.job.type.trim()) throw new ConvexError("Pick a job type.");
  if (!args.job.desc.trim()) {
    throw new ConvexError("Describe the job in a sentence or two.");
  }
  if (!args.slot.trim()) throw new ConvexError("Pick a callback slot.");
  // Reject oversized args up front instead of silently clipping megabytes.
  rejectOversize([
    [args.name, FIELD_MAX.name],
    [args.company, FIELD_MAX.company],
    [args.phone, FIELD_MAX.phone],
    [args.email, FIELD_MAX.email],
    [args.slot, FIELD_MAX.slot],
    [args.job.type, FIELD_MAX.type],
    [args.job.material, FIELD_MAX.material],
    [args.job.desc, FIELD_MAX.desc],
    [args.job.dims, FIELD_MAX.dims],
    [args.job.thickness, FIELD_MAX.thickness],
    [args.job.quantity, FIELD_MAX.quantity],
    [args.job.timeline, FIELD_MAX.timeline],
    [args.job.location, FIELD_MAX.location],
    [args.job.compQuote, FIELD_MAX.compQuote],
  ]);
  if (
    args.job.photoNames &&
    (args.job.photoNames.length > MAX_PHOTO_NAMES ||
      args.job.photoNames.some((n) => n.length > MAX_PHOTO_NAME_CHARS))
  ) {
    throw new ConvexError(
      `Too many photo names. Send ${MAX_PHOTO_NAMES} or fewer.`,
    );
  }
  const email = clipOpt(args.email, 200);
  if (email && !isEmail(email)) {
    throw new ConvexError("Enter a valid email or leave it blank.");
  }

  // Accept either a fresh Turnstile token or a session that verified one
  // within the last 15 minutes (the estimate step already ran a check).
  let verified = false;
  if (args.turnstileToken) {
    verified = await verifyTurnstile(args.turnstileToken);
  }
  if (!verified) {
    verified = await ctx.runQuery(internal.sessions.isVerified, {
      sessionId: args.sessionId,
    });
  }
  if (!verified) {
    throw new ConvexError(
      "Verification failed. Reload the page and try again.",
    );
  }

  await limitQuoteSubmit(ctx, args.sessionId);

  // Uploaded files: photos for every job, drawings and CAD files for CNC,
  // plus one competitor quote (photo or PDF). One bad file refuses the set.
  const uploads = args.files ?? [];
  const files: StoredFile[] = [];
  const fileLinks: { name: string; url: string }[] = [];
  let competitorLink: { name: string; url: string } | undefined;
  if (uploads.length) {
    const competitorCount = uploads.filter(
      (f) => f.kind === "competitor",
    ).length;
    let problem =
      uploads.length - competitorCount > MAX_UPLOAD_FILES
        ? `Send ${MAX_UPLOAD_FILES} files or fewer.`
        : competitorCount > 1
          ? "Send one competitor quote."
          : null;
    // Asked for the whole set before any type or size, so that a file a record
    // holds gets the answer of one that did not upload.
    if (!problem) {
      const free = await ctx.runQuery(internal.uploads.allFree, {
        storageIds: uploads.map((upload) => upload.storageId),
      });
      if (!free) problem = NOT_UPLOADED;
    }
    for (const upload of uploads) {
      if (problem) break;
      const name = clip(upload.name, 200);
      const meta = await ctx.runQuery(internal.uploads.fileMeta, {
        storageId: upload.storageId,
      });
      const url = meta ? await ctx.storage.getUrl(upload.storageId) : null;
      if (!meta || !url || !name) {
        problem = NOT_UPLOADED;
        break;
      }
      const file = { name, type: meta.contentType, size: meta.size };
      problem = !isSafeType(meta.contentType)
        ? `${name} is not a file type we can take. If it should be, reload the page and add it again.`
        : upload.kind === "competitor"
          ? rejectCompetitorFile(file)
          : rejectFile(args.job.type, file);
      files.push({
        storageId: upload.storageId,
        name,
        contentType: meta.contentType,
        size: meta.size,
        ...(upload.kind ? { kind: upload.kind } : {}),
      });
      if (upload.kind === "competitor") competitorLink = { name, url };
      else fileLinks.push({ name, url });
    }
    // Throwing is enough: the handler deletes every upload of a rejected
    // attempt, whichever check refused it.
    if (problem) throw new ConvexError(problem);
  }

  // A well-formed client id is a preference, not a promise: insertQuote keeps
  // it only if no request holds it already.
  const preferredRequestId =
    args.requestId && REQUEST_ID_FORMAT.test(args.requestId)
      ? args.requestId
      : undefined;

  // Prefer the server-side draft for this job type (it keeps the dollars a
  // low-confidence customer never saw); fall back to validating whatever the client sent.
  let estimate: Estimate | undefined;
  const serverDraft = await ctx.runQuery(
    internal.estimate.latestDraftForSession,
    { sessionId: args.sessionId, jobType: args.job.type },
  );
  if (serverDraft) {
    const parsed = estimateSchema.safeParse(serverDraft);
    if (parsed.success) estimate = parsed.data;
  }
  if (!estimate && args.estimate !== undefined && args.estimate !== null) {
    let plausible = false;
    try {
      plausible = JSON.stringify(args.estimate).length <= 20_000;
    } catch {
      plausible = false;
    }
    if (plausible) {
      const parsed = estimateSchema.safeParse(args.estimate);
      if (parsed.success) estimate = parsed.data;
    }
  }

  const quote = {
    name: clip(args.name, 120),
    company: clipOpt(args.company, 120),
    phone: clip(args.phone, FIELD_MAX.phone),
    email,
    job: {
      type: clip(args.job.type, 80),
      material: clipOpt(args.job.material, 80),
      desc: clip(args.job.desc, 4000),
      dims: clipOpt(args.job.dims, 200),
      thickness: clipOpt(args.job.thickness, 40),
      quantity: clipOpt(args.job.quantity, 40),
      timeline: clipOpt(args.job.timeline, 80),
      location: clipOpt(args.job.location, 300),
      compQuote: clipOpt(args.job.compQuote, 40),
      photoNames: args.job.photoNames
        ?.slice(0, 20)
        .map((n) => clip(n, 200))
        .filter(Boolean),
    },
    estimate,
    slot: clip(args.slot, 80),
  };

  // The mutation owns the id, so the row, the reply and the emails all use
  // the one it actually claimed.
  const { requestId } = await ctx.runMutation(internal.quotes.insertQuote, {
    ...quote,
    requestId: preferredRequestId,
    files: files.length ? files : undefined,
  });
  // The row references the uploads now. Nothing may delete them after this.
  owner.byQuote = true;
  const payload: QuotePayload = { requestId, ...quote };
  // Download links go in Eric's email only; the row keeps the storage ids.
  if (fileLinks.length) payload.files = fileLinks;
  if (competitorLink) payload.competitorFile = competitorLink;

  const sdk = emailSdk("quote emails");
  if (!sdk) return { ok: true, requestId };

  // Manual sends (not the component's batch queue) so the callback slot can
  // ride along as an .ics invite. Test mode redirects to Resend's sink
  // address until RESEND_TEST_MODE=false.
  const testMode = process.env.RESEND_TEST_MODE !== "false";
  const ics = buildCallbackIcs({
    requestId,
    slot: payload.slot,
    name: payload.name,
    phone: payload.phone,
    jobType: payload.job.type,
    desc: payload.job.desc,
    attendeeEmail: OWNER_EMAIL,
  });
  const attachments = ics
    ? [
        {
          filename: ics.filename,
          content: ics.contentBase64,
          contentType: "text/calendar; method=REQUEST",
        },
      ]
    : undefined;

  const sendWithInvite = async (
    to: string,
    subject: string,
    html: string,
    text: string,
    replyTo?: string[],
  ) => {
    const realTo = testMode ? "delivered@resend.dev" : to;
    await resend.sendEmailManually(
      ctx,
      { from: FROM, to: realTo, subject },
      async (emailId) => {
        const { data, error } = await sdk.emails.send({
          from: FROM,
          to: realTo,
          subject,
          html,
          text,
          replyTo,
          attachments,
          headers: { "Idempotency-Key": emailId },
        });
        if (error) throw new Error(`Resend send failed: ${error.message}`);
        if (!data) throw new Error("Resend send returned no data");
        return data.id;
      },
    );
  };

  try {
    const owner = buildOwnerEmail(payload);
    await sendWithInvite(
      OWNER_EMAIL,
      owner.subject,
      owner.html,
      owner.text,
      // The only user-supplied header value; validated as an email above.
      payload.email ? [payload.email] : undefined,
    );
  } catch (err) {
    console.error("Owner notification email failed", err);
  }

  if (payload.email) {
    try {
      const customer = buildCustomerEmail(payload);
      await sendWithInvite(
        payload.email,
        customer.subject,
        customer.html,
        customer.text,
      );
    } catch (err) {
      console.error("Customer confirmation email failed", err);
    }
  }

  return { ok: true, requestId };
}
