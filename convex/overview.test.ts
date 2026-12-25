import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { Permission, Role } from "./lib/permissions";
import schema from "./schema";
import { archiveAll } from "./testing.setup";

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
]);

const PASSWORD = "correct horse battery staple";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Tue 15 Dec 2026, noon CST.
const NOW = Date.parse("2026-12-15T18:00:00Z");

function setup() {
  const t = convexTest(schema, modules);
  rateLimiterComponent.register(t);
  return t;
}
let t: ReturnType<typeof setup>;
let owner: string;
let customerId: Id<"customers">;

async function signedIn(role: Role): Promise<string> {
  const email = `${role}@example.com`;
  const userId = await t.mutation(internal.auth.createAdminUser, {
    email,
    role,
    name: role,
  });
  const link = await t.mutation(internal.auth.issueSetupToken, { userId });
  await t.mutation(api.auth.setPassword, { token: link, password: PASSWORD });
  const res = await t.mutation(api.auth.login, { email, password: PASSWORD });
  if (!res.ok || !res.token) throw new Error(`login failed: ${res.error}`);
  return res.token;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  t = setup();
  owner = await signedIn("owner");
  customerId = await t.mutation(api.customers.create, {
    token: owner,
    customer: { kind: "company", name: "Carvell Grocers" },
  });
});
afterEach(() => vi.useRealTimers());

const lines = (cents: number) => [
  {
    qty: 1,
    unit: "ea" as const,
    description: "Rail",
    rateCents: cents,
    taxable: false,
  },
];

async function invoice(
  cents: number,
  fields: {
    status: "draft" | "sent" | "paid" | "void";
    issuedAt?: number;
    dueAt?: number;
    paymentsCents?: number;
    archivedAt?: number;
  },
) {
  const id = await t.mutation(api.invoices.create, {
    token: owner,
    for: { customerId },
  });
  await t.run((ctx) =>
    ctx.db.patch(id, {
      lineItems: lines(cents),
      taxRateBasisPoints: 0,
      ...fields,
    }),
  );
}

async function quote(
  cents: number,
  fields: {
    status: "draft" | "sent" | "accepted" | "declined";
    issuedAt?: number;
    validUntil?: number;
    archivedAt?: number;
  },
  create:
    | typeof api.shopQuotes.create
    | typeof api.shopQuotes.createProposal = api.shopQuotes.create,
) {
  const jobId = await t.mutation(api.jobs.create, {
    token: owner,
    customerId,
    title: "Rail",
  });
  const id = await t.mutation(create, { token: owner, jobId });
  await t.run((ctx) =>
    ctx.db.patch(id, {
      lineItems: lines(cents),
      taxRateBasisPoints: 0,
      ...fields,
    }),
  );
}

async function job(
  title: string,
  hours: number,
  fields: { status?: "in_progress" | "closed"; archivedAt?: number } = {},
) {
  const jobId = await t.mutation(api.jobs.create, {
    token: owner,
    customerId,
    title,
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(jobId, { status: "in_progress", ...fields });
    const user = await ctx.db.query("adminUsers").first();
    if (!user) throw new Error("nobody to work the hours");
    if (hours === 0) return;
    const shiftId = await ctx.db.insert("shifts", {
      userId: user._id,
      startedAt: NOW - hours * HOUR,
      endedAt: NOW,
    });
    await ctx.db.insert("timeEntries", {
      userId: user._id,
      shiftId,
      kind: "job",
      jobId,
      startedAt: NOW - hours * HOUR,
      endedAt: NOW,
    });
  });
  return jobId;
}

const money = (token = owner, day = "2026-12-15") =>
  t.query(api.overview.money, { token, day });
const hours = (token = owner) => t.query(api.overview.hours, { token });
const overview = async (token = owner) => ({
  money: await money(token),
  hours: await hours(token),
});

