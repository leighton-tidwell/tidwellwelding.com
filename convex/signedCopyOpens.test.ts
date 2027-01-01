import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { sha256Hex } from "./auth";
import { PERMISSIONS, type Permission } from "./lib/permissions";
import { requireSignedCopy } from "./lib/signing";
import { LATE_AFTER, MAX_TRIES } from "./signedCopies";
import * as made from "./signedCopyOpens";
import { person, setup } from "./testing.setup";

/** What the tests change in the mocks below. */
const fake = vi.hoisted(() => ({ locked: false, noAuditLine: false }));
vi.mock("./lib/access", async (original) => {
  const real = await original<typeof import("./lib/access")>();
  const requireSession: typeof real.requireSession = async (...args) => {
    if (fake.locked) throw new Error("Locked.");
    return await real.requireSession(...args);
  };
  // The real one calls the real requireSession.
  const requireAccess: typeof real.requireAccess = async (...args) => {
    if (fake.locked) throw new Error("Locked.");
    return await real.requireAccess(...args);
  };
  return { ...real, requireSession, requireAccess };
});
vi.mock("./lib/audit", async (original) => {
  const real = await original<typeof import("./lib/audit")>();
  const writeAudit: typeof real.writeAudit = async (...args) => {
    if (fake.noAuditLine) throw new Error("No row in auditLog");
    return await real.writeAudit(...args);
  };
  return { ...real, writeAudit };
});

const { copyName, copyOpenings, LIST_ROWS } = made;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// 23:30 on March 14 in Granbury, already March 15 in UTC.
const SIGNED = Date.UTC(2027, 2, 15, 4, 30);
const START = SIGNED + 5 * MINUTE;
const TEXT = "A made-up signed copy. é";
const NO_COPY = "There is no signed copy for you to open.";
const WRONG =
  "The signed copy's file is missing or has changed. Tell the office.";
const TOO_MANY =
  "You have opened signed copies too many times. Try again in 15 minutes.";
const TOO_MANY_TODAY =
  "You have opened signed copies too many times. Try again later.";
const OPENED = "onboarding.signedCopyOpened";
const OWN_OPENED = "onboarding.ownSignedCopyOpened";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  // The limiter's first window starts at a random moment in the last 15
  // minutes. This makes it start now, so that it can't end during a test.
  vi.spyOn(Math, "random").mockReturnValue(0);
  Object.assign(fake, { locked: false, noAuditLine: false });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type Kind = Doc<"onboardingAssignments">["kind"];

/** One more session for the employee. */
async function signIn({ t }: { t: ReturnType<typeof setup> }) {
  const again = await t.mutation(api.auth.login, {
    email: "employee@example.com",
    password: "a-long-enough-password",
  });
  if (!again.ok || !again.token) throw new Error("not signed in");
  return again.token;
}

/** Does something after the next file is read, before the answer. */
function whileReading(change: () => Promise<unknown>) {
  const read = Blob.prototype.arrayBuffer;
  return vi
    .spyOn(Blob.prototype, "arrayBuffer")
    .mockImplementationOnce(async function (this: Blob) {
      await change();
      return await read.call(this);
    });
}

/** An employee who signed a made-up document. There is no row for a
 * switch. */
