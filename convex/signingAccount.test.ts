import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { ROLES } from "./lib/permissions";
import { check as internalCheck } from "./signingAccount";
import { person, setup } from "./testing.setup";

const NOW = Date.UTC(2026, 0, 5);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Every point, before the setting is changed. */
const READY = {
  exists: true,
  active: true,
  developer: true,
  hasPassword: true,
  noDenies: true,
  noOpenSetupLink: true,
  notAdminOwner: true,
  mayRunSigning: false,
};
const NO_ACCOUNT = Object.fromEntries(
  Object.keys(READY).map((point) => [point, false]),
);

/** An owner in `ADMIN_OWNER_ID` and a developer in no setting. Both chose a
 * password through a link, so each has a used one. */
async function staff() {
  const t = setup();
  const owner = await person(t, "owner");
  const { id } = await person(t, "developer");
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", undefined);
  const check = (of: string = id) =>
    t.query(internal.signingAccount.check, { id: of });
  const set = (to: Partial<Doc<"adminUsers">>) =>
    t.run((ctx) => ctx.db.patch(id, to));
  return { t, owner, id, check, set };
}

test("an account that is ready, before and after the setting names it", async () => {
  const { t, owner, id, check } = await staff();
  expect(await check()).toEqual(READY);
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", id);
  expect(await check()).toEqual({ ...READY, mayRunSigning: true });
  // The owner's account may no longer run signing, so this one may not either.
  await t.run((ctx) => ctx.db.patch(owner.id, { status: "deactivated" }));
  expect(await check()).toEqual(READY);
});

test("no account has exactly this id: no to every point", async () => {
  const { t, owner, id, check } = await staff();
  for (const other of ["", "unknown", `${id} `, `${id},${id}`]) {
    expect(await check(other)).toEqual(NO_ACCOUNT);
  }
  const session = await t.run((ctx) => ctx.db.query("adminSessions").first());
  expect(await check(session?._id)).toEqual(NO_ACCOUNT);
  await t.run((ctx) => ctx.db.delete(owner.id));
  expect(await check(owner.id)).toEqual(NO_ACCOUNT);
});

test("an id the database would read as the account's is still not exactly it", async () => {
  const { t, id } = await staff();
  const { _handler } = internalCheck as unknown as {
    _handler: (ctx: object, args: object) => Promise<unknown>;
  };
  /** With a lookup of our own, which convex-test can't do. */
  const check = (sent: string) =>
    t.run((ctx) => {
      const db = Object.create(ctx.db, { normalizeId: { value: () => id } });
      return _handler({ db }, { id: sent });
    });
  expect(await check(id)).toEqual(READY);
  expect(await check(`${id} `)).toEqual(NO_ACCOUNT);
});

test("not active, or another role", async () => {
  const { check, set } = await staff();
  for (const status of ["invited", "deactivated"] as const) {
    await set({ status });
    expect(await check()).toEqual({ ...READY, active: false });
  }
  await set({ status: "active" });
  for (const role of [...ROLES, undefined]) {
    await set({ role });
    const developer = role === "developer";
    expect(await check()).toEqual({ ...READY, developer });
  }
});

test.each(["passwordHash", "passwordSalt", "passwordSetAt"] as const)(
  "no password without its %s",
  async (field) => {
    const { check, set } = await staff();
    await set({ [field]: undefined });
    expect(await check()).toEqual({ ...READY, hasPassword: false });
  },
);

test("a deny from before the setting is found, until it expires", async () => {
  const { t, owner, id, check } = await staff();
  const save = (userId: typeof id, effect: "grant" | "deny", to?: number) =>
    t.run((ctx) =>
      ctx.db.insert("permissionOverrides", {
        userId,
        permission: "onboarding.manage",
        effect,
        reason: "Made up",
        grantedBy: owner.id,
        createdAt: NOW,
        expiresAt: to,
      }),
    );
  // A grant is no deny, and neither is somebody else's.
  await save(id, "grant");
  await save(owner.id, "deny");
  expect(await check()).toEqual(READY);

  await save(id, "deny", NOW + 1000);
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", id);
  const set = { ...READY, mayRunSigning: true };
  expect(await check()).toEqual({ ...set, noDenies: false });
  vi.setSystemTime(NOW + 1000);
  expect(await check()).toEqual(set);
  await save(id, "deny");
  expect(await check()).toEqual({ ...set, noDenies: false });
});

test("a setup link that could still be used is found", async () => {
  const { t, owner, id, check } = await staff();
  const send = (userId: typeof id) =>
    t.mutation(internal.auth.issuePasswordReset, { userId });
  await send(owner.id);
  expect(await check()).toEqual(READY);

  const token = await send(id);
  const reset = { ...READY, hasPassword: false, noOpenSetupLink: false };
  expect(await check()).toEqual(reset);
  const password = "another-long-password";
  await t.mutation(api.auth.setPassword, { token, password });
  expect(await check()).toEqual(READY);

  await send(id);
  expect(await check()).toEqual(reset);
  const link = await t.run((ctx) =>
    ctx.db.query("setupTokens").order("desc").first(),
  );
  vi.setSystemTime(link?.expiresAt ?? 0);
  expect(await check()).toEqual({ ...reset, noOpenSetupLink: true });
});

test("the owner's own account is not a second one", async () => {
  const { t, owner, check } = await staff();
  await t.run((ctx) => ctx.db.patch(owner.id, { role: "developer" }));
  vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", owner.id);
  expect(await check(owner.id)).toEqual({ ...READY, notAdminOwner: false });
});
