import type { FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { Audience } from "./lib/onboarding";
import { person, saveDocument, setup, type T } from "./testing.setup";

/** Off, as it is now, unless a test turns it on. */
const fake = vi.hoisted(() => ({ videos: false }));
vi.mock("./lib/videosCanBeGiven", async (original) => {
  const real = await original<typeof import("./lib/videosCanBeGiven")>();
  return {
    requireVideosCanBeGiven: () =>
      fake.videos ? undefined : real.requireVideosCanBeGiven(),
  };
});

type Signed = Awaited<ReturnType<typeof person>>;
type UserId = Id<"adminUsers">;
type TaskId = Id<"onboardingTasks">;
type Choices = FunctionReturnType<typeof api.onboardingChoices.choices>;

let t: T;
let hr: Signed;
let owner: Signed;
beforeEach(async () => {
  fake.videos = false;
  t = setup();
  hr = await person(t, "hr");
  owner = await person(t, "owner");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const account = (name: string, fields: Partial<Doc<"adminUsers">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("adminUsers", {
      ...{ email: `${name}@example.com`, name, role: "employee" },
      ...{ workType: "employee", status: "active", createdAt: 1 },
      ...fields,
    }),
  );
const newPage = (
  title: string,
  audience: Audience | undefined = "both",
  kind: "acknowledge" | "sign" = "acknowledge",
) =>
  t.run((ctx) =>
    saveDocument(ctx, owner.id, {
      ...{ title, kind, audience },
      files: {
        bucket: "signing",
        file: { key: title, sha256: fingerprint(title), bytes: 9 },
      },
    }),
  );
const fingerprint = (title: string) => title.charAt(0).repeat(64);
const change = (id: TaskId, fields: Partial<Doc<"onboardingTasks">>) =>
  t.run((ctx) => ctx.db.patch(id, fields));
const newW9 = async () => {
  const id = await newPage("W-9", "contractor");
  await change(id, { kind: "taxform" });
  return id;
};
const turnW9On = () =>
  t.run((ctx) =>
    ctx.db.insert("signSettings", {
      ...{ w9On: true, updatedAt: 1, updatedBy: owner.id },
    }),
  );
/** In Resources, for managers of resources and `roles`. */
const newVideo = (
  title: string,
  {
    ready = true,
    roles = [],
  }: { ready?: boolean; roles?: Doc<"resources">["roles"] } = {},
) =>
  t.run(async (ctx) => {
    const by = { createdBy: owner.id, updatedAt: 1 };
    const resourceId = await ctx.db.insert("resources", {
      ...{ kind: "video", name: title, topic: "Time clock", roles, people: [] },
      ...by,
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ kind: "video", title, resourceId, active: true },
      ...by,
    });
    const currentVersion = await ctx.db.insert("onboardingVersions", {
      ...{ taskId, number: 1, title, bucket: "resources", resourceId },
      ...{ file: { key: title }, createdBy: owner.id, createdAt: 1 },
    });
    await ctx.db.patch(taskId, { currentVersion });
    if (ready) {
      await ctx.db.insert("onboardingFiles", {
        ...{ key: title, state: "ready", etag: "e", size: 9, readAt: 1 },
        lengthMs: 61_000,
      });
    }
    return { taskId, resourceId };
  });
const withdraw = (title: string) =>
  t.run((ctx) =>
    ctx.db.insert("signWithdrawals", { sha256: fingerprint(title), at: 1 }),
  );
const override = (
  { id: userId }: Signed,
  permission: Doc<"permissionOverrides">["permission"],
  effect: "grant" | "deny",
) =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      ...{ userId, permission, effect, reason: "Example" },
      ...{ grantedBy: owner.id, createdAt: 1 },
    }),
  );

const choices = ({ token } = hr) =>
  t.query(api.onboardingChoices.choices, { token });
/** By title, without what the test isn't about. */
const shown = ({ tasks }: Choices) =>
  tasks.map(({ title, reason, notFor }) => ({ title, reason, notFor }));
