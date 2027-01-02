import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { MOST_AT_ONCE } from "./lib/fileAttempts";
import { mp4 } from "./lib/mp4.setup";
import type { Role } from "./lib/permissions";
import {
  answerWith,
  asked,
  give as fromBucket,
  NOW,
  owner,
  rowOf,
  setUpSite,
  soon,
  store,
  t,
} from "./lib/readFile.setup";
import { limitFileRead } from "./rateLimits";
import { person } from "./testing.setup";

/** Giving a video whose files the server hasn't read, with the real asking and
 * reading behind it. */

vi.mock(import("./rateLimits"), async (original) => {
  const real = await original();
  return { ...real, limitFileRead: vi.fn(real.limitFileRead) };
});

type Signed = Awaited<ReturnType<typeof person>>;

const MINUTE = 60_000;
const NEW = { email: "sam@example.com", name: "Sam Example" };

setUpSite();
let boss: Signed;
let worker: Signed;
beforeEach(async () => {
  vi.mocked(limitFileRead).mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  boss = await person(t, "developer");
  worker = await person(t, "employee");
});

/** A saved video that nobody asked to read. Its file isn't in the bucket. */
const newVideo = (name = "Clip") =>
  t.run(async (ctx) => {
    const base = { createdBy: owner, updatedAt: NOW };
    const resourceId = await ctx.db.insert("resources", {
      ...{ kind: "video", name, topic: "Other", roles: [], people: [] },
      ...{ file: name, ...base },
    });
    const taskId = await ctx.db.insert("onboardingTasks", {
      ...{ kind: "video", title: name, resourceId, active: true },
      ...base,
    });
    const versionId = await ctx.db.insert("onboardingVersions", {
      ...{ taskId, number: 1, title: name, bucket: "resources", resourceId },
      ...{ file: { key: name }, createdBy: owner, createdAt: NOW },
    });
    await ctx.db.patch(taskId, { currentVersion: versionId });
    return { resourceId, taskId, versionId };
  });
const change = (fields: Partial<Doc<"adminUsers">>) =>
  t.run((ctx) => ctx.db.patch(worker.id, fields));
const list = (role: Role, taskIds: Id<"onboardingTasks">[]) =>
  t.run((ctx) =>
    ctx.db.insert("onboardingDefaults", {
      ...{ role, workType: "contractor", taskIds, updatedAt: 0 },
    }),
  );
const jobs = (name: string) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => job.name === name,
    ),
  );
/** Lets all that is due now run to its end. */
async function settle() {
  for (let quiet = 0; quiet < 5; ) {
    await new Promise<void>((resolve) => soon(resolve, 5));
    const due = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).some(
        ({ state, scheduledTime }) =>
          state.kind === "inProgress" ||
          (state.kind === "pending" && scheduledTime <= Date.now()),
      ),
    );
    quiet = due ? 0 : quiet + 1;
    if (due) await vi.advanceTimersByTimeAsync(1);
  }
}

/** The site answers only once the returned function is called. */
function hold() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  answerWith(async (piece) => {
    await held;
    return fromBucket(piece);
  });
  return release;
}

