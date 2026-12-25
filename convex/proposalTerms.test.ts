import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { BUILT_IN_DEFAULTS, type Terms, termsOf } from "./lib/proposalTerms";
import type { Schedule } from "./proposalMath";
import { person, setup } from "./testing.setup";

const BUILT_IN = BUILT_IN_DEFAULTS.terms;
const LATE = "We stop work after ten late days.";
const TEN_DAYS: Schedule = {
  splitBy: "percent",
  milestones: [
    { id: "a", name: "Deposit", share: 10_000, due: "Today", daysToPay: 10 },
  ],
};

async function shop() {
  const t = setup();
  const { token } = await person(t, "owner");
  const customerId = await t.mutation(api.customers.create, {
    token,
    customer: {
      kind: "company",
      name: "Carvell Grocers",
      contact: { name: "Dana Whitfield" },
    },
  });
  const jobId = await t.mutation(api.jobs.create, {
    token,
    customerId,
    title: "Mezzanine",
  });
  /** What a page says that it was typed over: all it has drawn. */
  const shown = ({ own, ...boxes }: Terms) => ({ ...boxes, own: own ?? null });
  const start = (as = token) =>
    t.mutation(api.shopQuotes.createProposal, { token: as, jobId });
  type Id = Awaited<ReturnType<typeof start>>;
  return {
    t,
    token,
    jobId,
    start,
    defaults: () => t.query(api.settings.getProposalDefaults, { token }),
    setDefaults: async (
      boxes: Omit<
        Parameters<
          typeof t.mutation<typeof api.settings.setProposalDefaults>
        >[1],
        "token"
      >,
    ) => {
      const { terms } = await t.query(api.settings.getProposalDefaults, {
        token,
      });
      return await t.mutation(api.settings.setProposalDefaults, {
        token,
        termsWere: shown(terms),
        ...boxes,
      });
    },
    /** As the page does: milestones and terms go with what they were typed
     * over. */
    save: async (
      id: Id,
      boxes: Omit<
        Parameters<typeof t.mutation<typeof api.shopQuotes.update>>[1],
        "token" | "id"
      >,
    ) => {
      const quote = await t.query(api.shopQuotes.get, { token, id });
      return await t.mutation(api.shopQuotes.update, {
        token,
        id,
        ...(boxes.proposal && { proposalWas: quote?.proposal }),
        ...(boxes.terms &&
          quote?.proposal && { termsWere: shown(termsOf(quote.proposal)) }),
        ...boxes,
      });
    },
    get: async (id: Id) => {
      const quote = await t.query(api.shopQuotes.get, { token, id });
      if (!quote) throw new Error("no proposal");
      return quote;
    },
  };
}
const line = {
  id: "line-1",
  qty: 1,
  unit: "lot" as const,
  description: "Mezzanine frame",
  rateCents: 500_000,
  taxable: true,
};