async function start({ copy = true, kind = "sign" as Kind } = {}) {
  const t = setup();
  const { id: userId, token } = await person(t, "employee");
  const store = (text: string) =>
    t.run((ctx) => ctx.storage.store(new Blob([text])));
  const bytes = await new Blob([TEXT]).arrayBuffer();
  const sha256 = await sha256Hex(bytes);
  const rows = await t.run(async (ctx) => {
    const [session] = await ctx.db.query("adminSessions").collect();
    if (!session) throw new Error("not signed in");
    const by = { createdBy: userId, title: "Example paper" };
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ ...by, kind: "sign", audience: "both", active: true },
      updatedAt: SIGNED,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...{ ...by, taskId, number: 1, bucket: "signing", createdAt: SIGNED },
      file: { key: "original", sha256: "0".repeat(64), bytes: 1 },
    });
    return { taskId, versionId, sessionId: session._id };
  });
  /** One more signature by somebody, with its job. */
  const sign = (by = userId, signedAt = SIGNED) =>
    t.run(async (ctx) => {
      const { taskId, versionId, sessionId } = rows;
      const assignmentId = await ctx.db.insert("onboardingAssignments", {
        ...{ userId: by, taskId, versionId, kind, order: 0 },
        ...{ assignedBy: by, assignedAt: signedAt, state: "done" },
      });
      const recordId = await ctx.db.insert("signRecords", {
        ...{ userId: by, assignmentId, versionId, sessionId, signedAt },
        ...{ schemaVersion: 1, accountEmail: "made-up@example.com" },
        ...{ typedName: "Wanda Typed", sha256: "0".repeat(64) },
        ...{ act: "received", statement: "I received the example." },
        ...{ consentVersion: "v1", consentWording: "TEST consent" },
        ...{ releasedAt: signedAt, passwordCheckedAt: signedAt },
        ...{ sessionStartedAt: signedAt, passwordSetAt: signedAt },
        ...{ passwordSetFrom: null, linkSent: null, nameChanged: false },
        ...{ earlierPasswordOnRecord: false, nameDiffers: false },
      });
      const jobId = await ctx.db.insert("signCopyJobs", {
        ...{ recordId, queuedAt: signedAt, tries: 1 },
      });
      return { assignmentId, recordId, jobId };
    });
  /** The finished file, and its row. */
  const finish = async ({
    recordId,
    jobId,
  }: Awaited<ReturnType<typeof sign>>) => {
    const storageId = await store(TEXT);
    return await t.run(async (ctx) => {
      await ctx.db.patch(jobId, { doneAt: Date.now() });
      return await ctx.db.insert("signFiles", {
        ...{ recordId, storageId, sha256, bytes: bytes.byteLength },
        madeAt: Date.now(),
      });
    });
  };
  const signed = await sign();
  const fileRow = copy ? await finish(signed) : null;
  const storageId = async () => {
    const row = await t.run(async (ctx) =>
      fileRow ? await ctx.db.get(fileRow) : null,
    );
    if (!row) throw new Error("no file");
    return row.storageId;
  };
  return {
    ...{ t, userId, token, bytes, sha256, store, sign, finish, storageId },
    ...{ ...rows, ...signed },
    setUser: (id: Id<"adminUsers">, fields: Partial<Doc<"adminUsers">>) =>
      t.run((ctx) => ctx.db.patch(id, fields)),
    setPermission: (
      userId: Id<"adminUsers">,
      permission: Permission,
      effect: "grant" | "deny",
      expiresAt?: number,
    ) =>
      t.run((ctx) =>
        ctx.db.insert("permissionOverrides", {
          ...{ userId, permission, effect, reason: "Made up", expiresAt },
          ...{ grantedBy: userId, createdAt: START },
        }),
      ),
    pointTo: async (id: Id<"_storage">) => {
      if (!fileRow) throw new Error("no file");
      await t.run((ctx) => ctx.db.patch(fileRow, { storageId: id }));
    },
    open: (as = token, assignmentId = signed.assignmentId) =>
      t.action(api.papers.openSigned, { token: as, assignmentId }),
    lines: () =>
      t.run(async (ctx) => {
        const lines = await ctx.db.query("auditLog").collect();
        return lines.filter(({ action }) => /copyOpened/i.test(action));
      }),
    job: () => t.run((ctx) => ctx.db.get(signed.jobId)),
  };
}

