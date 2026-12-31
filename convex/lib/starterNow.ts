import type { QueryCtx } from "../_generated/server";
import { isInUse } from "./onboardingCatalog";
import { signingIsOn, w9IsOn } from "./signSwitches";
import {
  type Behind,
  type StarterRow,
  type SwitchesNow,
  tasksBehind,
} from "./starterTasks";

/** What the plain rules in lib/starterTasks.ts have to be told, as it is stored
 * now. */

type Ctx = Pick<QueryCtx, "db">;

export const switchesNow = async (ctx: Ctx): Promise<SwitchesNow> => ({
  signingOn: await signingIsOn(ctx),
  w9On: await w9IsOn(ctx),
});

/** The task behind each key, by these rows. */
export async function behindOf(
  ctx: Ctx,
  rows: readonly StarterRow[],
): Promise<Behind> {
  const tasks = await Promise.all(
    rows.map(async ({ taskId }) => {
      const task = await ctx.db.get(taskId);
      return task && { ...task, active: await isInUse(ctx, task) };
    }),
  );
  return tasksBehind(
    rows,
    tasks.filter((task) => task !== null),
  );
}
