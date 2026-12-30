import { ConvexHttpClient } from "convex/browser";
import { api } from "../../../convex/_generated/api";
import type { Task } from "./required-tasks";

const WAIT_MS = 10_000;

/**
 * When this task was signed: a time, or `null` when it isn't signed. `undefined`
 * when there is no answer, so then nobody can say. It asks the server each time.
 * What the page already holds can be from before the signature.
 */
export async function signedNow(
  address: string,
  token: string,
  id: Task["assignmentId"],
): Promise<number | null | undefined> {
  const convex = new ConvexHttpClient(address, {
    fetch: (url, init) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(WAIT_MS) }),
  });
  try {
    const { tasks } = await convex.query(api.onboarding.mine, { token });
    const task = tasks.find((one) => one.assignmentId === id);
    if (task?.state !== "done") return task && null;
    return task.closedAt ?? undefined;
  } catch {
    return undefined;
  }
}