describe("openSigned", () => {
  test("gives the signer the whole file while they are locked and W-9s are off, and says who opened it", async () => {
    const s = await start();
    const off = { w9On: false, updatedBy: s.userId, updatedAt: START };
    await s.t.run((ctx) => ctx.db.insert("signSettings", off));
    fake.locked = true;
    const answer = await s.open();
    const fileName = "Example-paper-signed-2027-03-14.pdf";
    expect(answer).toEqual({ state: "ready", fileName, file: s.bytes });
    const lines = await s.lines();
    expect(lines).toHaveLength(1);
    const { _id, _creationTime, ...line } = lines[0] ?? {};
    // Nothing else: no title, no file name and no file's ID.
    expect(line).toEqual({
      ...{ actorId: s.userId, targetId: s.userId, action: OWN_OPENED },
      after: { recordId: s.recordId, sha256: s.sha256 },
      at: expect.any(Number),
    });
  });

  test.each(["hr", "owner", "developer"] as const)(
    "gives %s anybody's, whatever the signer's role, with one line each, but not while they are locked",
    async (role) => {
      // Nothing here may depend on this one account.
      expect(process.env.ADMIN_OWNER_ID).toBeUndefined();
      const s = await start();
      const opener = await person(s.t, role);
      await s.setUser(s.userId, { role: "developer" });
      const answer = await s.open(opener.token);
      expect(answer).toMatchObject({ state: "ready", file: s.bytes });
      expect(await s.lines()).toMatchObject([
        { actorId: opener.id, targetId: s.userId, action: OPENED },
      ]);
      vi.stubEnv("ADMIN_OWNER_ID", "made-up");
      expect(await s.open(opener.token)).toEqual(answer);
      fake.locked = true;
      await expect(s.open(opener.token)).rejects.toThrow("Locked.");
      expect(await s.lines()).toHaveLength(2);
    },
  );

  test.each(["employee", "manager"] as const)(
    "gives a person who is %s anybody's once they got the permission",
    async (role) => {
      const s = await start();
      const other = await person(s.t, "hr");
      await s.setUser(other.id, { role });
      const refused = () =>
        expect(s.open(other.token)).rejects.toMatchObject({ data: NO_COPY });
      await refused();
      const ends = START + HOUR;
      await s.setPermission(other.id, "signedpapers.read", "grant", ends);
      expect(await s.open(other.token)).toMatchObject({ state: "ready" });
      // Only the copies: not the list, and nothing else of onboarding.
      const { token } = other;
      for (const ask of [
        () => s.t.query(api.signedCopyOpens.list, { token }),
        () => s.t.query(api.onboarding.tasks, { token }),
        () =>
          s.t.mutation(api.onboarding.retireTask, { token, taskId: s.taskId }),
      ]) {
        await expect(ask()).rejects.toMatchObject({
          data: "You do not have access to that.",
        });
      }
      vi.setSystemTime(ends);
      await refused();
      expect(await s.lines()).toHaveLength(1);
    },
  );

  test("still gives the signer their own when the permission is denied", async () => {
    const s = await start();
    await s.setUser(s.userId, { role: "hr" });
    await s.setPermission(s.userId, "signedpapers.read", "deny");
    expect(await s.open()).toMatchObject({ state: "ready" });
  });

  test("never gives the copy of another kind of task, not even their own", async () => {
    const s = await start({ kind: "taxform" });
    const owner = await person(s.t, "owner");
    for (const token of [s.token, owner.token]) {
      await expect(s.open(token)).rejects.toMatchObject({ data: NO_COPY });
    }
  });

  test("works after the document was archived, for the office also once the signer's account is off", async () => {
    const s = await start();
    const hr = await person(s.t, "hr");
    await s.t.run((ctx) => ctx.db.patch(s.taskId, { active: false }));
    expect(await s.open()).toMatchObject({ state: "ready" });
    await s.setUser(s.userId, { status: "deactivated" });
    expect(await s.open(hr.token)).toMatchObject({ state: "ready" });
  });

  test("somebody locked with the permission opens their own and nobody else's", async () => {
    const s = await start();
    const hr = await person(s.t, "hr");
    const own = await s.sign(hr.id);
    await s.finish(own);
    fake.locked = true;
    const answer = await s.open(hr.token, own.assignmentId);
    expect(answer).toMatchObject({ state: "ready" });
    await expect(s.open(hr.token)).rejects.toThrow("Locked.");
    expect(await s.lines()).toMatchObject([
      { actorId: hr.id, targetId: hr.id, action: OWN_OPENED },
    ]);
  });

  test("the permission opens no document that isn't signed, and no messages", async () => {
    const s = await start();
    const { id, token } = await person(s.t, "manager");
    await s.setPermission(id, "signedpapers.read", "grant");
    const { assignmentId } = s;
    const read = vi.spyOn(Blob.prototype, "arrayBuffer");
    // Still to be signed, so only whose it is stands in the way.
    await s.t.run((ctx) => ctx.db.patch(assignmentId, { state: "open" }));
    await expect(
      s.t.action(api.papers.open, { token, assignmentId }),
    ).rejects.toMatchObject({ data: "That task is not open for you." });
    expect(read).not.toHaveBeenCalled();
    await expect(
      s.t.query(api.onboardingMessages.list, { token }),
    ).rejects.toMatchObject({ data: "You do not have access to that." });
  });

  test("HR can't undo an owner's denial, or give the permission once it is denied to them", async () => {
    const s = await start();
    const [hr, owner] = [await person(s.t, "hr"), await person(s.t, "owner")];
    const set = (
      token: string,
      userId: Id<"adminUsers">,
      effect: "grant" | "deny",
    ) =>
      s.t.mutation(api.people.setOverride, {
        ...{ token, userId, effect, permission: "signedpapers.read" },
        reason: "Made up",
      });
    const overrides = () =>
      s.t.run((ctx) => ctx.db.query("permissionOverrides").collect());
    await set(owner.token, s.userId, "deny");
    const [denial] = await overrides();
    if (!denial) throw new Error("no denial");
    const theirs = {
      data: "Someone above you set that override, so only they can change it.",
    };
    await expect(set(hr.token, s.userId, "grant")).rejects.toMatchObject(
      theirs,
    );
    await expect(
      s.t.mutation(api.people.removeOverride, {
        ...{ token: hr.token, overrideId: denial._id },
      }),
    ).rejects.toMatchObject(theirs);
    expect(await overrides()).toEqual([denial]);

    const { id: other } = await person(s.t, "manager");
    await set(owner.token, hr.id, "deny");
    await expect(set(hr.token, other, "grant")).rejects.toMatchObject({
      data: expect.stringContaining("Open everyone's signed documents"),
    });
    expect(await overrides()).toHaveLength(2);
  });

  test("HR opens an owner's with one line, and it isn't an opening of the unsigned document", async () => {
    const s = await start();
    const hr = await person(s.t, "hr");
    const owner = await person(s.t, "owner");
    const theirs = await s.sign(owner.id);
    await s.finish(theirs);
    const answer = await s.open(hr.token, theirs.assignmentId);
    expect(answer).toMatchObject({ state: "ready" });
    expect(await s.lines()).toMatchObject([
      { actorId: hr.id, targetId: owner.id, action: OPENED },
    ]);
    const opens = await s.t.run((ctx) => ctx.db.query("signOpens").collect());
    expect(opens).toEqual([]);
  });

  test("no answer or error has an ID of the file or the record, or a link", async () => {
    const s = await start();
    const { token } = await person(s.t, "owner");
    const making = await s.sign();
    const [right, short] = [await s.storageId(), await s.store("Short")];
    const said: string[] = [];
    const ask = async (what: Promise<unknown>) => {
      try {
        said.push(JSON.stringify(await what));
      } catch (error) {
        said.push(`${error} ${JSON.stringify(error)}`);
      }
    };
    await ask(s.open(token));
    await ask(s.open(token, making.assignmentId));
    await ask(s.open(token, s.recordId as string as Id<never>));
    await s.pointTo(short);
    await ask(s.open(token));
    await ask(s.t.query(api.signedCopyOpens.list, { token }));
    await ask(s.t.query(internal.signedCopyOpens.openings, {}));
    for (let i = 0; i < 30; i++) await ask(s.open(token, making.assignmentId));
    const all = said.join("\n");
    // Each kind of answer is really there.
    for (const part of [
      ...['"ready"', '"making"', NO_COPY, WRONG, TOO_MANY],
      ...['"wrong file"', '"whose"'],
    ]) {
      expect(all).toContain(part);
    }
    for (const id of [right, short, s.recordId, making.recordId]) {
      expect(all).not.toContain(id);
    }
    expect(all).not.toMatch(/https?:/);
  });

  test.each(["hr", "owner", "developer", "manager", "employee"] as const)(
    "%s without the permission gets the same answer for a copy, none and a wrong ID, also with every other one",
    async (role) => {
      const s = await start();
      // Everybody in one role has the same made-up email.
      const other = await person(s.t, "manager");
      await s.setUser(other.id, { role });
      for (const permission of PERMISSIONS) {
        const effect = permission === "signedpapers.read" ? "deny" : "grant";
        await s.setPermission(other.id, permission, effect);
      }
      const unsigned = await s.t.run(async (ctx) => {
        const task = await ctx.db.get(s.assignmentId);
        if (!task) throw new Error("no task");
        const { _id, _creationTime, ...fields } = task;
        return await ctx.db.insert("onboardingAssignments", fields);
      });
      const gone = await s.sign();
      await s.t.run((ctx) => ctx.db.delete(gone.assignmentId));
      const { assignmentId } = gone;
      const wrong = [s.recordId, "", "made-up"] as string[] as Id<never>[];
      for (const id of [s.assignmentId, unsigned, assignmentId, ...wrong]) {
        await expect(s.open(other.token, id)).rejects.toMatchObject({
          data: NO_COPY,
        });
      }
      expect(await s.lines()).toEqual([]);
    },
  );

  test("an owner and the signer get that answer too when nothing was signed", async () => {
    const s = await start();
    const owner = await person(s.t, "owner");
    await s.t.run((ctx) => ctx.db.delete(s.recordId));
    for (const token of [s.token, owner.token]) {
      await expect(s.open(token)).rejects.toMatchObject({ data: NO_COPY });
    }
  });

  test("an ID that is too long gets that answer too, and isn't looked up", async () => {
    const s = await start();
    const owner = await person(s.t, "owner");
    await s.t.run(async (ctx) => {
      const looked: string[] = [];
      const normalizeId: typeof ctx.db.normalizeId = (table, id) => {
        looked.push(id);
        return ctx.db.normalizeId(table, id);
      };
      const db = { ...ctx.db, normalizeId };
      for (const length of [64, 65, 1000]) {
        const asked = "x".repeat(length);
        await expect(
          requireSignedCopy({ db }, owner.token, asked),
        ).rejects.toMatchObject({ data: NO_COPY });
      }
      expect(looked).toEqual(["x".repeat(64)]);
    });
  });

  test("gives a deactivated person nothing, signer or owner", async () => {
    const s = await start();
    const owner = await person(s.t, "owner");
    for (const { id, token } of [{ id: s.userId, token: s.token }, owner]) {
      await s.setUser(id, { status: "deactivated" });
      await expect(s.open(token)).rejects.toMatchObject({
        data: "Not signed in.",
      });
    }
    expect(await s.lines()).toEqual([]);
  });

  test("says when the copy isn't there yet, with no line", async () => {
    const s = await start({ copy: false });
    expect(await s.open()).toEqual({ state: "making" });
    expect(await s.lines()).toEqual([]);
  });

  type Start = Awaited<ReturnType<typeof start>>;
  test.each<[string, string, (s: Start, id: Id<"adminUsers">) => unknown]>([
    [
      "loses the permission",
      NO_COPY,
      (s, id) => s.setPermission(id, "signedpapers.read", "deny"),
    ],
    [
      "is deactivated",
      "Not signed in.",
      (s, id) => s.setUser(id, { status: "deactivated" }),
    ],
    [
      "is locked",
      "Locked.",
      () => {
        fake.locked = true;
      },
    ],
  ])(
    "gives nothing to somebody who %s while the file is read",
    async (_, refusal, change) => {
      const s = await start();
      const hr = await person(s.t, "hr");
      const during = whileReading(async () => change(s, hr.id));
      await expect(s.open(hr.token)).rejects.toThrow(refusal);
      expect(during).toHaveBeenCalledOnce();
      expect(await s.lines()).toEqual([]);
    },
  );

  test("gives no file when the line can't be written", async () => {
    const s = await start();
    const hr = await person(s.t, "hr");
    fake.noAuditLine = true;
    for (const token of [s.token, hr.token]) {
      await expect(s.open(token)).rejects.toThrow("No row in auditLog");
    }
  });

  test("30 in 15 minutes for each person in all sessions, one still being made counts, a refusal doesn't", async () => {
    const s = await start();
    const again = await signIn(s);
    const owner = await person(s.t, "owner");
    const making = await s.sign();
    const theirs = await s.sign(owner.id);
    await expect(s.open(s.token, theirs.assignmentId)).rejects.toMatchObject({
      data: NO_COPY,
    });
    for (let i = 0; i < 15; i++) {
      await s.open();
      await s.open(again, making.assignmentId);
    }
    for (const token of [s.token, again]) {
      for (const id of [s.assignmentId, making.assignmentId]) {
        await expect(s.open(token, id)).rejects.toMatchObject({
          data: TOO_MANY,
        });
      }
    }
    expect(await s.lines()).toHaveLength(15);
    await s.open(owner.token);
    // A second over, because the test backend's clock runs a little ahead.
    vi.setSystemTime(START + 15 * MINUTE + 1000);
    await s.open();
  });

  test("100 in 24 hours for each person in all sessions, and only what opened counts", async () => {
    const s = await start();
    const again = await signIn(s);
    const owner = await person(s.t, "owner");
    const windowAt = (i: number) => START + i * (15 * MINUTE + 1000);
    for (let i = 0; i < 100; i++) {
      vi.setSystemTime(windowAt(Math.floor(i / 30)));
      await s.open(i % 2 ? again : s.token);
      // Refused by the shorter limit: not one of the 100.
      if (i % 30 === 29) {
        await expect(s.open()).rejects.toMatchObject({ data: TOO_MANY });
      }
    }
    vi.setSystemTime(windowAt(4));
    for (const token of [s.token, again]) {
      await expect(s.open(token)).rejects.toMatchObject({
        data: TOO_MANY_TODAY,
      });
    }
    await s.open(owner.token);
    vi.setSystemTime(START + 24 * HOUR + 1000);
    await s.open(await signIn(s));
  });
});