describe("a video that isn't ready on a default list", () => {
  test("a video skipped at invite can be given from Not given yet once read", async () => {
    store("Clip", mp4());
    const release = hold();
    const { taskId } = await newVideo();
    await list("employee", [taskId]);
    const token = boss.token;
    const role = { role: "employee", workType: "contractor" } as const;
    const { notGiven } = await t.action(api.people.invite, {
      ...{ ...NEW, ...role, token },
    });
    expect(notGiven).toEqual([{ taskId, title: "Clip", reason: "notReady" }]);
    const missed = async () =>
      (await t.query(api.onboardingMissing.list, { token })).find(
        (row) => row.name === NEW.name,
      );
    expect((await missed())?.tasks).toEqual(notGiven);
    release();
    await settle();
    const person = await missed();
    if (!person) throw new Error("The task was given automatically");
    expect(person.tasks).toEqual([{ taskId, title: "Clip" }]);
    const { userId } = person;
    expect(
      await t.mutation(api.onboardingMissing.giveNow, {
        token,
        userId,
        taskId,
      }),
    ).toEqual({ notGiven: [] });
    expect(await missed()).toBeUndefined();
  });

  const places = {
    "an invite": async () => {
      const role = { role: "employee", workType: "contractor" } as const;
      const ask = { ...NEW, ...role, token: boss.token };
      const { notGiven } = await t.action(api.people.invite, ask);
      const users = await t.run((ctx) => ctx.db.query("adminUsers").collect());
      expect(users).toContainEqual(expect.objectContaining(NEW));
      return notGiven;
    },
    "another role": async () => {
      const ask = { token: boss.token, userId: worker.id };
      const answer = await t.mutation(api.people.setRole, {
        ...{ ...ask, role: "manager" },
      });
      const user = await t.run((ctx) => ctx.db.get(worker.id));
      expect(user).toMatchObject({ role: "manager" });
      return answer?.notGiven;
    },
    "another work type": async () => {
      await change({ workType: "employee" });
      const ask = { token: boss.token, userId: worker.id };
      const answer = await t.mutation(api.people.setWorkType, {
        ...{ ...ask, workType: "contractor" },
      });
      const user = await t.run((ctx) => ctx.db.get(worker.id));
      expect(user).toMatchObject({ workType: "contractor" });
      return answer?.notGiven;
    },
    "an account turned on": async () => {
      await change({ status: "deactivated" });
      const ask = { token: boss.token, userId: worker.id };
      const answer = await t.action(api.accounts.turnOn, ask);
      const user = await t.run((ctx) => ctx.db.get(worker.id));
      expect(user?.status).not.toBe("deactivated");
      return "notGiven" in answer ? answer.notGiven : undefined;
    },
  };
  test.each(Object.entries(places))(
    "%s goes through and names it, and asks for its file",
    async (_, run) => {
      await change({ workType: "contractor" });
      const { taskId, versionId } = await newVideo();
      await list("employee", [taskId]);
      await list("manager", [taskId]);

      expect(await run()).toEqual([
        { taskId, title: "Clip", reason: "notReady" },
      ]);
      const given = await t.run((ctx) =>
        ctx.db.query("onboardingAssignments").collect(),
      );
      expect(given).toEqual([]);
      const planned = (await jobs("fileJobs:lineUp")).map(({ args }) => args);
      const ask = { versionIds: [versionId], askedBy: boss.id };
      expect(planned).toEqual([[ask]]);
    },
  );
});

describe("giving the same video again and again", () => {
  const give = (resourceId: Id<"resources">) =>
    t.mutation(api.onboarding.assign, {
      ...{ token: boss.token, userId: worker.id, taskIds: [] },
      resources: [{ resourceId }],
    });

  test("reads its file once, and then gives it", async () => {
    store("Clip", mp4());
    const { resourceId } = await newVideo();
    const release = hold();
    // Before it is in line, in line, and while it is read.
    for (let press = 0; press < 20; press++) {
      expect(await give(resourceId)).toMatchObject({ given: 0 });
    }
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(await give(resourceId)).toMatchObject({ given: 0 });
    release();
    await settle();
    expect(limitFileRead).toHaveBeenCalledTimes(1);
    expect(await rowOf("Clip")).toMatchObject({
      ...{ state: "ready", run: 1, attempt: 1 },
    });
    const requests = asked.length;
    expect(await give(resourceId)).toEqual({ given: 1 });
    expect(await give(resourceId)).toEqual({ given: 0 });
    await settle();
    expect(asked).toHaveLength(requests);
    expect(limitFileRead).toHaveBeenCalledTimes(1);
  });

  test("tries a file that can't be read nine times at most", async () => {
    const { resourceId } = await newVideo();
    // A run takes 11 minutes, and the next one can be asked for an hour later.
    for (let round = 0; round < 12; round++) {
      for (const minutes of [0, 1, 10.1, 14]) {
        await vi.advanceTimersByTimeAsync(minutes * MINUTE);
        await settle();
        expect(await give(resourceId)).toMatchObject({ given: 0 });
        await settle();
      }
    }
    expect(await rowOf("Clip")).toMatchObject({
      ...{ state: "failed", reason: "missing", run: 3, attempt: 3 },
    });
    expect(asked).toHaveLength(9);
    expect(limitFileRead).toHaveBeenCalledTimes(3);
  });

  test("never reads more at once for one person than they have places", async () => {
    const ids: Id<"resources">[] = [];
    for (const name of ["A", "B", "C", "D"]) {
      store(name, mp4());
      ids.push((await newVideo(name)).resourceId);
    }
    const release = hold();
    const pressAll = async () => {
      for (const id of ids) await give(id);
    };
    await pressAll();
    await vi.waitFor(() => expect(asked).toHaveLength(MOST_AT_ONCE.person));
    await pressAll();
    await new Promise<void>((resolve) => soon(resolve, 50));
    expect(asked).toHaveLength(MOST_AT_ONCE.person);
    release();
    await settle();
    for (const name of ["A", "B", "C", "D"]) {
      expect(await rowOf(name)).toMatchObject({ state: "ready", run: 1 });
    }
    expect(limitFileRead).toHaveBeenCalledTimes(ids.length);
  });
});