describe("the shop's proposal defaults", () => {
  test("start as the built-in wording, and save box by box", async () => {
    const { defaults, setDefaults } = await shop();
    expect(await defaults()).toEqual(BUILT_IN_DEFAULTS);
    await setDefaults({ terms: { suspend: `  ${LATE} ` } });
    await setDefaults({ daysToPay: 10 });
    expect(await defaults()).toEqual({
      terms: { ...BUILT_IN, suspend: LATE },
      daysToPay: 10,
    });
  });

  test("do not undo somebody else's change unseen", async () => {
    const { defaults, setDefaults } = await shop();
    await setDefaults({
      terms: { suspend: LATE },
      termsWere: { suspend: BUILT_IN.suspend },
      daysToPay: 10,
      were: { daysToPay: 7 },
    });
    await expect(
      setDefaults({
        terms: { suspend: "Mine." },
        termsWere: { suspend: BUILT_IN.suspend },
      }),
    ).rejects.toThrow("Someone else has just changed a box");
    await expect(
      setDefaults({ daysToPay: 30, were: { daysToPay: 7 } }),
    ).rejects.toThrow("Someone else has just changed a box");
    // Another box is no clash.
    await setDefaults({
      terms: { other: "Cash or check." },
      termsWere: { other: "" },
    });
    expect(await defaults()).toEqual({
      terms: { ...BUILT_IN, suspend: LATE, other: "Cash or check." },
      daysToPay: 10,
    });
  });

  test("are not changed by a save that does not say what it was typed over", async () => {
    const { defaults, setDefaults } = await shop();
    for (const termsWere of [undefined, {}, { suspend: BUILT_IN.suspend }]) {
      await expect(
        setDefaults({ terms: { other: "Mine." }, termsWere }),
      ).rejects.toThrow("Not saved. Reload this page");
    }
    // Nothing is lost by one that changes nothing.
    await setDefaults({ terms: { ...BUILT_IN }, termsWere: undefined });
    expect(await defaults()).toEqual(BUILT_IN_DEFAULTS);
  });

  test("keep who changed them, and what they said before and after", async () => {
    const { t, setDefaults } = await shop();
    await setDefaults({ terms: { suspend: LATE }, daysToPay: 10 });
    const rows = await t.run((ctx) => ctx.db.query("auditLog").collect());
    const owner = await t.run((ctx) => ctx.db.query("adminUsers").first());
    expect(rows.at(-1)).toMatchObject({
      actorId: owner?._id,
      action: "settings.proposalDefaults",
      before: BUILT_IN_DEFAULTS,
      after: { terms: { ...BUILT_IN, suspend: LATE }, daysToPay: 10 },
    });
  });

  test("list their changes, newest first, and none for a save that changed nothing", async () => {
    const { t, token, defaults, setDefaults } = await shop();
    const history = () =>
      t.query(api.settings.proposalDefaultsHistory, { token });
    expect(await history()).toEqual({ changes: [], more: false });
    await setDefaults({ terms: { suspend: LATE } });
    await setDefaults({ daysToPay: 10 });
    const { terms, daysToPay } = await defaults();
    await setDefaults({ terms: { suspend: terms.suspend }, daysToPay });
    const rows = await t.run((ctx) =>
      ctx.db
        .query("auditLog")
        .withIndex("by_action", (q) =>
          q.eq("action", "settings.proposalDefaults"),
        )
        .collect(),
    );
    expect(rows).toHaveLength(2);
    // As such a save was written down before.
    await t.run((ctx) =>
      ctx.db.insert("auditLog", {
        action: "settings.proposalDefaults",
        before: { terms, daysToPay },
        after: { terms, daysToPay },
        at: Date.now(),
      }),
    );
    const by = expect.any(String);
    expect(await history()).toMatchObject({
      changes: [
        { terms: [], daysToPay: { from: 7, to: 10 }, by },
        { terms: ["Late payment"], daysToPay: null, by },
      ],
      more: false,
    });
  });

  test("list ten changes, however many saves changed nothing", async () => {
    const { t, token, defaults, setDefaults } = await shop();
    const history = () =>
      t.query(api.settings.proposalDefaultsHistory, { token });
    for (let days = 10; days < 20; days++) {
      await setDefaults({ daysToPay: days });
    }
    const same = await defaults();
    await t.run(async (ctx) => {
      for (let i = 0; i < 12; i++) {
        await ctx.db.insert("auditLog", {
          action: "settings.proposalDefaults",
          before: same,
          after: same,
          at: Date.now(),
        });
      }
    });
    const ten = await history();
    expect(ten.changes).toHaveLength(10);
    expect(ten.more).toBe(false);
    await setDefaults({ daysToPay: 20 });
    const { changes, more } = await history();
    expect(changes).toHaveLength(10);
    expect(changes[0]?.daysToPay).toEqual({ from: 19, to: 20 });
    expect(more).toBe(true);
  });

  test("are only for those who may change shop settings", async () => {
    const { t, defaults } = await shop();
    // Who may see the money may not see the settings for that.
    const manager = await person(t, "manager");
    await t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        userId: manager.id,
        permission: "financials.read",
        effect: "grant",
        reason: "test",
        grantedBy: manager.id,
        createdAt: 1,
      }),
    );
    const others = [await person(t, "employee"), await person(t, "hr")];
    for (const { token } of [manager, ...others]) {
      await expect(
        t.query(api.settings.getProposalDefaults, { token }),
      ).rejects.toThrow("You do not have access");
      await expect(
        t.query(api.settings.proposalDefaultsHistory, { token }),
      ).rejects.toThrow("You do not have access");
      await expect(
        t.mutation(api.settings.setProposalDefaults, { token, daysToPay: 1 }),
      ).rejects.toThrow("You do not have access");
    }
    expect((await defaults()).daysToPay).toBe(7);
  });

  test("refuse what a proposal could not be sent or printed with", async () => {
    const { defaults, setDefaults } = await shop();
    await expect(setDefaults({ terms: { own: "  " } })).rejects.toThrow(
      "Not saved. Write your own terms",
    );
    await expect(
      setDefaults({ terms: { other: "x".repeat(1001) } }),
    ).rejects.toThrow("up to 1,000 characters");
    await expect(
      setDefaults({ terms: { own: "x".repeat(6001) } }),
    ).rejects.toThrow("up to 6,000 characters");
    await expect(setDefaults({ terms: { other: "漢字" } })).rejects.toThrow(
      "can't print",
    );
    for (const daysToPay of [-1, 1.5, 366]) {
      await expect(setDefaults({ daysToPay })).rejects.toThrow(
        "whole number from 0 to 365",
      );
    }
    expect(await defaults()).toEqual(BUILT_IN_DEFAULTS);
  });
});

