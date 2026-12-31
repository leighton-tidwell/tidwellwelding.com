import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { isLockedNow } from "./lib/onboardingLockNow";
import type { Role } from "./lib/permissions";
import type { StarterKey } from "./lib/starterTasks";
import {
  everyRow,
  giveTask,
  type NewHire,
  newHire,
  setLock,
  setSwitches,
} from "./lock.setup";
import { person, setup, type T } from "./testing.setup";

/** Who may set somebody to On payroll while the lock is on. */

const REFUSAL =
  "Only the owner can set this person to On payroll, because they still have required tasks.";
const ROLE_FIRST =
  "An owner or developer can't be set to On payroll while the onboarding lock is on. Change their role first.";
const LATER = "2099-12-31";

type UserId = Id<"adminUsers">;
type Actor = { id: UserId; token: string };

let t: T;
/** The account that ADMIN_OWNER_ID names. */
let owner: Actor;
let otherOwner: Actor;
let developer: Actor;
let hr: Actor;

beforeEach(async () => {
  t = setup();
  owner = await person(t, "owner");
  otherOwner = await person(t, "manager");
  developer = await person(t, "developer");
  hr = await person(t, "hr");
  await t.run(async (ctx) => {
    // `newHire` needs the addresses of these two.
    await ctx.db.patch(otherOwner.id, {
      role: "owner",
      email: "other-owner@example.com",
    });
    // On payroll, so the lock is never for them.
    await ctx.db.patch(hr.id, {
      workType: "employee",
      email: "other-hr@example.com",
    });
  });
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  await setLock(t, true);
});

const refused = async (call: Promise<unknown>, message: string) => {
  const err = await call.catch((e: unknown) => e);
  expect(err, "expected a refusal").toBeInstanceOf(ConvexError);
  expect((err as ConvexError<string>).data).toContain(message);
};
const setType = (
  { token }: Actor,
  { id: userId }: { id: UserId },
  workType: "employee" | "contractor" = "employee",
) => t.mutation(api.people.setWorkType, { token, userId, workType });
const accountOf = async ({ id }: { id: UserId }) => {
  const account = await t.run((ctx) => ctx.db.get(id));
  if (!account) throw new Error("No account");
  return account;
};
const lockedNow = async (hire: NewHire) => {
  const account = await accountOf(hire);
  return await t.run((ctx) => isLockedNow(ctx, account));
};

/** Refused for everybody but the owner's account, with nothing written. Then
 * that account sets it. */
async function onlyTheOwner(hire: NewHire) {
  const before = await everyRow(t);
  for (const actor of [hr, developer, otherOwner]) {
    await refused(setType(actor, hire), REFUSAL);
  }
  expect(await everyRow(t)).toEqual(before);

  await setType(owner, hire);
  expect((await accountOf(hire)).workType).toBe("employee");
  const lines = await t.run((ctx) =>
    ctx.db
      .query("auditLog")
      .withIndex("by_target", (q) => q.eq("targetId", hire.id))
      .collect(),
  );
  expect(
    lines.filter(({ action }) => action === "user.workType"),
  ).toMatchObject([{ actorId: owner.id, after: "employee" }]);
}

const dropTask = (hire: NewHire, key: StarterKey) =>
  t.run((ctx) => ctx.db.delete(hire.taskOf(key)));

