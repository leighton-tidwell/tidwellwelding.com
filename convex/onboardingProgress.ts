import { type Infer, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { requireAccess, roleOf, statusOf } from "./lib/access";
import { emailIfAlike } from "./lib/emailIfAlike";
import { shownName } from "./lib/names";
import {
  isRequired,
  taskKindValidator,
  workTypeValidator,
} from "./lib/onboarding";
import { canBeGiven, maySeeTasksOf, versionOf } from "./lib/onboardingAssign";
import { roleValidator } from "./lib/permissions";
import { type QueryCtx, query } from "./lib/server";

/** The most tasks that come back of one person. */
const SHOWN_TASKS = 3;

const rowValidator = v.object({
  userId: v.id("adminUsers"),
  name: v.string(),
  role: v.union(roleValidator, v.null()),
  /** The one on their page. `null` when nobody has said. */
  workType: v.union(workTypeValidator, v.null()),
  /** Only when somebody else here looks the same and the caller may see it. */
  email: v.optional(v.string()),
  /** They were invited and haven't set a password yet. */
  invited: v.boolean(),
  /** How many required tasks are open. */
  left: v.number(),
  /** How many required tasks have ended, in any way. */
  done: v.number(),
  /** The soonest due date of the open ones. Missing when none has one. */
  dueOn: v.optional(v.string()),
  tasks: v.array(
    v.object({
      title: v.string(),
      kind: taskKindValidator,
      dueOn: v.optional(v.string()),
    }),
  ),
});

type Dated = { dueOn?: string };

/** The soonest date first, then what has none. */
function byDueDate(a: Dated, b: Dated): number {
  if (a.dueOn === b.dueOn) return 0;
  if (a.dueOn === undefined) return 1;
  if (b.dueOn === undefined) return -1;
  return a.dueOn < b.dueOn ? -1 : 1;
}

async function progressOf(
  ctx: QueryCtx,
  person: Doc<"adminUsers">,
): Promise<Infer<typeof rowValidator> | null> {
  const given = await ctx.db
    .query("onboardingAssignments")
    .withIndex("by_user_state", (q) => q.eq("userId", person._id))
    .collect();
  const required = given.filter(isRequired);
  const open = required
    .filter(({ state }) => state === "open")
    .sort((a, b) => byDueDate(a, b) || a.order - b.order);
  const [first] = open;
  if (!first) return null;
  return {
    userId: person._id,
    name: shownName(person),
    role: roleOf(person),
    workType: person.workType ?? null,
    invited: statusOf(person) === "invited",
    left: open.length,
    done: required.length - open.length,
    dueOn: first.dueOn,
    tasks: await Promise.all(
      open.slice(0, SHOWN_TASKS).map(async (task) => ({
        title: (await versionOf(ctx, task)).title,
        kind: task.kind,
        dueOn: task.dueOn,
      })),
    ),
  };
}

/** Everybody with an open required task whose tasks the caller may see, without
 * the caller and without accounts that are off. Who has the soonest due date
 * comes first, then who has none, by name. Optional tasks don't count. */
export const list = query({
  args: { token: v.string() },
  returns: v.array(rowValidator),
  handler: async (ctx, { token }) => {
    const access = await requireAccess(ctx, token, "onboarding.manage");
    const people = (await ctx.db.query("adminUsers").collect()).filter(
      (person) =>
        person._id !== access.user._id &&
        maySeeTasksOf(access, person) &&
        canBeGiven(person),
    );
    const found = await Promise.all(
      people.map(async (person) => {
        const row = await progressOf(ctx, person);
        return row && { person, row };
      }),
    );
    const listed = found.filter((one) => one !== null);
    const emailOf = emailIfAlike(
      access,
      listed.map(({ person }) => person),
    );
    return listed
      .map(({ person, row }) => ({ ...row, ...emailOf(person) }))
      .sort((a, b) => byDueDate(a, b) || a.name.localeCompare(b.name, "en-US"));
  },
});
