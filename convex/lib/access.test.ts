import type { ConvexError } from "convex/values";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { readCallers } from "../callers.setup";
import { person, setup } from "../testing.setup";
import { mayRunSigning, requireAccessEvenLocked } from "./access";
import { NO_ROLE_MESSAGE, ROLES, type Role } from "./permissions";

afterEach(() => vi.unstubAllEnvs());

test("the gate for a locked person still asks for a session and the permission", async () => {
  const t = setup();
  const { id, token } = await person(t, "employee");
  const enter = (
    permission: Parameters<typeof requireAccessEvenLocked>[2] = "time.own",
    session = token,
  ) =>
    t.run((ctx) =>
      requireAccessEvenLocked(ctx, session, permission).then(
        ({ user, scope }) => ({ id: user._id, scope }),
        (error: ConvexError<string>) => error.data,
      ),
    );
  const set = (fields: Partial<Doc<"adminUsers">>) =>
    t.run((ctx) => ctx.db.patch(id, fields));
  const NO_ACCESS = "You do not have access to that.";
  const self = { id, scope: "own" };

  expect(await enter()).toEqual(self);
  expect(await enter("time.read.all")).toBe(NO_ACCESS);
  expect(await enter("time.own", "0".repeat(64))).toBe("Not signed in.");

  await set({ status: "deactivated" });
  expect(await enter()).toBe("Not signed in.");
  await set({ status: "active", role: undefined });
  expect(await enter()).toBe(NO_ROLE_MESSAGE);
  await set({ role: "employee" });
  expect(await enter()).toEqual(self);

  const override = await t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      userId: id,
      permission: "time.own",
      effect: "deny",
      reason: "Made up",
      grantedBy: id,
      createdAt: Date.now(),
    }),
  );
  expect(await enter()).toBe(NO_ACCESS);
  await t.run((ctx) => ctx.db.delete(override));
  expect(await enter()).toEqual(self);

  await t.run(async (ctx) => {
    for (const session of await ctx.db.query("adminSessions").collect()) {
      await ctx.db.patch(session._id, { expiresAt: Date.now() });
    }
  });
  expect(await enter()).toBe("Not signed in.");
});

describe("who may run signing", () => {
  /** Two active owners and two active developers. The settings name the first
   * of each. */
  async function staff() {
    const t = setup();
    const add = (email: string, role: Role) =>
      t.run((ctx) =>
        ctx.db.insert("adminUsers", {
          email,
          role,
          status: "active",
          createdAt: 1,
        }),
      );
    const owner = await add("owner@example.com", "owner");
    const otherOwner = await add("other-owner@example.com", "owner");
    const developer = await add("developer@example.com", "developer");
    const otherDeveloper = await add("other-dev@example.com", "developer");
    vi.stubEnv("ADMIN_OWNER_ID", owner);
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer);
    /** Everybody who may, as the database is now. */
    const who = () =>
      t.run(async (ctx) => {
        const may: Id<"adminUsers">[] = [];
        for (const user of await ctx.db.query("adminUsers").collect()) {
          if (await mayRunSigning(ctx, user)) may.push(user._id);
        }
        return may;
      });
    const set = (id: Id<"adminUsers">, to: Partial<Doc<"adminUsers">>) =>
      t.run((ctx) => ctx.db.patch(id, to));
    return { t, owner, otherOwner, developer, otherDeveloper, who, set };
  }

  test("only the two accounts in the settings", async () => {
    const { owner, developer, who } = await staff();
    expect(await who()).toEqual([owner, developer]);
  });

  test.each<[string, (id: string) => string | undefined]>([
    ["missing", () => undefined],
    ["empty", () => ""],
    ["an id no account has", () => "unknown"],
    ["its id with a space after it", (id) => `${id} `],
    ["its id twice", (id) => `${id},${id}`],
  ])("a setting that is %s names nobody", async (_, value) => {
    const { owner, developer, who } = await staff();
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", value(developer));
    expect(await who()).toEqual([owner]);
    // The second account needs the first one.
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer);
    vi.stubEnv("ADMIN_OWNER_ID", value(owner));
    expect(await who()).toEqual([]);
  });

  test("each only with its own role, and the second only while the first may", async () => {
    const { owner, developer, who, set } = await staff();
    for (const role of [...ROLES, undefined]) {
      await set(owner, { role });
      expect(await who()).toEqual(role === "owner" ? [owner, developer] : []);
    }
    await set(owner, { role: "owner" });
    for (const role of [...ROLES, undefined]) {
      await set(developer, { role });
      const both = role === "developer";
      expect(await who()).toEqual(both ? [owner, developer] : [owner]);
    }
  });

  test("each only while it is active, and the second only while the first may", async () => {
    const { owner, developer, who, set } = await staff();
    for (const [id, left] of [
      [owner, []],
      [developer, [owner]],
    ] as const) {
      for (const status of ["deactivated", "invited", undefined] as const) {
        await set(id, { status });
        expect(await who()).toEqual(left);
      }
      // Rows from before there was a status: a password makes them active.
      await set(id, { passwordSetAt: 1 });
      expect(await who()).toEqual([owner, developer]);
    }
  });

  test("nobody once the account in ADMIN_OWNER_ID is gone", async () => {
    const { t, owner, who } = await staff();
    await t.run((ctx) => ctx.db.delete(owner));
    expect(await who()).toEqual([]);
  });

  test("one id in both settings is no second account", async () => {
    const { owner, developer, who, set } = await staff();
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", owner);
    expect(await who()).toEqual([owner]);
    await set(owner, { role: "developer" });
    expect(await who()).toEqual([]);
    vi.stubEnv("ADMIN_OWNER_ID", developer);
    vi.stubEnv("ADMIN_SIGNING_DEVELOPER_ID", developer);
    expect(await who()).toEqual([]);
  });
});