describe("only the owner's account sets it", () => {
  test.each<[string, () => Promise<NewHire>]>([
    ["an open task", () => newHire(t)],
    [
      "no stored work type and a manager",
      () => newHire(t, { role: "manager" }),
    ],
    [
      "a stored contractor",
      async () => {
        const hire = await newHire(t);
        await hire.account({ workType: "contractor" });
        return hire;
      },
    ],
    [
      "an invited account",
      async () => {
        const hire = await newHire(t);
        await hire.account({ status: "invited" });
        return hire;
      },
    ],
    [
      "a due date that is still ahead",
      async () => {
        const hire = await newHire(t, { dueOn: LATER });
        await hire.account({ onboardedAt: 1 });
        expect(await lockedNow(hire)).toBe(false);
        return hire;
      },
    ],
    [
      "a due date ahead and an account that is off",
      async () => {
        const hire = await newHire(t, { dueOn: LATER });
        await hire.account({ onboardedAt: 1, status: "deactivated" });
        return hire;
      },
    ],
    [
      "a starter task that was never given",
      async () => {
        const hire = await newHire(t, { open: [] });
        await dropTask(hire, "6A");
        return hire;
      },
    ],
    [
      "a starter task never given to an account that is off",
      async () => {
        const hire = await newHire(t, { open: [] });
        await dropTask(hire, "6A");
        await hire.account({ status: "deactivated" });
        return hire;
      },
    ],
    [
      "a starter key without a task",
      async () => {
        const hire = await newHire(t, { open: [] });
        await t.run(async (ctx) => {
          const rows = await ctx.db.query("onboardingStarterTasks").collect();
          const row = rows.find(({ key }) => key === "6A");
          if (!row) throw new Error("No row");
          await ctx.db.delete(row._id);
        });
        return hire;
      },
    ],
    [
      "a paper that was refused once and given again",
      async () => {
        const hire = await newHire(t, { open: [] });
        const about = { userId: hire.id, by: hire.by };
        await giveTask(t, about, "sign", { state: "declined", finishedAt: 1 });
        await giveTask(t, about, "sign");
        return hire;
      },
    ],
  ])("%s", async (_, make) => {
    await onlyTheOwner(await make());
  });

  describe.each([
    ["no row for the switches", null],
    ["signing off", { signingOn: false, w9On: true }],
    ["W-9s off", { signingOn: true, w9On: false }],
    ["both on", { signingOn: true, w9On: true }],
  ])("%s", (_, on) => {
    test.each<StarterKey>(["w9", "pay", "safety"])(
      "only %s is open",
      async (key) => {
        await setSwitches(t, owner.id, on);
        await onlyTheOwner(await newHire(t, { open: [key] }));
      },
    );

    test.each<StarterKey>(["w9", "pay", "safety"])(
      "only %s was never given",
      async (key) => {
        await setSwitches(t, owner.id, on);
        const hire = await newHire(t, { open: [] });
        await dropTask(hire, key);
        await onlyTheOwner(hire);
      },
    );
  });

  test("nobody does while no account is named", async () => {
    vi.stubEnv("ADMIN_OWNER_ID", "");
    const hire = await newHire(t);
    for (const actor of [owner, otherOwner, developer, hr]) {
      await refused(setType(actor, hire), REFUSAL);
    }
    expect((await accountOf(hire)).workType).toBeUndefined();
  });

  test("the named account doesn't once it isn't an owner", async () => {
    vi.stubEnv("ADMIN_OWNER_ID", hr.id);
    await refused(setType(hr, await newHire(t)), REFUSAL);
  });
});

test("turning the account off first and on again changes nothing", async () => {
  const hire = await newHire(t);
  const about = { token: hr.token, userId: hire.id };
  await t.mutation(api.people.setActive, { ...about, active: false });
  expect((await accountOf(hire)).status).toBe("deactivated");
  await refused(setType(hr, hire), REFUSAL);
  // `accounts.turnOn` without its email.
  await t.mutation(internal.accounts.prepareTurnOn, about);
  const { status, workType } = await accountOf(hire);
  expect(status).not.toBe("deactivated");
  expect(workType).toBeUndefined();
  await refused(setType(hr, hire), REFUSAL);
  expect(await lockedNow(hire)).toBe(true);
});

test.each<StarterKey>(["w9", "pay"])(
  "after a refused try, turning the switches on locks a person with only %s open",
  async (key) => {
    await setSwitches(t, owner.id, { signingOn: false, w9On: false });
    const hire = await newHire(t, { open: [key] });
    await refused(setType(hr, hire), REFUSAL);
    expect(await lockedNow(hire)).toBe(false);
    await setSwitches(t, owner.id, { signingOn: true, w9On: true });
    expect(await lockedNow(hire)).toBe(true);
  },
);

test("whoever may not set it at all gets that answer first", async () => {
  const peer = await newHire(t, { role: "hr" });
  await refused(setType(hr, peer), "below you");
  await refused(setType(developer, peer), REFUSAL);
});