describe("the money", () => {
  test("counts what was sent and stands: no drafts, void or archived ones", async () => {
    await invoice(100, { status: "paid" });
    await invoice(2_000, { status: "sent", paymentsCents: 500 });
    await invoice(30_000, { status: "draft" });
    await invoice(400_000, { status: "void" });
    await invoice(5_000_000, { status: "paid", archivedAt: NOW });
    const { money } = await overview();
    expect(money?.billed.months.at(-1)).toEqual({
      month: "2026-12",
      count: 2,
      cents: 2_100,
    });
    expect(money?.billed.yearCents).toBe(2_100);
    expect(money?.owed.cents).toBe(1_500);
  });

  test("goes by the day it is asked about, so a page open past midnight moves on", async () => {
    await invoice(700, { status: "sent", dueAt: NOW });
    expect((await overview()).money?.owed.lateCents).toBe(0);
    expect((await money(owner, "2026-12-16"))?.owed.lateCents).toBe(700);
  });

  test("takes a day by a clock ahead or a page left open, and no other", async () => {
    for (const day of ["2026-12-13", "2026-12-17"]) {
      expect(await money(owner, day)).not.toBeNull();
    }
    for (const day of [
      "2026-12-12",
      "2026-12-18",
      "2000-01-01",
      "2026-02-30",
    ]) {
      await expect(money(owner, day)).rejects.toThrow("That is not a date.");
    }
  });

  test("an old invoice nobody paid is still owed, though no month shows it", async () => {
    await invoice(700, {
      status: "sent",
      issuedAt: NOW - 800 * DAY,
      dueAt: NOW - 770 * DAY,
    });
    const { money } = await overview();
    expect(money?.owed).toMatchObject({ cents: 700, lateCents: 700 });
    expect(money?.billed.months.every(({ count }) => count === 0)).toBe(true);
    expect(money?.everBilled).toBe(true);
  });

  test("a shop that has only drafts and archived bills has billed nothing yet", async () => {
    await invoice(700, { status: "draft" });
    await invoice(700, { status: "paid", archivedAt: NOW });
    expect((await overview()).money?.everBilled).toBe(false);
    await invoice(700, { status: "paid" });
    expect((await overview()).money?.everBilled).toBe(true);
  });

  test("a quote counts in the year it is dated, unless it is a draft or archived", async () => {
    await quote(100, { status: "accepted" });
    await quote(2_000, { status: "sent", validUntil: NOW + DAY });
    await quote(30_000, { status: "sent", validUntil: NOW - DAY });
    await quote(400_000, { status: "accepted", issuedAt: NOW - 365 * DAY });
    await quote(5_000_000, { status: "draft" });
    await quote(60_000_000, { status: "accepted", archivedAt: NOW });
    expect((await overview()).money?.quotes).toEqual({
      accepted: { count: 1, cents: 100 },
      waiting: { count: 1, cents: 2_000 },
      lost: { count: 1, cents: 30_000 },
    });
  });

  test("proposals are counted by themselves, by the same rules", async () => {
    const { createProposal } = api.shopQuotes;
    await quote(100, { status: "accepted" });
    await quote(7_000, { status: "accepted" }, createProposal);
    // One with no last day never runs out.
    await quote(20_000, { status: "sent" }, createProposal);
    await quote(300_000, { status: "draft" }, createProposal);
    const none = { count: 0, cents: 0 };
    expect((await overview()).money).toMatchObject({
      quotes: { accepted: { count: 1, cents: 100 }, waiting: none, lost: none },
      proposals: {
        accepted: { count: 1, cents: 7_000 },
        waiting: { count: 1, cents: 20_000 },
        lost: none,
      },
    });
  });
});

describe("the hours", () => {
  test("the five jobs under way with the most, each as its own page has it", async () => {
    for (const [title, hours] of [
      ["Gate", 1],
      ["Rail", 6],
      ["Stairs", 3],
      ["Frame", 2],
      ["Tank", 5],
      ["Hinge", 4],
      ["Not started", 0],
    ] as const) {
      await job(title, hours);
    }
    await job("Finished", 20, { status: "closed" });
    await job("Put away", 30, { archivedAt: NOW });
    const { hours } = await overview();
    expect(hours?.most.map(({ title }) => title)).toEqual([
      "Rail",
      "Tank",
      "Hinge",
      "Stairs",
      "Frame",
    ]);
    expect(hours).toMatchObject({ jobCount: 7, totalMinutes: 21 * 60 });
    for (const { _id, minutes } of hours?.most ?? []) {
      const own = await t.query(api.timeClock.jobHours, {
        token: owner,
        jobId: _id,
      });
      expect(minutes).toBe(own?.totalMinutes);
    }
  });
});