const NO_ACCESS = { data: "You do not have access to that." };

describe("people", () => {
  test("for HR: who ranks below them and they themselves, by name, with nothing open", async () => {
    const zoe = await account("Zoe", { workType: "contractor" });
    const ann = await account("Ann", { role: "manager" });
    const invited = await account("Ivy", {
      ...{ status: "invited", workType: undefined },
    });
    const noRole = await account("Lee", { role: undefined });
    await account("Off", { status: "deactivated" });
    await account("Harper", { role: "hr" });
    const nameless = await account("x", { name: undefined });
    const row = (userId: UserId, name: string) => ({ userId, name });
    expect((await choices()).people).toEqual([
      { ...row(ann, "Ann"), role: "manager", workType: "employee" },
      { ...row(hr.id, "hr"), role: "hr", workType: null },
      { ...row(invited, "Ivy"), role: "employee", workType: null },
      { ...row(noRole, "Lee"), role: null, workType: "employee" },
      {
        ...row(nameless, "Unnamed employee"),
        ...{ role: "employee", workType: "employee" },
      },
      { ...row(zoe, "Zoe"), role: "employee", workType: "contractor" },
    ]);
  });

  test("the email address only of people who look the same", async () => {
    const pat = { name: "Pat" };
    await account("pat.one", pat);
    await account("pat.two", pat);
    await account("pat.manager", { ...pat, role: "manager" });
    await account("pat.contractor", { ...pat, workType: "contractor" });
    await account("pat.unsaid", { ...pat, workType: undefined });
    // Not in the list, so they make nobody look the same.
    await account("pat.off", {
      ...pat,
      role: "manager",
      status: "deactivated",
    });
    await account("Lee");
    await account("lee.hr", { name: "Lee", role: "hr" });
    const emails = ({ people }: Choices) =>
      people.flatMap(({ email }) => email ?? []).sort();
    const both = ["pat.one@example.com", "pat.two@example.com"];
    expect(emails(await choices())).toEqual(both);

    // Who can't see accounts in People doesn't get them here.
    await override(hr, "users.read", "deny");
    const { people } = await choices();
    expect(people.filter(({ name }) => name === "Pat")).toHaveLength(5);
    expect(JSON.stringify(people)).not.toContain("@");
    expect(emails(await choices(owner))).toEqual(both);
  });

  test("for an owner: HR too, and no other owner or developer", async () => {
    await account("Olga", { role: "owner" });
    await account("Dev", { role: "developer" });
    const pat = await account("Pat");
    const { people } = await choices(owner);
    expect(people.map(({ userId }) => userId)).toEqual([hr.id, owner.id, pat]);
  });

  test("a manager is refused, and so is HR without the right", async () => {
    await expect(choices(await person(t, "manager"))).rejects.toMatchObject(
      NO_ACCESS,
    );
    await override(hr, "onboarding.manage", "deny");
    await expect(choices()).rejects.toMatchObject(NO_ACCESS);
  });

  test("it says how much one call takes", async () => {
    expect(await choices()).toMatchObject({ maxPeople: 25, maxPairs: 100 });
  });
});

