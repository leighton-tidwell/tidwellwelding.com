import rateLimiterComponent from "@convex-dev/rate-limiter/test";
import type { FunctionArgs } from "convex/server";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { Role } from "./lib/permissions";
import { declaredArgs } from "./lib/server";
import schema from "./schema";

/** Shared by the backend tests. Convex does not deploy a file with two dots in
 * its name, so none of this reaches the backend. */

const modules = import.meta.glob([
  "./**/*.ts",
  "./**/*.js",
  "!./**/*.test.ts",
  "!./**/*.setup.ts",
  "!./**/*.d.ts",
]);

const PASSWORD = "a-long-enough-password";

export function setup() {
  const t = convexTest(schema, modules);
  // auth.login is rate limited, so every sign-in needs the component.
  rateLimiterComponent.register(t);
  return t;
}
export type T = ReturnType<typeof setup>;

/** A signed-in account of the given role, set up through the real link. */
export async function person(
  t: T,
  role: Role,
): Promise<{ id: Id<"adminUsers">; token: string }> {
  const email = `${role}@example.com`;
  const id = await t.mutation(internal.auth.createAdminUser, {
    email,
    role,
    name: role,
  });
  const token = await t.mutation(internal.auth.issueSetupToken, { userId: id });
  await t.mutation(api.auth.setPassword, { token, password: PASSWORD });
  const result = await t.mutation(api.auth.login, {
    email,
    password: PASSWORD,
  });
  if (!result.ok || !result.token) throw new Error(`no sign-in for ${email}`);
  return { id, token: result.token };
}

/** The arguments a function declares, as JSON. For one made by lib/server,
 * `exportArgs()` says "any" whatever it takes. */
export function argsOf(fn: {
  exportArgs: () => string;
  [declaredArgs]?: unknown;
}): string {
  const declared = fn[declaredArgs] as { json: unknown } | undefined;
  return declared ? JSON.stringify(declared.json) : fn.exportArgs();
}

type SetAll = FunctionArgs<typeof api.archive.setAll>;

/** Reads the list of what goes with a customer or a job, then agrees to it, as
 * the confirm screen does. */
export async function archiveAll(
  t: T,
  args: Pick<SetAll, "token" | "root"> & Partial<SetAll>,
): Promise<void> {
  const { token, root, archived = true } = args;
  const shown = await t.query(api.archive.preview, { token, root });
  await t.mutation(api.archive.setAll, {
    archived,
    seen: shown && "seen" in shown.plan ? shown.plan.seen : "",
    reason: archived ? { kind: "mistake" } : "It was the wrong one",
    ...args,
  });
}
