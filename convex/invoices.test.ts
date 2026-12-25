import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.d.ts",
]);

/** auth.login is rate limited, so the component must be registered or every
 * sign-in in these tests throws before it reaches the credential check. */
function convexTestWithLimiter() {
  const t = convexTest(schema, modules);
  rateLimiterComponent.register(t);
  return t;
}

const PASSWORD = "a-long-enough-password";

/** A signed-in owner. Every admin call needs one of these. */
async function signedIn(t: ReturnType<typeof convexTest>) {
  const userId = await t.mutation(internal.auth.createAdminUser, {
    email: "eric@tidwellwelding.com",
  });
  const setupToken = await t.mutation(internal.auth.issueSetupToken, {
    userId,
  });
  await t.mutation(api.auth.setPassword, {
    token: setupToken,
    password: PASSWORD,
  });
  const result = await t.mutation(api.auth.login, {
    email: "eric@tidwellwelding.com",
    password: PASSWORD,
  });
  if (!result.ok || !result.token)
    throw new Error("login failed in test setup");
  return result.token;
}

describe("invoice numbering", () => {
  test("the first invoice of the day uses the bare date, matching his format", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });

    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
      issuedAt: Date.UTC(2026, 8, 14, 17, 0, 0), // 14 Sep 2026, midday CT
    });

    const invoice = await t.query(api.invoices.get, { token, id });
    expect(invoice?.number).toBe("TSWS-091426");
  });

  test("a second invoice the same day gets a -2 suffix, not a collision", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    const issuedAt = Date.UTC(2026, 8, 14, 17, 0, 0);

    const first = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
      issuedAt,
    });
    const second = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
      issuedAt,
    });
    const third = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
      issuedAt,
    });

    const numbers = await Promise.all(
      [first, second, third].map(
        async (id) => (await t.query(api.invoices.get, { token, id }))?.number,
      ),
    );
    expect(numbers).toEqual(["TSWS-091426", "TSWS-091426-2", "TSWS-091426-3"]);
  });

  test("a different day starts numbering over", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });

    await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
      issuedAt: Date.UTC(2026, 8, 14, 17, 0, 0),
    });
    const next = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
      issuedAt: Date.UTC(2026, 7, 27, 17, 0, 0),
    });

    const invoice = await t.query(api.invoices.get, { token, id: next });
    expect(invoice?.number).toBe("TSWS-082726");
  });
});