describe("a file that is gone or another one", () => {
  type Start = Awaited<ReturnType<typeof start>>;
  test.each<[string, (s: Start) => Promise<unknown>]>([
    [
      "gone",
      async (s) => {
        const id = await s.storageId();
        await s.t.run((ctx) => ctx.storage.delete(id));
      },
    ],
    ["another size", async (s) => s.pointTo(await s.store("Short"))],
    [
      "the same size, other bytes",
      async (s) => s.pointTo(await s.store(TEXT.replace("A", "B"))),
    ],
    [
      "right on record, but read as other bytes",
      async () => {
        const other = await new Blob([TEXT.replace("A", "B")]).arrayBuffer();
        vi.spyOn(Blob.prototype, "arrayBuffer").mockResolvedValueOnce(other);
      },
    ],
  ])("%s: no file, no line, and the list has it", async (_, change) => {
    const s = await start();
    const owner = await person(s.t, "owner");
    const list = () =>
      s.t.query(api.signedCopyOpens.list, { token: owner.token });
    expect(await list()).toEqual({ rows: [], more: false });
    await change(s);
    await expect(s.open()).rejects.toMatchObject({ data: WRONG });
    expect(await s.lines()).toEqual([]);
    expect(await list()).toEqual({
      rows: [
        {
          ...{ person: "employee", paper: "Example paper" },
          ...{ signedAt: SIGNED, tries: 1, problem: "wrong file" },
        },
      ],
      more: false,
    });
  });

  test("one of another size isn't even read", async () => {
    const s = await start();
    await s.pointTo(await s.store("Short"));
    const read = vi.spyOn(Blob.prototype, "arrayBuffer");
    await expect(s.open()).rejects.toMatchObject({ data: WRONG });
    expect(read).not.toHaveBeenCalled();
  });

  test("the list keeps since when, and drops it once the right file is there", async () => {
    const s = await start();
    const right = await s.storageId();
    await s.pointTo(await s.store("Short"));
    await expect(s.open()).rejects.toMatchObject({ data: WRONG });
    const since = (await s.job())?.wrongFileAt;
    expect(since).toBeGreaterThanOrEqual(START);
    vi.setSystemTime(START + 2 * MINUTE);
    await expect(s.open()).rejects.toMatchObject({ data: WRONG });
    expect((await s.job())?.wrongFileAt).toBe(since);
    await s.pointTo(right);
    await s.open();
    expect(await s.job()).not.toHaveProperty("wrongFileAt");
  });
});

