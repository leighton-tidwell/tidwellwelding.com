import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { writeAudit } from "./lib/audit";
import { ROLES } from "./lib/permissions";
import {
  person,
  saveDocument,
  saveDocumentVersion,
  setup,
  type T,
} from "./testing.setup";

type TaskId = Id<"onboardingTasks">;
type Signed = { id: Id<"adminUsers">; token: string };

const HOUR = 3_600_000;
const NOW = Date.UTC(2027, 0, 5, 15);
const NO_ACCESS = "You do not have access to that.";
/** The test clock moves on by a millisecond for each thing saved. */
const near = (at: number) => expect.closeTo(at, -2);

let t: T;
let owner: Signed;
let hr: Signed;
let paper: TaskId;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  t = setup();
  owner = await person(t, "owner");
  hr = await person(t, "hr");
  await rename(owner, "Sam Example");
  await rename(hr, "Robin Example");
  paper = await make("sign", "Example paper");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const files = {
  bucket: "signing" as const,
  file: { key: "secret/doc", sha256: "a".repeat(64), bytes: 1 },
};
const make = (kind: "sign" | "acknowledge", title: string) =>
  t.run((ctx) =>
    saveDocument(ctx, owner.id, { kind, title, audience: "contractor", files }),
  );
const rename = ({ id }: Signed, name: string | undefined) =>
  t.run((ctx) => ctx.db.patch(id, { name }));
const list = (token = hr.token) => t.query(api.paperHistory.list, { token });
/** The only document to sign there is. */
async function only() {
  const rows = await list();
  expect(rows).toHaveLength(1);
  return rows[0];
}
const stop = ({ token }: Signed, taskId = paper) =>
  t.mutation(api.onboarding.retireTask, { token, taskId });
const bringBack = ({ token }: Signed) =>
  t.mutation(api.onboarding.unretireTask, { token, taskId: paper });
/** Another line about the document in the audit log. */
const note = (after: object) =>
  t.run((ctx) =>
    writeAudit(ctx, {
      actorId: owner.id,
      action: "onboarding.task.updated",
      recordId: paper,
      after,
    }),
  );
const setPermission = (
  userId: Id<"adminUsers">,
  effect: Doc<"permissionOverrides">["effect"],
) =>
  t.run((ctx) =>
    ctx.db.insert("permissionOverrides", {
      ...{ userId, permission: "onboarding.manage", effect },
      ...{ reason: "Example", grantedBy: owner.id, createdAt: NOW },
    }),
  );

const PUBLISHED = { by: "Sam Example", at: near(NOW) };

test("who published each document to sign, and who stopped it, by name", async () => {
  await make("acknowledge", "Example notice");
  const other = await make("sign", "Another paper");
  vi.setSystemTime(NOW + HOUR);
  await stop(hr);
  // Exactly these fields: no email, no ID of a person and no file.
  expect(await list()).toEqual([
    {
      taskId: paper,
      published: PUBLISHED,
      stopped: { by: "Robin Example", at: near(NOW + HOUR) },
    },
    { taskId: other, published: PUBLISHED, stopped: null },
  ]);
  expect(JSON.stringify(await list())).not.toContain("example.com");
});

test("one that was brought back isn't stopped, and the last stop counts", async () => {
  await stop(hr);
  vi.setSystemTime(NOW + HOUR);
  vi.stubEnv("ADMIN_OWNER_ID", owner.id);
  await bringBack(owner);
  expect(await only()).toMatchObject({ published: PUBLISHED, stopped: null });
  vi.setSystemTime(NOW + 2 * HOUR);
  await stop(owner);
  const last = { by: "Sam Example", at: near(NOW + 2 * HOUR) };
  expect(await only()).toMatchObject({ published: PUBLISHED, stopped: last });
});

test("later lines about something else don't change who stopped it", async () => {
  await stop(hr);
  vi.setSystemTime(NOW + HOUR);
  await note({ replacedBy: "another" });
  await note({ title: "Another title" });
  const stopped = { by: "Robin Example", at: near(NOW) };
  expect(await only()).toMatchObject({ stopped });
});

test("a new edition was published by whoever published that one", async () => {
  vi.setSystemTime(NOW + HOUR);
  await t.run((ctx) =>
    saveDocumentVersion(ctx, hr.id, paper, { title: "Example paper", files }),
  );
  const published = { by: "Robin Example", at: near(NOW + HOUR) };
  expect(await only()).toMatchObject({ published, stopped: null });
});

test("somebody without a name is shown by role, and a removed account as nobody", async () => {
  await stop(hr);
  await rename(owner, undefined);
  await rename(hr, undefined);
  expect(await only()).toMatchObject({
    published: { by: "Unnamed owner" },
    stopped: { by: "Unnamed HR" },
  });
  await t.run((ctx) => ctx.db.delete(owner.id));
  expect(await only()).toMatchObject({
    published: { by: null, at: near(NOW) },
    stopped: { by: "Unnamed HR", at: near(NOW) },
  });
});

test("one that was stopped with no line about it says nobody", async () => {
  await t.run((ctx) => ctx.db.patch(paper, { active: false }));
  expect(await only()).toMatchObject({ published: PUBLISHED, stopped: null });
});

test("only the permission decides, for every role", async () => {
  const refused = (token: string) =>
    expect(list(token)).rejects.toMatchObject({ data: NO_ACCESS });
  const can: string[] = [];
  for (const role of ROLES) {
    const { id, token } =
      role === "owner" ? owner : role === "hr" ? hr : await person(t, role);
    if (["owner", "hr", "developer"].includes(role)) {
      expect(await list(token)).toHaveLength(1);
      can.push(role);
    } else {
      await refused(token);
      await setPermission(id, "grant");
      expect(await list(token)).toHaveLength(1);
    }
  }
  expect(can).toHaveLength(3);
  await setPermission(hr.id, "deny");
  await refused(hr.token);
  await expect(list("made up")).rejects.toThrow();
});