describe("invoices", () => {
  test("a new invoice starts as a draft with sane defaults", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });

    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });
    const invoice = await t.query(api.invoices.get, { token, id });

    expect(invoice?.status).toBe("draft");
    expect(invoice?.lineItems).toEqual([]);
    expect(invoice?.taxRateBasisPoints).toBe(825); // Granbury combined rate
    // Payment terms are gone; the due date says when to pay.
    expect(invoice).not.toHaveProperty("terms");
  });

  test("a new invoice defaults its due date to the day it was issued", async () => {
    // Eric's terms are due-on-receipt, so the useful default is today. He can
    // still move the date before generating the PDF.
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });

    const issuedAt = Date.UTC(2026, 7, 31, 15);
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
      issuedAt,
    });
    const invoice = await t.query(api.invoices.get, { token, id });

    expect(invoice?.dueAt).toBe(issuedAt);
  });

  test("the due date can be moved without touching the issue date", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });

    const issuedAt = Date.UTC(2026, 7, 31, 15);
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
      issuedAt,
    });

    const dueAt = Date.UTC(2026, 8, 30, 15);
    await t.mutation(api.invoices.update, { token, id, dueAt });

    const invoice = await t.query(api.invoices.get, { token, id });
    expect(invoice?.dueAt).toBe(dueAt);
    expect(invoice?.issuedAt).toBe(issuedAt);
  });

  test("reading an invoice returns server-computed totals, not client numbers", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });

    await t.mutation(api.invoices.update, {
      token,
      id,
      lineItems: [
        {
          qty: 32,
          unit: "hr",
          description: "Labor",
          rateCents: 16500,
          taxable: true,
        },
        {
          qty: 1,
          unit: "lot",
          description: "Fuel",
          rateCents: 3815,
          taxable: true,
        },
      ],
    });

    const invoice = await t.query(api.invoices.get, { token, id });
    expect(invoice?.totals.subtotalCents).toBe(531815);
    expect(invoice?.totals.taxCents).toBe(43875);
    expect(invoice?.totals.balanceCents).toBe(575690);
  });

  test("the invoice carries who it goes to so the editor needs one read", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: {
        kind: "individual",
        name: "Serrano Builds",
        phone: "(817) 555-0142",
      },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });

    const invoice = await t.query(api.invoices.get, { token, id });
    expect(invoice?.sendTo.name).toBe("Serrano Builds");
    expect(invoice?.sendTo.phone).toBe("(817) 555-0142");
  });

  test("status moves through the lifecycle the owner drives by hand", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });

    await t.mutation(api.invoices.setStatus, { token, id, status: "sent" });
    expect((await t.query(api.invoices.get, { token, id }))?.status).toBe(
      "sent",
    );

    await t.mutation(api.invoices.setStatus, { token, id, status: "paid" });
    expect((await t.query(api.invoices.get, { token, id }))?.status).toBe(
      "paid",
    );
  });

  test("a status picked before somebody else's change can't replace it unseen", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });
    const set = (status: "sent" | "void", was: "draft" | "sent") =>
      t.mutation(api.invoices.setStatus, {
        token,
        id,
        status,
        was,
        reason: status === "void" ? "Billed the wrong job" : undefined,
      });
    const stored = async () =>
      (await t.query(api.invoices.get, { token, id }))?.status;
    await set("sent", "draft");
    await expect(set("void", "draft")).rejects.toThrow(
      "Someone else has just set it to Sent.",
    );
    expect(await stored()).toBe("sent");
    // Both picked the same one: nothing is lost.
    await set("sent", "draft");
    // Seen, and pressed again.
    await set("void", "sent");
    expect(await stored()).toBe("void");
  });

  test("a paid invoice has nothing left to pay", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });
    const line = {
      qty: 2,
      unit: "ea" as const,
      description: "Gate hinge",
      rateCents: 5000,
      taxable: false,
    };
    await t.mutation(api.invoices.update, { token, id, lineItems: [line] });
    const money = async () => (await t.query(api.invoices.get, { token, id }))!;
    await t.mutation(api.invoices.setStatus, { token, id, status: "sent" });
    expect(await money()).toMatchObject({
      totals: { totalCents: 10000, paymentsCents: 0, balanceCents: 10000 },
    });
    // Somebody else changed the total after this page was drawn.
    const pay = (totalCents: number) =>
      t.mutation(api.invoices.setStatus, {
        token,
        id,
        status: "paid",
        was: "sent",
        totalCents,
      });
    await expect(pay(5000)).rejects.toThrow(
      "Status not changed. Someone else has just changed the total to $100.00.",
    );
    expect((await money()).status).toBe("sent");
    await pay(10000);
    expect(await money()).toMatchObject({
      totals: { totalCents: 10000, paymentsCents: 10000, balanceCents: 0 },
    });

    // Its words can still be put right, but not what it comes to.
    const save = (lineItems: (typeof line)[]) =>
      t.mutation(api.invoices.update, { token, id, lineItems });
    await save([{ ...line, description: "Gate hinges" }]);
    await expect(save([line, line])).rejects.toThrow(
      "This invoice is paid, so its total can't change.",
    );
    await t.mutation(api.invoices.setStatus, {
      token,
      id,
      status: "sent",
      reason: "The check bounced",
    });
    await save([line, line]);
    expect(await money()).toMatchObject({ totals: { balanceCents: 20000 } });
  });

  test("a line item with a negative rate is refused before it can be saved", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });

    await expect(
      t.mutation(api.invoices.update, {
        token,
        id,
        lineItems: [
          {
            qty: 1,
            unit: "ea",
            description: "Bad",
            rateCents: -500,
            taxable: true,
          },
        ],
      }),
    ).rejects.toThrow();
  });

  test("a fractional cent rate is refused rather than silently rounded", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });

    await expect(
      t.mutation(api.invoices.update, {
        token,
        id,
        lineItems: [
          {
            qty: 1,
            unit: "ea",
            description: "Bad",
            rateCents: 10.5,
            taxable: true,
          },
        ],
      }),
    ).rejects.toThrow();
  });
});