describe("the list of copies that need a look", () => {
  test("is for whoever has the permission and isn't locked", async () => {
    const s = await start();
    const ask = (token: string) =>
      s.t.query(api.signedCopyOpens.list, { token });
    const no = { data: "You do not have access to that." };
    const [hr, owner, developer, manager] = await Promise.all(
      (["hr", "owner", "developer", "manager"] as const).map((role) =>
        person(s.t, role),
      ),
    );
    for (const { token } of [hr!, owner!, developer!]) {
      expect(await ask(token)).toEqual({ rows: [], more: false });
    }
    for (const token of [manager!.token, s.token]) {
      await expect(ask(token)).rejects.toMatchObject(no);
    }
    await s.setPermission(owner!.id, "onboarding.manage", "deny");
    await expect(ask(owner!.token)).rejects.toMatchObject(no);
    await s.setPermission(s.userId, "onboarding.manage", "grant");
    expect(await ask(s.token)).toEqual({ rows: [], more: false });
    fake.locked = true;
    await expect(ask(hr!.token)).rejects.toThrow("Locked.");
  });

  test("has only tasks to sign", async () => {
    const s = await start({ copy: false, kind: "taxform" });
    const { token } = await person(s.t, "owner");
    vi.setSystemTime(SIGNED + LATE_AFTER);
    expect(await s.t.query(api.signedCopyOpens.list, { token })).toEqual({
      ...{ rows: [], more: false },
    });
  });

  test("has a copy that isn't there an hour after signing, not a millisecond before", async () => {
    const s = await start({ copy: false });
    const { token } = await person(s.t, "owner");
    vi.setSystemTime(SIGNED + LATE_AFTER - 1);
    expect(await s.t.query(api.signedCopyOpens.list, { token })).toEqual({
      ...{ rows: [], more: false },
    });
    vi.setSystemTime(SIGNED + LATE_AFTER);
    const { rows } = await s.t.query(api.signedCopyOpens.list, { token });
    expect(rows).toEqual([
      {
        ...{ person: "employee", paper: "Example paper" },
        ...{ signedAt: SIGNED, tries: 1, problem: "late" },
        job: { id: s.jobId, stopped: false, canStart: false },
      },
    ]);
  });

  test("says which late ones have stopped, and gives a wrong file no job to start", async () => {
    const s = await start();
    const { token } = await person(s.t, "owner");
    await s.pointTo(await s.store("Short"));
    await expect(s.open()).rejects.toMatchObject({ data: WRONG });
    const { jobId } = await s.sign(s.userId, SIGNED + 1);
    const last = { tries: MAX_TRIES, problem: "not made" } as const;
    await s.t.run((ctx) => ctx.db.patch(jobId, last));
    vi.setSystemTime(SIGNED + 2 * LATE_AFTER);
    const { rows } = await s.t.query(api.signedCopyOpens.list, { token });
    expect(rows.map(({ problem, job }) => [problem, job])).toEqual([
      ["wrong file", undefined],
      ["late", { id: jobId, stopped: true, canStart: true }],
    ]);
  });

  test("has at most 100, wrong files first and then the longest late, and says when there are more", async () => {
    const s = await start();
    const { token } = await person(s.t, "owner");
    const list = () => s.t.query(api.signedCopyOpens.list, { token });
    await s.pointTo(await s.store("Short"));
    await expect(s.open()).rejects.toMatchObject({ data: WRONG });
    // Newest first, so that the order isn't the one they were added in.
    for (let i = LIST_ROWS - 1; i > 0; i--) await s.sign(s.userId, SIGNED + i);
    vi.setSystemTime(SIGNED + 2 * LATE_AFTER);
    const full = await list();
    expect(full.more).toBe(false);
    expect(full.rows.map(({ signedAt }) => signedAt - SIGNED)).toEqual(
      Array.from({ length: LIST_ROWS }, (_, i) => i),
    );
    expect(full.rows[0]?.problem).toBe("wrong file");
    await s.sign(s.userId, SIGNED + LIST_ROWS);
    expect(await list()).toEqual({ rows: full.rows, more: true });
  });
});