describe("tasks", () => {
  test("by title, and none that is retired, deleted in Resources, outside it or to sign", async () => {
    fake.videos = true;
    await account("Pat", { workType: "contractor" });
    const tools = await newPage("Tools", "contractor");
    const { taskId: clip } = await newVideo("Clip");
    await newPage("Agreement", "contractor", "sign");
    await change(await newPage("Old page"), { active: false });
    const deleted = await newVideo("Deleted");
    await t.run((ctx) => ctx.db.delete(deleted.resourceId));
    const outside = await newVideo("Outside");
    await change(outside.taskId, { resourceId: undefined });
    vi.stubEnv("ADMIN_OWNER_ID", owner.id);
    for (const who of [hr, owner]) {
      const { tasks } = await choices(who);
      expect(tasks).toMatchObject([
        { taskId: clip, title: "Clip", kind: "video", audience: null },
        {
          ...{ taskId: tools, title: "Tools" },
          ...{ kind: "acknowledge", audience: "contractor" },
        },
      ]);
    }
  });

  test("the reasons that hold for everybody", async () => {
    await account("Pat");
    await newPage("Rules");
    await newPage("Gone");
    await withdraw("Gone");
    await newW9();
    await newVideo("Clip", { ready: false });
    const reasons = async () =>
      Object.fromEntries(
        (await choices()).tasks.map(({ title, reason }) => [title, reason]),
      );
    const before = { Rules: null, Gone: "withdrawn" };
    expect(await reasons()).toEqual({
      ...{ ...before, "W-9": "w9Off", Clip: "videosOff" },
    });
    await turnW9On();
    fake.videos = true;
    expect(await reasons()).toEqual({
      ...{ ...before, "W-9": null, Clip: "notReady" },
    });
  });

  test("whose work type a document doesn't fit", async () => {
    const payroll = await account("Ann");
    const contractor = await account("Ben", { workType: "contractor" });
    // Without a work type somebody counts as a contractor, an owner as neither.
    const unset = await account("Cleo", { workType: undefined });
    await newPage("All");
    await newPage("Contractors", "contractor");
    await newPage("Payroll", "employee");
    await change(await newPage("Unmarked"), { audience: undefined });
    const everybody = [payroll, contractor, unset, hr.id, owner.id];
    expect(shown(await choices(owner))).toEqual([
      { title: "All", reason: null, notFor: [] },
      { title: "Contractors", reason: null, notFor: [payroll, owner.id] },
      {
        ...{ title: "Payroll", reason: null },
        notFor: [contractor, unset, hr.id, owner.id],
      },
      { title: "Unmarked", reason: null, notFor: everybody },
    ]);
  });

  test("a video isn't for the caller, and not listed for who can't see or give it", async () => {
    fake.videos = true;
    await account("Pat");
    await newVideo("Hidden");
    await newVideo("Shared", { roles: ["hr"] });
    const both = ["Hidden", "Shared"].map((title) => ({
      ...{ title, reason: null, notFor: [hr.id] },
    }));
    expect(shown(await choices())).toEqual(both);
    await override(hr, "resources.manage", "deny");
    // HR still sees the shared one in Resources, but can give it to nobody.
    expect(shown(await choices())).toEqual([]);
    await override(owner, "resources.manage", "deny");
    await newVideo("For owners", { roles: ["owner"] });
    expect(shown(await choices(owner))).toEqual([
      { title: "For owners", reason: null, notFor: [owner.id] },
    ]);
  });
});

test.each(["hr", "owner"] as const)(
  "giveToPeople takes everything listed as givable from %s, and nothing else",
  async (role) => {
    const caller = role === "hr" ? hr : owner;
    fake.videos = true;
    await turnW9On();
    await account("Ann");
    await account("Ben", { role: "manager", workType: "contractor" });
    await account("Cleo", { workType: undefined });
    await newPage("All");
    await newPage("Contractors", "contractor");
    await newPage("Payroll", "employee");
    await newPage("Gone");
    await withdraw("Gone");
    await newW9();
    await newVideo("Clip");
    await newVideo("Waiting", { ready: false });

    const { people, tasks } = await choices(caller);
    const outcomes: [string, boolean, boolean][] = [];
    for (const { userId, name } of people) {
      for (const { taskId, title, reason, notFor } of tasks) {
        const given = await t
          .mutation(api.onboardingGroups.giveToPeople, {
            ...{ token: caller.token, userIds: [userId], taskIds: [taskId] },
          })
          .then(
            (answer) => answer.people.length === 1,
            () => false,
          );
        const offered = reason === null && !notFor.includes(userId);
        outcomes.push([`${title} for ${name}`, offered, given]);
      }
    }
    expect(outcomes.length).toBe(people.length * 7);
    expect(outcomes.filter(([, offered, given]) => offered !== given)).toEqual(
      [],
    );
  },
);
