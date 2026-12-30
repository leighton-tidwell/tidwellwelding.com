import type { ConvexError } from "convex/values";
import { expect, test } from "vitest";
import type { Doc } from "../_generated/dataModel";
import { person, setup } from "../testing.setup";
import { requireAccessEvenLocked } from "./access";
import { NO_ROLE_MESSAGE } from "./permissions";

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