describe("starting a copy again", () => {
  const STOPPED = { tries: MAX_TRIES, problem: "not made" } as const;
  /** A stopped copy, and what an ask changed: the job, and who is in the log. */
  async function stop() {
    const s = await start({ copy: false });
    await s.t.run((ctx) => ctx.db.patch(s.jobId, STOPPED));
    const ask = (token: string, jobId = s.jobId) =>
      s.t.mutation(api.signedCopyOpens.startAgain, { token, jobId });
    const lines = () =>
      s.t.run(async (ctx) => {
        const lines = await ctx.db.query("auditLog").collect();
        return lines.filter(({ action }) => action.endsWith("StartedAgain"));
      });
    /** The copy stops again, as after three more tries that failed. */
    const stopAgain = () => s.t.run((ctx) => ctx.db.patch(s.jobId, STOPPED));
    /** What the list says about one copy. */
    const listed = async (token: string, jobId = s.jobId) => {
      const { rows } = await s.t.query(api.signedCopyOpens.list, { token });
      return rows.find(({ job }) => job?.id === jobId)?.job;
    };
    return { ...s, ask, asked: lines, stopAgain, listed };
  }
  beforeEach(() => {
    // The try it plans never runs here.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    vi.setSystemTime(START);
  });

  test("is for whoever has the permission and isn't locked", async () => {
    const s = await stop();
    const no = { data: "You do not have access to that." };
    const hr = await person(s.t, "hr");
    const manager = await person(s.t, "manager");
    for (const token of [manager.token, s.token]) {
      await expect(s.ask(token)).rejects.toMatchObject(no);
    }
    await s.setPermission(s.userId, "signedpapers.read", "grant");
    await expect(s.ask(s.token)).rejects.toMatchObject(no);
    fake.locked = true;
    await expect(s.ask(hr.token)).rejects.toThrow("Locked.");
    expect(await s.job()).toMatchObject(STOPPED);
    expect(await s.asked()).toEqual([]);
    fake.locked = false;
    expect(await s.ask(hr.token)).toEqual({ started: true });
    expect(await s.asked()).toHaveLength(1);
  });

  test("changes nothing for a copy that still has tries, one that is there and one whose file is wrong", async () => {
    const s = await stop();
    const { token } = await person(s.t, "hr");
    const there = await s.sign();
    await s.finish(there);
    const wrong = await s.sign();
    await s.finish(wrong);
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.jobId, { tries: MAX_TRIES - 1 });
      await ctx.db.patch(there.jobId, { tries: MAX_TRIES });
      await ctx.db.patch(wrong.jobId, { ...STOPPED, wrongFileAt: START });
    });
    const rows = () => s.t.run((ctx) => ctx.db.query("signCopyJobs").collect());
    const before = await rows();
    for (const jobId of [s.jobId, there.jobId, wrong.jobId]) {
      expect(await s.ask(token, jobId)).toEqual({ started: false });
    }
    expect(await rows()).toEqual(before);
    expect(await s.asked()).toEqual([]);
    // Nor did it count: the copy can be started as soon as it stops.
    await s.stopAgain();
    expect(await s.ask(token)).toEqual({ started: true });
  });

  test("works once in 24 hours for a copy, also for somebody else, and the list says so", async () => {
    // A window that starts at a random moment would end too early here.
    vi.mocked(Math.random).mockReturnValue(0.5);
    const s = await stop();
    const hr = await person(s.t, "hr");
    // On the list, which has only late ones.
    const first = SIGNED + LATE_AFTER;
    vi.setSystemTime(first);
    expect(await s.ask(hr.token)).toEqual({ started: true });
    await s.stopAgain();
    vi.setSystemTime(first + 24 * HOUR - MINUTE);
    const owner = await person(s.t, "owner");
    const no = { id: s.jobId, stopped: true, canStart: false };
    expect(await s.listed(owner.token)).toEqual(no);
    expect(await s.ask(owner.token)).toEqual({ started: false });
    expect(await s.job()).toMatchObject(STOPPED);
    expect(await s.asked()).toHaveLength(1);
    // The refused one didn't count, and the list counts for nothing either.
    vi.setSystemTime(first + 24 * HOUR);
    const yes = { ...no, canStart: true };
    expect(await s.listed(owner.token)).toEqual(yes);
    expect(await s.listed(owner.token)).toEqual(yes);
    expect(await s.ask(owner.token)).toEqual({ started: true });
    expect(await s.asked()).toHaveLength(2);
    // The next 24 hours count from this one.
    await s.stopAgain();
    vi.setSystemTime(first + 48 * HOUR - MINUTE);
    const developer = await person(s.t, "developer");
    expect(await s.listed(developer.token)).toEqual(no);
    expect(await s.ask(developer.token)).toEqual({ started: false });
  });

  test("of one copy doesn't stop another from being started", async () => {
    const s = await stop();
    const { token } = await person(s.t, "hr");
    const other = await s.sign();
    await s.t.run((ctx) => ctx.db.patch(other.jobId, STOPPED));
    vi.setSystemTime(SIGNED + LATE_AFTER);
    expect(await s.ask(token)).toEqual({ started: true });
    expect(await s.listed(token, other.jobId)).toMatchObject({
      canStart: true,
    });
    expect(await s.ask(token, other.jobId)).toEqual({ started: true });
  });

  test("isn't done when the line can't be written", async () => {
    const s = await stop();
    const { token } = await person(s.t, "hr");
    fake.noAuditLine = true;
    await expect(s.ask(token)).rejects.toThrow("No row in auditLog");
    expect(await s.job()).toMatchObject(STOPPED);
    // And it doesn't count.
    fake.noAuditLine = false;
    expect(await s.ask(token)).toEqual({ started: true });
  });
});

