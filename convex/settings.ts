import { ConvexError, v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import { requireAccess, requireWidest } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { assertSeen, keysOf } from "./lib/boxes";
import { shownName } from "./lib/names";
import {
  BUILT_IN_DEFAULTS,
  sameTerms,
  type Terms,
  termsBoxes,
  termsChanged,
  termsProblem,
  termsToStore,
  termsValidator,
} from "./lib/proposalTerms";
import { MILESTONE_MAX } from "./proposalMath";

/** Settings the shop owner controls. Stored in the database rather than code
 * so the admin console can edit them without a deploy, and so the values
 * never sit in the repo. */
export const LABOR_RATE_KEY = "laborRateHourly";

/** The one place the rate is read out of the table. Shared by the gated and
 * internal readers, and by any mutation that needs to price a line, so they
 * can never disagree about what counts as a usable rate. Returns dollars per
 * hour, or null when the owner has not set one. */
export async function readLaborRate(ctx: QueryCtx): Promise<number | null> {
  const row = await ctx.db
    .query("shopSettings")
    .withIndex("by_key", (q) => q.eq("key", LABOR_RATE_KEY))
    .unique();
  const value = row?.numberValue;
  return typeof value === "number" && value > 0 ? value : null;
}

/** Eric's billed labor rate, or null when it has not been set. Callers must
 * handle null by falling back to public market anchors — there is deliberately
 * no rate hardcoded anywhere in this codebase. */
export const getLaborRate = internalQuery({
  args: {},
  returns: v.union(v.number(), v.null()),
  handler: async (ctx) => await readLaborRate(ctx),
});

/** Dollars an hour. Well above any real rate, to catch a slip of the keys. */
const MAX_LABOR_RATE = 10_000;

/** It fills in the price of new lines, which is in whole cents. */
function assertRate(rate: number): void {
  const cents = Math.round(rate * 100);
  if (!(cents >= 1 && rate <= MAX_LABOR_RATE && rate === cents / 100)) {
    throw new Error(
      "Rate must be from $0.01 to $10,000 an hour, in whole cents.",
    );
  }
}

/** Seed or update the rate. Run it with the value at the command line:
 *   npx convex run --prod settings:setLaborRate '{"rate": 000}'
 * The admin console uses the gated wrappers below. */
export const setLaborRate = internalMutation({
  args: { rate: v.number() },
  returns: v.null(),
  handler: async (ctx, { rate }) => {
    assertRate(rate);
    const existing = await ctx.db
      .query("shopSettings")
      .withIndex("by_key", (q) => q.eq("key", LABOR_RATE_KEY))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        numberValue: rate,
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.insert("shopSettings", {
        key: LABOR_RATE_KEY,
        numberValue: rate,
        updatedAt: Date.now(),
      });
    }
    return null;
  },
});

/**
 * Session-gated wrappers for the admin console. The rate is never on the public
 * site. It prefills hourly quote and invoice lines, so whoever may change shop
 * settings or edit money can read it. The editor asks for it on every document
 * it opens, so someone who may only see money gets null, not a refusal: that is
 * also the answer when no rate is set. Changing it needs settings.shop.
 */
export const getLaborRateAdmin = query({
  args: { token: v.string() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { token }) => {
    const { permissions } = await requireWidest(ctx, token, [
      "settings.shop",
      "financials.write",
      "financials.read",
    ]);
    const mayReadRate =
      permissions.has("settings.shop") || permissions.has("financials.write");
    return mayReadRate ? await readLaborRate(ctx) : null;
  },
});

export const setLaborRateAdmin = mutation({
  args: { token: v.string(), rate: v.number() },
  returns: v.null(),
  handler: async (ctx, { token, rate }) => {
    await requireAccess(ctx, token, "settings.shop");
    assertRate(rate);
    const existing = await ctx.db
      .query("shopSettings")
      .withIndex("by_key", (q) => q.eq("key", LABOR_RATE_KEY))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        numberValue: rate,
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.insert("shopSettings", {
        key: LABOR_RATE_KEY,
        numberValue: rate,
        updatedAt: Date.now(),
      });
    }
    return null;
  },
});

const PROPOSAL_DEFAULTS_KEY = "proposalDefaults";