describe("a job or a customer archived with everything on it", () => {
  /** A job under way with its hours, a quote, a sent invoice, and an accepted
   * proposal with one milestone billed. */
  async function busyJob() {
    const token = owner;
    const jobId = await job("Rail", 2);
    const make = async (
      create:
        | typeof api.shopQuotes.create
        | typeof api.shopQuotes.createProposal,
      cents: number,
    ) => {
      const id = await t.mutation(create, { token, jobId });
      await t.mutation(api.shopQuotes.update, {
        token,
        id,
        lineItems: lines(cents),
        taxRateBasisPoints: 0,
      });
      return id;
    };
    const answer = async (id: Id<"shopQuotes">) => {
      for (const status of ["sent", "accepted"] as const) {
        await t.mutation(api.shopQuotes.setStatus, { token, id, status });
      }
    };
    await answer(await make(api.shopQuotes.create, 7_000));
    const proposal = await make(api.shopQuotes.createProposal, 100_000);
    await t.mutation(api.shopQuotes.update, {
      token,
      id: proposal,
      proposalWas: { splitBy: "percent", milestones: [] },
      proposal: {
        splitBy: "percent",
        milestones: ["a", "b"].map((id) => ({
          id,
          name: id,
          share: 5_000,
          due: "When done",
          daysToPay: 0,
        })),
      },
    });
    await answer(proposal);
    const milestone = await t.mutation(api.invoices.createFromMilestone, {
      token,
      id: proposal,
      milestoneId: "a",
      cents: 50_000,
    });
    const plain = await t.mutation(api.invoices.create, {
      token,
      for: { jobId },
    });
    await t.mutation(api.invoices.update, {
      token,
      id: plain,
      lineItems: lines(3_000),
      taxRateBasisPoints: 0,
    });
    for (const id of [milestone, plain]) {
      await t.mutation(api.invoices.setStatus, { token, id, status: "sent" });
    }
    return jobId;
  }

  test.each(["job", "customer"] as const)(
    "leaves every figure with the %s, and comes back to the same ones",
    async (kind) => {
      const empty = await overview();
      const jobId = await busyJob();
      const full = await overview();
      expect(full.money).toMatchObject({
        billed: { yearCents: 53_000 },
        owed: { cents: 53_000 },
        quotes: { accepted: { count: 1, cents: 7_000 } },
        proposals: { accepted: { count: 1, cents: 100_000 } },
      });
      expect(full.hours).toMatchObject({ jobCount: 1, totalMinutes: 120 });

      const root =
        kind === "job"
          ? ({ kind, id: jobId } as const)
          : ({ kind, id: customerId } as const);
      await archiveAll(t, { token: owner, root });
      expect(await overview()).toEqual(empty);
      if (kind === "job") {
        const [customer] = await t.query(api.customers.list, { token: owner });
        expect(customer?.owed?.cents).toBe(0);
        const page = await t.query(api.customers.get, {
          token: owner,
          id: customerId,
        });
        expect(page?.billedCents).toBe(0);
      }

      await archiveAll(t, { token: owner, root, archived: false });
      expect(await overview()).toEqual(full);
    },
  );
});

describe("who sees what", () => {
  beforeEach(async () => {
    await invoice(987_654, { status: "sent" });
    await job("Rail", 2);
  });

  const override = (
    role: Role,
    permission: Permission,
    effect: "grant" | "deny",
  ) =>
    t.run(async (ctx) => {
      const user = await ctx.db
        .query("adminUsers")
        .filter((q) => q.eq(q.field("email"), `${role}@example.com`))
        .unique();
      if (!user) throw new Error(`no ${role} account`);
      await ctx.db.insert("permissionOverrides", {
        userId: user._id,
        permission,
        effect,
        reason: "Made up",
        grantedBy: user._id,
        createdAt: NOW,
      });
    });

  test("a manager given the money gets no hours", async () => {
    const manager = await signedIn("manager");
    await override("manager", "financials.read", "grant");
    const page = await overview(manager);
    expect(page.money?.owed.cents).toBe(987_654);
    expect(page.hours).toBeNull();
  });

  test("HR gets the hours and no money", async () => {
    const page = await overview(await signedIn("hr"));
    expect(page.money).toBeNull();
    expect(page.hours?.totalMinutes).toBe(120);
    expect(JSON.stringify(page)).not.toContain("987654");
  });

  test("someone who may read hours but not jobs is not told whose job it is", async () => {
    const hr = await signedIn("hr");
    expect((await overview(hr)).hours?.most[0]?.customerName).toBe(
      "Carvell Grocers",
    );
    await override("hr", "jobs.read.all", "deny");
    const page = await overview(hr);
    expect(page.hours?.most[0]?.title).toBe("Rail");
    expect(JSON.stringify(page)).not.toContain("Carvell");
  });

  test.each(["manager", "employee"] as const)("%s is refused", async (role) => {
    const token = await signedIn(role);
    await expect(money(token)).rejects.toThrow(ConvexError);
    await expect(hours(token)).rejects.toThrow(ConvexError);
  });
});