describe("the openings, run by hand", () => {
  const ask = ({ t }: { t: ReturnType<typeof setup> }) =>
    t.query(internal.signedCopyOpens.openings, {});

  test("has who opened whose copy of what and when, newest first, without the signers' own", async () => {
    const s = await start();
    expect(await ask(s)).toEqual({ rows: [], more: false });
    const hr = await person(s.t, "hr");
    const owner = await person(s.t, "owner");
    await s.open(hr.token);
    const theirs = await s.sign(owner.id);
    await s.finish(theirs);
    vi.setSystemTime(START + 5 * HOUR);
    await s.open(owner.token, theirs.assignmentId);
    await s.open(hr.token, theirs.assignmentId);
    await s.open();
    const before = await s.t.run((ctx) => ctx.db.query("auditLog").collect());
    const paper = "Example paper";
    expect(await ask(s)).toEqual({
      rows: [
        { by: "hr", whose: "owner", paper, at: "2027-03-15 04:35" },
        { by: "hr", whose: "employee", paper, at: "2027-03-14 23:35" },
      ],
      more: false,
    });
    expect(await s.t.run((ctx) => ctx.db.query("auditLog").collect())).toEqual(
      before,
    );
  });

  test("keeps the row of somebody without a name and of what is gone, and never says an email", async () => {
    const s = await start();
    const hr = await person(s.t, "hr");
    const gone = await person(s.t, "manager");
    await s.setPermission(gone.id, "signedpapers.read", "grant");
    await s.open(hr.token);
    await s.open(gone.token);
    await s.setUser(hr.id, { name: undefined });
    await s.t.run(async (ctx) => {
      await ctx.db.delete(gone.id);
      await ctx.db.delete(s.userId);
      await ctx.db.delete(s.versionId);
    });
    const { rows } = await ask(s);
    const row = { whose: "Unnamed person", paper: "Unknown document" };
    expect(rows).toEqual([
      { ...row, by: "Unnamed person", at: "2027-03-14 23:35" },
      { ...row, by: "Unnamed HR", at: "2027-03-14 23:35" },
    ]);
    await s.t.run((ctx) => ctx.db.delete(s.recordId));
    expect((await ask(s)).rows).toEqual(rows);
  });

  test("has at most 100 and says when there are more, and doesn't read what signers opened themselves", async () => {
    const s = await start();
    const { id: hr } = await person(s.t, "hr");
    const add = (at: number, actorId = hr, action = OPENED) =>
      s.t.run((ctx) =>
        ctx.db.insert("auditLog", {
          ...{ actorId, action, targetId: s.userId, at },
          after: { recordId: s.recordId, sha256: s.sha256 },
        }),
      );
    const reads = () =>
      s.t.run(async (ctx) => {
        await copyOpenings(ctx, LIST_ROWS);
        return (await ctx.meta.getTransactionMetrics()).documentsRead.used;
      });
    // Newest first, so that the order isn't the one they were added in.
    for (let i = LIST_ROWS; i > 0; i--) await add(START + i * MINUTE);
    const full = await ask(s);
    expect(full.more).toBe(false);
    expect(full.rows).toHaveLength(LIST_ROWS);
    expect(full.rows[0]?.at).toBe("2027-03-15 01:15");
    expect(full.rows.at(-1)?.at).toBe("2027-03-14 23:36");
    const before = await reads();
    for (let i = 0; i < 2 * LIST_ROWS; i++) {
      await add(START + 200 * MINUTE + i, s.userId, OWN_OPENED);
    }
    expect(await ask(s)).toEqual(full);
    expect(await reads()).toBe(before);
    await add(START);
    expect(await ask(s)).toEqual({ rows: full.rows, more: true });
    // One line more, however many there are.
    for (let i = 1; i < 5; i++) await add(START - i);
    expect(await reads()).toBe(before + 1);
  });
});

