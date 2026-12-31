import type { ConvexError } from "convex/values";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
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

/** The backend's own code, by file. The file's own name says whether it is a
 * test, not its folder's. */
const sources = Object.entries(
  import.meta.glob<string>(
    ["../**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}", "!../_generated/**"],
    // `exhaustive` also looks in hidden folders. Next's type doesn't know it.
    {
      query: "?raw",
      import: "default",
      eager: true,
      exhaustive: true,
    } as { query: "?raw"; import: "default"; eager: true },
  ),
).filter(([path]) => !/\.(test|setup)\.tsx?$/.test(path));

/** Every function and constant at the top of a file, with its code. Comments
 * are left out: they may name a gate. */
const declarations = sources.flatMap(([path, source]) =>
  source
    .replace(/^\s*\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "")
    .split(
      /^(?=(?:export |default |async |declare )*(?:function|const|let|var|class)\b)/m,
    )
    .map((code) => {
      const name = /^[\w ]*?\b(?:function|const|let|var|class)\s+(\w+)/.exec(
        code,
      );
      const file = path.replace(/^\.\.?\//, "").replace(/\.\w+$/, "");
      return {
        name: name?.[1] ?? "",
        file: path.startsWith("./") ? `lib/${file}` : file,
        code,
        isPublic: /^[^=(]*=\s*\w*(?:query|mutation|action)\(/i.test(code),
      };
    }),
);

// A new one belongs here and in docs/onboarding-lock.md.
test("only these functions work for a locked person", () => {
  // findSession is where every gate begins, so using it goes around them.
  const open = new Set(["findSession"]);
  const found = new Set<string>();
  // Whatever uses an open gate through a helper counts too.
  for (let before = -1; before < found.size; ) {
    before = found.size;
    for (const { name, file, code, isPublic } of declarations) {
      // The gates that the lock will close.
      if (["requireSession", "requireAccess", "requireWidest"].includes(name)) {
        continue;
      }
      const words = new Set(code.match(/\w+/g));
      if (name && [...open].some((gate) => gate !== name && words.has(gate))) {
        found.add(`${file}.${name}`);
        if (!isPublic) open.add(name);
      }
    }
  }
  expect([...found].sort()).toEqual([
    "auth.logout",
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
    "papers.prepare",
    "papers.release",
    "people.me",
    "people.signedIn",
    "signedCopyOpens.locate",
    "signedCopyOpens.releaseCopy",
    "signing.confirmPassword",
    "signing.currentConsent",
    "signing.isOn",
    "signing.recordSignature",
    "timeClock.addPunchLocation",
    "timeClock.clockOut",
    "timeClock.myDay",
  ]);
  // Under another name it would not be found.
  for (const { file, code } of declarations) {
    for (const gate of open) {
      expect(code, file).not.toMatch(new RegExp(`\\b${gate}\\s+as\\b`));
    }
  }
});