describe("a proposal's terms", () => {
  test("are copied when it is started, and outlive later defaults", async () => {
    const { t, token, start, get, setDefaults } = await shop();
    await setDefaults({ terms: { suspend: LATE }, daysToPay: 10 });
    // Whoever writes proposals need not be allowed to open the settings.
    const { id: userId, token: writer } = await person(t, "manager");
    for (const permission of ["financials.write", "jobs.read.all"] as const) {
      await t.mutation(api.people.setOverride, {
        token,
        userId,
        permission,
        effect: "grant",
        reason: "Writes the proposals",
      });
    }
    const id = await start(writer);
    await setDefaults({ terms: { suspend: "Newer." }, daysToPay: 30 });
    const old = await get(id);
    expect(old.proposal?.terms).toEqual({ ...BUILT_IN, suspend: LATE });
    // The days are only for milestones added from now on.
    expect(old.defaultDaysToPay).toBe(30);
    expect((await get(await start())).proposal?.terms?.suspend).toBe("Newer.");
  });

  test("save box by box, apart from the milestones", async () => {
    const { start, get, save } = await shop();
    const id = await start();
    await save(id, {
      terms: { exclusions: "Painting." },
      termsWere: { exclusions: "" },
    });
    // A page from before terms were added sends the milestones alone.
    await save(id, { proposal: TEN_DAYS });
    // And one that was open since then sends the terms it was given back.
    await save(id, { proposal: { ...TEN_DAYS, terms: BUILT_IN } });
    expect((await get(id)).proposal).toEqual({
      ...TEN_DAYS,
      terms: { ...BUILT_IN, exclusions: "Painting." },
    });
    await expect(
      save(id, {
        terms: { exclusions: "Concrete." },
        termsWere: { exclusions: "" },
      }),
    ).rejects.toThrow("Someone else has just changed a box");
  });

  test("start from the built-in wording on one from before they were added", async () => {
    const { t, start, get, save, setDefaults } = await shop();
    const id = await start();
    await t.run((ctx) => ctx.db.patch(id, { proposal: TEN_DAYS }));
    await setDefaults({ terms: { suspend: LATE } });
    await save(id, {
      terms: { other: "Cash or check." },
      termsWere: { other: "" },
    });
    expect((await get(id)).proposal?.terms).toEqual({
      ...BUILT_IN,
      other: "Cash or check.",
    });
  });

  test("written by the shop keep the boxes, and can be turned off", async () => {
    const { start, get, save } = await shop();
    const id = await start();
    await save(id, { terms: { own: "Our way." }, termsWere: { own: null } });
    expect((await get(id)).proposal?.terms).toEqual({
      ...BUILT_IN,
      own: "Our way.",
    });
    await save(id, { terms: { own: null }, termsWere: { own: "Our way." } });
    expect((await get(id)).proposal?.terms).toEqual(BUILT_IN);
  });

  test("written by the shop must say something once it is sent", async () => {
    const { t, token, start, get, save } = await shop();
    const id = await start();
    await save(id, {
      lineItems: [line],
      proposal: TEN_DAYS,
      terms: { own: "" },
    });
    const send = () =>
      t.mutation(api.shopQuotes.setStatus, { token, id, status: "sent" });
    await expect(send()).rejects.toThrow(
      "Status not changed. Write your own terms",
    );
    await save(id, { terms: { own: "Our way." } });
    await send();
    await expect(save(id, { terms: { own: " " } })).rejects.toThrow(
      "Not saved. Write your own terms",
    );
    expect((await get(id)).proposal?.terms?.own).toBe("Our way.");
  });

  test("are not changed by a save that does not say what it was typed over", async () => {
    const { start, get, save } = await shop();
    const id = await start();
    for (const terms of [{ other: "Mine." }, { own: "Mine." }]) {
      await expect(save(id, { terms, termsWere: undefined })).rejects.toThrow(
        "Not saved. Reload this page",
      );
    }
    await save(id, { terms: { ...BUILT_IN }, termsWere: undefined });
    expect((await get(id)).proposal?.terms).toEqual(BUILT_IN);
  });

  test("are never put on a quote", async () => {
    const { t, token, jobId, get, save } = await shop();
    const id = await t.mutation(api.shopQuotes.create, { token, jobId });
    await expect(save(id, { terms: { other: "x" } })).rejects.toThrow(
      "Only a proposal has terms",
    );
    expect((await get(id)).defaultDaysToPay).toBeUndefined();
  });

  test("can only be changed by the money roles", async () => {
    const { t, start } = await shop();
    const id = await start();
    for (const role of ["hr", "manager", "employee"] as const) {
      const { token } = await person(t, role);
      await expect(
        t.mutation(api.shopQuotes.update, { token, id, terms: { other: "x" } }),
      ).rejects.toThrow("You do not have access");
    }
  });
});