describe("the copies that the daily check found wrong", () => {
  test("are only for who may open everybody's signed copies and isn't locked", async () => {
    const s = await start();
    const ask = (token: string) =>
      s.t.query(api.signedCopyOpens.foundWrong, { token });
    const no = { data: "You do not have access to that." };
    const manager = await person(s.t, "manager");
    for (const token of [manager.token, s.token]) {
      await expect(ask(token)).rejects.toMatchObject(no);
    }
    await s.setPermission(s.userId, "onboarding.manage", "grant");
    await expect(ask(s.token)).rejects.toMatchObject(no);
    await s.setPermission(s.userId, "signedpapers.read", "grant");
    expect(await ask(s.token)).toBeNull();
    fake.locked = true;
    await expect(ask(s.token)).rejects.toThrow("Locked.");
  });

  test("come without a file's ID or its SHA-256", async () => {
    const s = await start();
    const { token } = await person(s.t, "hr");
    await s.t.run(async (ctx) => {
      const copy = await ctx.db.query("signFiles").first();
      if (!copy) throw new Error("no copy");
      const none = { checked: 1, missing: 0, changed: 0 };
      await ctx.db.insert("signedFileChecks", {
        ...{ startedAt: START, finishedAt: START, lateCopies: 0 },
        ...{
          documents: none,
          signatures: none,
          copies: { ...none, changed: 1 },
        },
        wrongCopies: [{ copyId: copy._id, state: "changed" }],
      });
    });
    const found = await s.t.query(api.signedCopyOpens.foundWrong, { token });
    expect(found?.rows).toHaveLength(1);
    const text = JSON.stringify(found);
    expect(text).not.toContain(await s.storageId());
    expect(text).not.toMatch(/[0-9a-f]{64}/);
  });
});

test("only the two lists of copies and starting one again are public", () => {
  const open = Object.entries(made).filter(
    ([, fn]) => "isPublic" in Object(fn),
  );
  expect(open.map(([name]) => name).toSorted()).toEqual([
    "foundWrong",
    "list",
    "startAgain",
  ]);
});

test.each([
  ["Example paper", "Example-paper"],
  ["Política de año: «Ñandú»", "Politica-de-ano-Nandu"],
  ['../..\\a"b\r\nc.pdf', "a-b-c-pdf"],
  ["書類", "document"],
  ["", "document"],
  ["a".repeat(300), "a".repeat(60)],
  [`${"a".repeat(59)} b`, "a".repeat(59)],
])("the file of %j has a safe name", (title, name) => {
  expect(copyName(title, SIGNED)).toBe(`${name}-signed-2027-03-14.pdf`);
});