describe("what works for a locked person", () => {
  const callers = readCallers();

  // A new one belongs here and in docs/onboarding-lock.md.
  test("only these functions", () => {
    expect(callers.open).toEqual([
      "auth.logout",
      "lib/access.liveSession",
      "lib/access.requireAccessEvenLocked",
      "lib/access.requireSessionEvenLocked",
      "lib/onboarding.ownOpenAssignment",
      "lib/onboardingAssign.startVideo",
      "lib/onboardingMessages.sendMessage",
      "lib/signing.prepareSignature",
      "lib/signing.requireAll",
      "lib/signing.requireOpened",
      "lib/signing.requirePaper",
      "lib/signing.requireReadyToSign",
      "lib/signing.requireSignedCopy",
      "lib/signing.saveSignature",
      "onboarding.mine",
      "onboarding.start",
      "onboardingMessages.send",
      "onboardingOpenFile.openFile",
      "onboardingVideos.get",
      "onboardingVideos.report",
      "onboardingVideos.start",
      "papers.find",
      "papers.open",
      "papers.openSigned",
      "papers.prepare",
      "papers.release",
      "papers.sign",
      "people.me",
      "people.signedIn",
      "signedCopyOpens.locate",
      "signedCopyOpens.releaseCopy",
      "signing.confirmPassword",
      "signing.currentConsent",
      "signing.recordSignature",
      "taxForms.begin",
      "taxForms.finish",
      "taxForms.start",
      "taxForms.state",
      "taxForms.status",
      "timeClock.addPunchLocation",
      "timeClock.clockIn",
      "timeClock.clockOut",
      "timeClock.myDay",
      "timeClock.switchTo",
    ]);
  });

  test("nothing gets around that list", () => {
    expect(callers.unclear).toEqual([]);
    expect(callers.readsSessions).toEqual(["convex/auth.ts"]);
    // Only Convex's own generated file.
    expect(callers.takesWhole).toEqual(["convex/lib/server.ts"]);
  });

  test("the list is made from every file in convex/", () => {
    // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
    const files = Object.keys(
      import.meta.glob(
        ["../**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}", "!../_generated/**"],
        { exhaustive: true } as object,
      ),
    ).map((path) =>
      path.startsWith("./")
        ? `convex/lib/${path.slice(2)}`
        : `convex/${path.slice(3)}`,
    );
    expect(files).toContain("convex/lib/access.ts");
    expect(callers.unread(files)).toEqual([]);
  });

  const GATE = `import { requireSessionEvenLocked } from "./lib/access";\n`;
  const API = `import { api } from "./_generated/api";\n`;

  test.each<[string, string | Record<string, string>, string[]]>([
    [
      "a function",
      `${GATE}export async function a(ctx: any) { await requireSessionEvenLocked(ctx, ""); }`,
      ["planted.a"],
    ],
    [
      "one that another one calls",
      `${GATE}const a = (ctx: any) => requireSessionEvenLocked(ctx, "");
export const b = { run: (ctx: any) => a(ctx) };`,
      ["planted.a", "planted.b"],
    ],
    [
      "the second of two in one statement",
      `${GATE}export let a = 1, b = (ctx: any) => requireSessionEvenLocked(ctx, "");`,
      ["planted.b"],
    ],
    [
      "a class",
      `${GATE}export class A { run(ctx: any) { return requireSessionEvenLocked(ctx, ""); } }`,
      ["planted.A"],
    ],
    [
      "a default export",
      `${GATE}export default (ctx: any) => requireSessionEvenLocked(ctx, "");`,
      ["planted.default"],
    ],
    [
      "a default export that is a function without a name",
      `${GATE}export default function (ctx: any) { return requireSessionEvenLocked(ctx, ""); }`,
      ["planted.default"],
    ],
    [
      "code that has no name",
      `${GATE}let a; a = requireSessionEvenLocked;`,
      ["planted.?"],
    ],
    [
      "another name in the import",
      `import { requireAccessEvenLocked as enter } from "./lib/access";
export const a = (ctx: any) => enter(ctx, "", "time.own");`,
      ["planted.a"],
    ],
    [
      "another name in an export",
      {
        "convex/planted.ts": `export { findSession as look } from "./auth";`,
        "convex/planted2.ts": `import { look } from "./planted";
export const a = (ctx: any) => look(ctx, "");`,
      },
      ["planted2.a"],
    ],
    [
      "another name by taking it apart",
      `${GATE}const { enter: go } = { enter: requireSessionEvenLocked };
export const a = (ctx: any) => go(ctx, "");`,
      ["planted.a", "planted.go"],
    ],
    [
      "a helper outside convex/",
      {
        "src/lib/planted.ts": `import { findSession } from "../../convex/auth";
export const look = (ctx: any) => findSession(ctx, "");`,
        "convex/planted.ts": `import { look } from "../src/lib/planted";
export const a = (ctx: any) => look(ctx);`,
      },
      ["planted.a", "src/lib/planted.look"],
    ],
    [
      "an action that asks people.me",
      `${API}export const a = async (ctx: any) => await ctx.runQuery(api.people.me, {});`,
      ["planted.a"],
    ],
    [
      "an action that asks people.signedIn",
      `${API}export const a = async (ctx: any) => await ctx.runQuery(api["people"].signedIn, {});`,
      ["planted.a"],
    ],
  ])("finds %s", (_, code, expected) => {
    const files =
      typeof code === "string" ? { "convex/planted.ts": code } : code;
    const known = new Set(callers.open);
    const { open } = readCallers(files);
    expect(open.filter((name) => !known.has(name))).toEqual(expected);
  });

  test.each<[string, string, Partial<ReturnType<typeof readCallers>>]>([
    [
      "a file that looks for a session itself",
      `export const a = (ctx: any) => ctx.db.query("adminSessions").first();`,
      { readsSessions: ["convex/auth.ts", "convex/planted.ts"] },
    ],
    [
      "a file that takes in all of lib/access",
      `import * as access from "./lib/access";\nexport const a = [access];`,
      { takesWhole: ["convex/lib/server.ts", "convex/planted.ts"] },
    ],
    [
      "a file that hands on all of lib/access",
      `export * from "./lib/access";`,
      { takesWhole: ["convex/lib/server.ts", "convex/planted.ts"] },
    ],
    [
      "a file that loads lib/access while it runs",
      `export const a = async () => await import("./lib/access");`,
      { takesWhole: ["convex/lib/server.ts", "convex/planted.ts"] },
    ],
    [
      "a call whose function isn't written out",
      `${API}const { people } = api;\nexport const a = people.me;`,
      { unclear: ["planted.people"] },
    ],
  ])("finds %s", (_, code, expected) => {
    expect(readCallers({ "convex/planted.ts": code })).toMatchObject(expected);
  });
});
