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
      await expect(save(mine, was)).rejects.toThrow(
        "a line that you changed too: “Post, tall”. Check it",
      );
      expect(await text()).toEqual(["Rail"]);
      // The page shows it by then, so this is their answer.
      await save(mine, [make("b", "Rail")]);
      expect(await text()).toEqual(["Post, tall", "Rail"]);
    });

    test("a save that removes a line somebody else has just changed is refused", async () => {
      const { make, save, text } = await start();
      const was = [make("a", "Post"), make("b", "Rail")];
      await save(was);
      const changed = [make("a", "Post, tall"), make("b", "Rail")];
      await save(changed, was);
      const mine = [make("b", "Rail")];
      await expect(save(mine, was)).rejects.toThrow(
        "a line that you changed too: “Post”. Check it",
      );
      expect(await text()).toEqual(["Post, tall", "Rail"]);
      await save(mine, changed);
      expect(await text()).toEqual(["Rail"]);
    });

    test("a refusal names three of the lines at most, by the words of the one saving", async () => {
      const { make, save } = await start();
      const lines = (end: string) =>
        ["Post", "Rail", "", "Cap"].map((words, i) =>
          make(`${i}`, words === "" && end === "" ? "" : `${words}${end}`),
        );
      const was = lines("");
      await save(was);
      await save(lines(", theirs"), was);
      await expect(save(lines(", mine"), was)).rejects.toThrow(
        "too: “Post, mine”, “Rail, mine”, “, mine” and 1 more. Check them",
      );
    });

    test("a refusal tells lines with the same words apart by their saved numbers", async () => {
      const { make, save } = await start();
      const was = [make("a", "Post"), make("b", "Rail"), make("c", "Post")];
      await save(was);
      const changed = (qty: number) => [
        make("a", "Post"),
        { ...make("b", "Rail"), qty },
        { ...make("c", "Post"), qty },
      ];
      await save(changed(3), was);
      await expect(save(changed(7), was)).rejects.toThrow(
        "too: “Rail”, “Post” (saved line 3). Check them",
      );
    });

    test("a refusal says when a line has no words, or was removed", async () => {
      const { make, save } = await start();
      const was = [make("a", "Post"), make("b", ""), make("c", "")];
      await save(was);
      const theirs = [
        make("a", "Post"),
        make("b", "B"),
        { ...make("c", ""), qty: 3 },
      ];
      await save(theirs, was);
      await expect(
        save([make("b", "Mine"), { ...make("c", ""), qty: 7 }], was),
      ).rejects.toThrow(
        "too: “Mine”, a line without a description. Check them",
      );
      await expect(save([make("a", "Post")], was)).rejects.toThrow(
        "too: a line you removed, a line you removed. Check them",
      );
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

test("two people picking who gets the invoices do not undo each other", async () => {
  const t = setup();
  const { token, customerId } = await records(t);
  const add = (name: string) =>
    t.mutation(api.customers.addContact, { token, customerId, name });
  const [ana, ben] = [await add("Ana Holt"), await add("Ben Cole")];
  const save = (
    id: Id<"contacts">,
    billing: { on: boolean; was: Id<"contacts"> | null },
    title?: string,
  ) => t.mutation(api.customers.updateContact, { token, id, billing, title });
  const page = async () =>
    await t.query(api.customers.get, { token, id: customerId });
  const billed = async () => (await page())?.customer.billingContactId;

  await save(ben, { on: true, was: null });
  // Ana's form was opened before that. Nothing of a refused save is stored.
  await expect(save(ana, { on: true, was: null }, "Buyer")).rejects.toThrow(
    "Someone else has just changed who gets the invoices",
  );
  expect(await billed()).toBe(ben);
  expect((await page())?.contacts.map(({ title }) => title)).not.toContain(
    "Buyer",
  );
  await save(ana, { on: true, was: ben });
  expect(await billed()).toBe(ana);
  // Taking Ben off leaves Ana, and taking Ana off leaves nobody.
  await save(ben, { on: false, was: ben });
  expect(await billed()).toBe(ana);
  await save(ana, { on: false, was: ana });
  expect(await billed()).toBeUndefined();
});

test.each(["quote", "invoice"] as const)(
  "the lines two people add to one %s can't come to over a billion dollars together",
  async (kind) => {
    const t = setup();
    const doc = await KINDS[kind](t, await records(t));
    const half = (id: string) => ({
      ...line(id, id),
      rateCents: 60_000_000_000,
    });
    await doc.save([]);
    await doc.save([half("a")], []);
    await expect(doc.save([half("b")], [])).rejects.toThrow("over $1 billion");
    expect(await doc.read()).toHaveLength(1);
  },
);

/** For each kind: how to save and read one of its boxes. */
const BOXES = {
  quote: async (t: T, { token, jobId }: Records) => {
    const id = await t.mutation(api.shopQuotes.create, { token, jobId });
    return {
      save: (notes: string, was?: string) =>
        t.mutation(api.shopQuotes.update, {
          token,
          id,
          notes,
          were: was === undefined ? undefined : { notes: was },
        }),
      read: async () =>
        (await t.query(api.shopQuotes.get, { token, id }))?.notes,
    };
  },
  invoice: async (t: T, { token, jobId }: Records) => {
    const id = await t.mutation(api.invoices.create, { token, for: { jobId } });
    return {
      save: (notes: string, was?: string) =>
        t.mutation(api.invoices.update, {
          token,
          id,
          notes,
          were: was === undefined ? undefined : { notes: was },
        }),
      read: async () => (await t.query(api.invoices.get, { token, id }))?.notes,
    };
  },
  "packing slip": async (t: T, { token, customerId }: Records) => {
    const id = await t.mutation(api.packingSlips.create, {
      token,
      for: { customerId },
    });
    return {
      save: (tracking: string, was?: string) =>
        t.mutation(api.packingSlips.update, {
          token,
          id,
          tracking,
          were: was === undefined ? undefined : { tracking: was },
        }),
      read: async () =>
        (await t.query(api.packingSlips.get, { token, id }))?.tracking,
    };
  },
  job: async (t: T, { token, jobId: id }: Records) => ({
    save: (title: string, was?: string) =>
      t.mutation(api.jobs.update, {
        token,
        id,
        title,
        were: was === undefined ? undefined : { title: was },
      }),
    read: async () => (await t.query(api.jobs.get, { token, id }))?.job.title,
  }),
  customer: async (t: T, { token, customerId: id }: Records) => ({
    save: (name: string, was?: string) =>
      t.mutation(api.customers.update, {
        token,
        id,
        name,
        were: was === undefined ? undefined : { name: was },
      }),
    read: async () =>
      (await t.query(api.customers.get, { token, id }))?.customer.name,
  }),
  contact: async (t: T, { token, customerId }: Records) => {
    const id = await t.mutation(api.customers.addContact, {
      token,
      customerId,
      name: "Ana Holt",
    });
    return {
      save: (name: string, was?: string) =>
        t.mutation(api.customers.updateContact, {
          token,
          id,
          name,
          were: was === undefined ? undefined : { name: was },
        }),
      read: async () =>
        (
          await t.query(api.customers.get, { token, id: customerId })
        )?.contacts.find((contact) => contact._id === id)?.name,
    };
  },
};

test.each(Object.keys(BOXES) as (keyof typeof BOXES)[])(
  "a box of a %s that somebody else has just changed is not overwritten unseen",
  async (kind) => {
    const t = setup();
    const { save, read } = await BOXES[kind](t, await records(t));
    await save("First");
    await save("Theirs", "First");
    await expect(save("Mine", "First")).rejects.toThrow(
      "Someone else has just changed a box",
    );
    expect(await read()).toBe("Theirs");
    // The same words, or a change its sender has seen, are no clash.
    await save("Theirs", "First");
    await save("Mine", "Theirs");
    expect(await read()).toBe("Mine");
    // A tab from before an update says nothing about what it saw.
    await save("Old tab");
    expect(await read()).toBe("Old tab");
  },
);

test.each([
  ["the price", { lineItems: [{ ...line("a", "Post"), rateCents: 1e13 }] }],
  ["the discount", { discountCents: 1e13 }],
  ["the tax rate", { taxRateBasisPoints: 10_001 }],
  ["the tax rate", { taxRateBasisPoints: 8.25 }],
])(
  "an invoice refuses a number for %s that it can't count with",
  async (_, over) => {
    const t = setup();
    const { token, jobId } = await records(t);
    const id = await t.mutation(api.invoices.create, { token, for: { jobId } });
    await expect(
      t.mutation(api.invoices.update, { token, id, ...over }),
    ).rejects.toThrow(/billion|basis points/);
  },
);
