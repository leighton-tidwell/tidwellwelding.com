import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { person, setup, type T } from "./testing.setup";

const line = (id: string, description: string) => ({
  id,
  description,
  qty: 1,
  unit: "ea" as const,
  rateCents: 1000,
  taxable: false,
});
const slipLine = (id: string, description: string) => ({
  id,
  description,
  partNumber: "",
  qty: 1,
  unit: "ea" as const,
});

async function records(t: T) {
  const { token } = await person(t, "owner");
  const customerId = await t.mutation(api.customers.create, {
    token,
    customer: {
      kind: "company",
      name: "Example Mill",
      contact: { name: "Jo Reyes" },
    },
  });
  const jobId = await t.mutation(api.jobs.create, {
    token,
    customerId,
    title: "Gate",
  });
  return { token, customerId, jobId };
}
type Records = Awaited<ReturnType<typeof records>>;

/** For each kind: a new one, and how to save and read its lines. */
const KINDS = {
  quote: async (t: T, { token, jobId }: Records) => {
    const id = await t.mutation(api.shopQuotes.create, { token, jobId });
    return {
      make: line,
      save: (lines: ReturnType<typeof line>[], linesWere?: typeof lines) =>
        t.mutation(api.shopQuotes.update, {
          token,
          id,
          lineItems: lines,
          linesWere,
        }),
      read: async () =>
        (await t.query(api.shopQuotes.get, { token, id }))?.lineItems,
    };
  },
  invoice: async (t: T, { token, jobId }: Records) => {
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { jobId },
    });
    return {
      make: line,
      save: (lines: ReturnType<typeof line>[], linesWere?: typeof lines) =>
        t.mutation(api.invoices.update, {
          token,
          id,
          lineItems: lines,
          linesWere,
        }),
      read: async () =>
        (await t.query(api.invoices.get, { token, id }))?.lineItems,
    };
  },
  "packing slip": async (t: T, { token, customerId }: Records) => {
    const id = await t.mutation(api.packingSlips.create, {
      token,
      for: { customerId },
    });
    return {
      make: slipLine,
      save: (lines: ReturnType<typeof slipLine>[], linesWere?: typeof lines) =>
        t.mutation(api.packingSlips.update, {
          token,
          id,
          lineItems: lines,
          linesWere,
        }),
      read: async () =>
        (await t.query(api.packingSlips.get, { token, id }))?.lineItems,
    };
  },
};

describe.each(Object.keys(KINDS) as (keyof typeof KINDS)[])(
  "the lines of a %s",
  (kind) => {
    const start = async () => {
      const t = setup();
      // Each kind goes with its own sort of line, which the union can't tell.
      const doc = await (KINDS[kind] as typeof KINDS.quote)(
        t,
        await records(t),
      );
      const text = async () =>
        (await doc.read())?.map(({ description }) => description);
      return { ...doc, text };
    };

    test("a save keeps the line somebody else added or changed meanwhile", async () => {
      const { make, save, text } = await start();
      const was = [make("a", "Post"), make("b", "Rail")];
      await save(was);
      await save(
        [make("a", "Post, tall"), make("b", "Rail"), make("c", "Cap")],
        was,
      );
      await save([make("a", "Post"), make("b", "Rail, long")], was);
      expect(await text()).toEqual(["Post, tall", "Rail, long", "Cap"]);
    });

    test("a save sent before its page could show that a line was removed is refused", async () => {
      const { make, save, text } = await start();
      const was = [make("a", "Post"), make("b", "Rail")];
      await save(was);
      await save([make("b", "Rail")], was);
      const mine = [make("a", "Post, tall"), make("b", "Rail")];
      await expect(save(mine, was)).rejects.toThrow("Someone else has just");
      expect(await text()).toEqual(["Rail"]);
      // The page shows it by then, so this is their answer.
      await save(mine, [make("b", "Rail")]);
      expect(await text()).toEqual(["Post, tall", "Rail"]);
    });

    test("two lines with one id are refused", async () => {
      const { make, save, read } = await start();
      await expect(
        save([make("a", "Post"), make("a", "Rail")]),
      ).rejects.toThrow("same id");
      expect(await read()).toEqual([]);
    });
  },
);

test("taking the billing contact off does not remove somebody else picked meanwhile", async () => {
  const t = setup();
  const { token, customerId } = await records(t);
  const add = (name: string) =>
    t.mutation(api.customers.addContact, {
      token,
      customerId,
      name,
    });
  const [ana, ben] = [await add("Ana Holt"), await add("Ben Cole")];
  const pick = (contactId: Id<"contacts"> | null, was?: Id<"contacts">) =>
    t.mutation(api.customers.setBillingContact, {
      token,
      customerId,
      contactId,
      was,
    });
  const billing = async () =>
    (await t.query(api.customers.get, { token, id: customerId }))?.customer
      .billingContactId;
  await pick(ben);
  await pick(null, ana);
  expect(await billing()).toBe(ben);
  await pick(null, ben);
  expect(await billing()).toBeUndefined();
});