test("the invoice list names the job, or null without one", async () => {
  const t = convexTestWithLimiter();
  const token = await signedIn(t);
  const customerId = await t.mutation(api.customers.create, {
    token,
    customer: { kind: "individual", name: "Boyd" },
  });
  const jobId = await t.mutation(api.jobs.create, {
    token,
    customerId,
    title: "Gate",
  });
  await t.mutation(api.invoices.create, { token, for: { jobId } });
  await t.mutation(api.invoices.create, { token, for: { customerId } });

  const rows = await t.query(api.invoices.list, { token });
  expect(rows.map((row) => row.jobTitle)).toEqual(
    expect.arrayContaining(["Gate", null]),
  );
});

test("the invoice list never names another customer's job", async () => {
  const t = convexTestWithLimiter();
  const token = await signedIn(t);
  const add = (name: string) =>
    t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name },
    });
  const boyd = await add("Boyd");
  const sutton = await add("Sutton");
  const theirs = await t.mutation(api.jobs.create, {
    token,
    customerId: sutton,
    title: "Gate",
  });
  const id = await t.mutation(api.invoices.create, {
    token,
    for: { customerId: boyd },
  });
  await t.run((ctx) => ctx.db.patch("invoices", id, { jobId: theirs }));

  const rows = await t.query(api.invoices.list, { token });
  expect(rows.map((row) => row.jobTitle)).toEqual([null]);
});

describe("invoices — access control", () => {
  test("every invoice function refuses an unauthenticated caller", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });

    const bad = "not-a-real-session-token";
    await expect(t.query(api.invoices.list, { token: bad })).rejects.toThrow();
    await expect(
      t.query(api.invoices.get, { token: bad, id }),
    ).rejects.toThrow();
    await expect(
      t.mutation(api.invoices.create, { token: bad, for: { customerId } }),
    ).rejects.toThrow();
    await expect(
      t.mutation(api.invoices.update, { token: bad, id, notes: "hi" }),
    ).rejects.toThrow();
    await expect(
      t.mutation(api.invoices.setStatus, { token: bad, id, status: "paid" }),
    ).rejects.toThrow();
  });

  test("notes longer than the invoice's printed lines are refused", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
    });

    await expect(
      t.mutation(api.invoices.update, {
        token,
        id,
        notes: "one\ntwo\nthree\nfour\nfive\nsix",
      }),
    ).rejects.toThrow("Notes must fit");

    await t.mutation(api.invoices.update, {
      token,
      id,
      notes: "one\ntwo\nthree\nfour\nfive",
    });
    const saved = await t.query(api.invoices.get, { token, id });
    expect(saved?.notes).toBe("one\ntwo\nthree\nfour\nfive");
  });

  test("an invoice cannot reference a customer that does not exist", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    await t.run((ctx) => ctx.db.delete(customerId));

    await expect(
      t.mutation(api.invoices.create, { token, for: { customerId } }),
    ).rejects.toThrow(/customer/i);
  });
});

describe("shop settings", () => {
  test("the labor rate round-trips so the editor can prefill hourly lines", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);

    await t.mutation(api.settings.setLaborRateAdmin, { token, rate: 175 });
    expect(await t.query(api.settings.getLaborRateAdmin, { token })).toBe(175);
  });

  test("a labor rate no line could have as its price is refused", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    for (const rate of [
      0,
      0.009,
      95.555,
      10_000.01,
      Number.POSITIVE_INFINITY,
    ]) {
      await expect(
        t.mutation(api.settings.setLaborRateAdmin, { token, rate }),
      ).rejects.toThrow(
        "Rate must be from $0.01 to $10,000 an hour, in whole cents.",
      );
    }
  });

  test("the labor rate is not readable without a session", async () => {
    const t = convexTestWithLimiter();
    await expect(
      t.query(api.settings.getLaborRateAdmin, { token: "nope" }),
    ).rejects.toThrow();
  });
});