const proposalDefaultsRow = (ctx: QueryCtx) =>
  ctx.db
    .query("shopSettings")
    .withIndex("by_key", (q) => q.eq("key", PROPOSAL_DEFAULTS_KEY))
    .unique();

/** What a new proposal starts with. Read by mutations that start one, for a
 * caller who may not open the settings. */
export async function readProposalDefaults(
  ctx: QueryCtx,
): Promise<{ terms: Terms; daysToPay: number }> {
  return (
    (await proposalDefaultsRow(ctx))?.proposalDefaults ?? BUILT_IN_DEFAULTS
  );
}

export const getProposalDefaults = query({
  args: { token: v.string() },
  returns: v.object({ terms: termsValidator, daysToPay: v.number() }),
  handler: async (ctx, { token }) => {
    await requireAccess(ctx, token, "settings.shop");
    return await readProposalDefaults(ctx);
  },
});

const DEFAULTS_CHANGED = "settings.proposalDefaults";
const CHANGES_SHOWN = 10;

/** Who changed what new proposals start with, newest first. */
export const proposalDefaultsHistory = query({
  args: { token: v.string() },
  returns: v.object({
    changes: v.array(
      v.object({
        _id: v.id("auditLog"),
        at: v.number(),
        by: v.union(v.string(), v.null()),
        /** What each box of the terms that changed is called. */
        terms: v.array(v.string()),
        daysToPay: v.union(
          v.object({ from: v.number(), to: v.number() }),
          v.null(),
        ),
      }),
    ),
    more: v.boolean(),
  }),
  handler: async (ctx, { token }) => {
    await requireAccess(ctx, token, "settings.shop");
    const rows = ctx.db
      .query("auditLog")
      .withIndex("by_action", (q) => q.eq("action", DEFAULTS_CHANGED))
      .order("desc");
    const changes = [];
    for await (const { _id, at, actorId, before, after } of rows) {
      const terms = termsChanged(before.terms, after.terms);
      const daysToPay =
        before.daysToPay === after.daysToPay
          ? null
          : { from: before.daysToPay, to: after.daysToPay };
      // A save that changed nothing used to be written down too.
      if (terms.length === 0 && !daysToPay) continue;
      if (changes.length === CHANGES_SHOWN) return { changes, more: true };
      const actor = actorId ? await ctx.db.get(actorId) : null;
      changes.push({
        _id,
        at,
        by: actor ? shownName(actor) : null,
        terms,
        daysToPay,
      });
    }
    return { changes, more: false };
  },
});

const daysBox = { daysToPay: v.optional(v.number()) };

export const setProposalDefaults = mutation({
  args: {
    token: v.string(),
    terms: v.optional(v.object(termsBoxes)),
    /** What the terms boxes sent said before they were changed. A change
     * without it is refused. */
    termsWere: v.optional(v.object(termsBoxes)),
    ...daysBox,
    were: v.optional(v.object(daysBox)),
  },
  returns: v.null(),
  handler: async (ctx, { token, ...args }) => {
    const { user } = await requireAccess(ctx, token, "settings.shop");
    const stored = await readProposalDefaults(ctx);
    assertSeen(keysOf(daysBox), stored, args, args.were);
    const terms = termsToStore(stored.terms, args.terms ?? {}, args.termsWere);
    // Every new proposal would start with terms it can't be sent with.
    const problem = termsProblem(terms);
    if (problem) throw new ConvexError(`Not saved. ${problem}`);
    const daysToPay = args.daysToPay ?? stored.daysToPay;
    if (
      !Number.isInteger(daysToPay) ||
      daysToPay < 0 ||
      daysToPay > MILESTONE_MAX.daysToPay
    ) {
      throw new Error("Days to pay must be a whole number from 0 to 365");
    }
    if (sameTerms(terms, stored.terms) && daysToPay === stored.daysToPay) {
      return null;
    }
    const value = {
      proposalDefaults: { terms, daysToPay },
      updatedAt: Date.now(),
    };
    const row = await proposalDefaultsRow(ctx);
    if (row) await ctx.db.patch(row._id, value);
    else {
      await ctx.db.insert("shopSettings", {
        key: PROPOSAL_DEFAULTS_KEY,
        ...value,
      });
    }
    await writeAudit(ctx, {
      actorId: user._id,
      action: DEFAULTS_CHANGED,
      before: stored,
      after: value.proposalDefaults,
    });
    return null;
  },
});