describe("HR and a developer still set it", () => {
  /** Both may, and neither of them once `lock` has changed one thing. */
  const until = async (hire: NewHire, lock: () => Promise<unknown>) => {
    for (const actor of [hr, developer]) {
      await setType(actor, hire);
      expect((await accountOf(hire)).workType).toBe("employee");
      await hire.account({ workType: undefined });
    }
    await lock();
    for (const actor of [hr, developer]) {
      await refused(setType(actor, hire), REFUSAL);
    }
  };

  test.each([
    ["there is no row for it", null],
    ["it says off", false],
  ])("while the lock setting is off: %s", async (_, lock) => {
    await setLock(t, lock);
    await until(await newHire(t), () => setLock(t, true));
  });

  test("while every task is done", async () => {
    const hire = await newHire(t, { open: [] });
    await until(hire, () =>
      t.run((ctx) => ctx.db.patch(hire.taskOf("6A"), { state: "open" })),
    );
  });

  test("while only an optional task is open", async () => {
    const hire = await newHire(t, { open: [] });
    const about = { userId: hire.id, by: hire.by };
    const task = await giveTask(t, about, "video", { required: false });
    await until(hire, () =>
      t.run((ctx) => ctx.db.patch(task, { required: true })),
    );
  });

  test("a first Contractor, with an open task", async () => {
    const hire = await newHire(t);
    for (const actor of [hr, developer]) {
      await hire.account({ workType: undefined });
      await setType(actor, hire, "contractor");
      expect((await accountOf(hire)).workType).toBe("contractor");
      await refused(setType(actor, hire), REFUSAL);
    }
  });

  test("back to Contractor, with an open task", async () => {
    const hire = await newHire(t);
    for (const actor of [hr, developer]) {
      await hire.account({ workType: "employee" });
      await setType(actor, hire, "contractor");
      expect((await accountOf(hire)).workType).toBe("contractor");
      await refused(setType(actor, hire), REFUSAL);
    }
  });
});

describe.each<Role>(["owner", "developer"])(
  "while their role is %s",
  (role) => {
    const setRole = ({ id: userId }: NewHire, to: Role) =>
      t.mutation(api.people.setRole, {
        token: developer.token,
        userId,
        role: to,
      });

    test.each<[string, StarterKey[]]>([
      ["with an open task", ["6A"]],
      ["with every task done", []],
    ])("nobody sets it, %s", async (_, open) => {
      const hire = await newHire(t, { open });
      await hire.account({ role });
      const before = await everyRow(t);
      await refused(setType(developer, hire), ROLE_FIRST);
      // An owner may not change these two roles at all.
      await refused(setType(owner, hire), "below you");
      expect(await everyRow(t)).toEqual(before);
    });

    test("a developer still sets it while the lock setting is off", async () => {
      const hire = await newHire(t);
      await hire.account({ role });
      await setLock(t, false);
      await setType(developer, hire);
      expect((await accountOf(hire)).workType).toBe("employee");
      await hire.account({ workType: undefined });
      await setLock(t, true);
      await refused(setType(developer, hire), ROLE_FIRST);
    });

    test("a developer still sets Contractor", async () => {
      const hire = await newHire(t);
      await hire.account({ role });
      await setType(developer, hire, "contractor");
      expect((await accountOf(hire)).workType).toBe("contractor");
      await refused(setType(developer, hire), ROLE_FIRST);
    });

    test.each<[string, StarterKey, boolean]>([
      ["an open video", "6A", false],
      ["a W-9 they refused", "w9", true],
    ])(
      "changing the role and back leaves them locked by %s",
      async (_, key, isRefused) => {
        await setSwitches(t, owner.id, { signingOn: true, w9On: true });
        const hire = await newHire(t, { open: [key] });
        if (isRefused) {
          const refusal = {
            ...{ by: owner.id, at: 1, givenOn: 1 },
            ...{ how: "screen" as const, witness: { userId: hr.id } },
          };
          await t.run((ctx) => ctx.db.patch(hire.taskOf(key), { refusal }));
        }
        await setRole(hire, role);
        await refused(setType(developer, hire), ROLE_FIRST);
        await setRole(hire, "employee");
        await refused(setType(developer, hire), REFUSAL);
        expect((await accountOf(hire)).workType).toBe("contractor");
        expect(await lockedNow(hire)).toBe(true);
      },
    );
  },
);