describe("invoice dates are held to the shared rules", () => {
  /** What the server told the caller, or null when it accepted the call. */
  async function refusal(call: Promise<unknown>): Promise<string | null> {
    const error = await call.then(
      () => null,
      (e: unknown) => e,
    );
    if (error === null) return null;
    expect(error).toBeInstanceOf(ConvexError);
    return String((error as ConvexError<string>).data);
  }

  async function invoice(t: ReturnType<typeof convexTest>, token: string) {
    const customerId = await t.mutation(api.customers.create, {
      token,
      customer: { kind: "individual", name: "Boyd" },
    });
    const issuedAt = Date.UTC(2026, 7, 31, 17);
    const id = await t.mutation(api.invoices.create, {
      token,
      for: { customerId },
      issuedAt,
    });
    return { id, customerId, issuedAt };
  }

  // Year 5: what a date box sends when someone types "0005".
  const yearFive = new Date(Date.UTC(2000, 2, 14, 18)).setUTCFullYear(5);

  test("a new invoice cannot be dated in a year nobody could mean", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const { customerId } = await invoice(t, token);
    for (const issuedAt of [yearFive, Date.UTC(2500, 0, 1, 18)]) {
      expect(
        await refusal(
          t.mutation(api.invoices.create, {
            token,
            for: { customerId },
            issuedAt,
          }),
        ),
      ).toBe("Invoice date needs a year from 2000 to 2100.");
    }
  });

  test("a due date in a nonsense year is refused and nothing is saved", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const { id, issuedAt } = await invoice(t, token);
    expect(
      await refusal(
        t.mutation(api.invoices.update, { token, id, dueAt: yearFive }),
      ),
    ).toBe("Due date needs a year from 2000 to 2100.");
    expect(
      await refusal(
        t.mutation(api.invoices.update, { token, id, dueAt: 1e300 }),
      ),
    ).toBe("Due date is not a date.");
    expect((await t.query(api.invoices.get, { token, id }))?.dueAt).toBe(
      issuedAt,
    );

    // An invoice saved before the rules keeps its dates and can still be
    // edited: the editor sends back the dates it was given with the real edit.
    await t.run(async (ctx) => {
      await ctx.db.patch(id, { issuedAt: yearFive, dueAt: yearFive });
    });
    await t.mutation(api.invoices.update, {
      token,
      id,
      issuedAt: yearFive,
      dueAt: yearFive,
      customerPo: "Gate repair",
    });
    expect((await t.query(api.invoices.get, { token, id }))?.customerPo).toBe(
      "Gate repair",
    );
  });

  test("an invoice cannot be due before the day it is dated", async () => {
    const t = convexTestWithLimiter();
    const token = await signedIn(t);
    const { id, issuedAt } = await invoice(t, token);
    const day = 24 * 60 * 60 * 1000;
    expect(
      await refusal(
        t.mutation(api.invoices.update, { token, id, dueAt: issuedAt - day }),
      ),
    ).toBe("The due date cannot be before the invoice date.");
    // Due on receipt, the same day, is fine.
    await t.mutation(api.invoices.update, { token, id, dueAt: issuedAt });
    // Moving the invoice date past the due date is the same mistake.
    expect(
      await refusal(
        t.mutation(api.invoices.update, {
          token,
          id,
          issuedAt: issuedAt + 30 * day,
        }),
      ),
    ).toBe("The due date cannot be before the invoice date.");
    // Moving both together is fine.
    await t.mutation(api.invoices.update, {
      token,
      id,
      issuedAt: issuedAt + 30 * day,
      dueAt: issuedAt + 60 * day,
    });
  });
});
