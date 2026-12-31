// Withdraws one paper on the site it is handed. scripts/withdraw-sign-paper.mjs
// is what a person starts; docs/onboarding-withdraw-paper.md says how.
import { jobAt } from "./load-sign-paper.mjs";

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/**
 * Makes one call to `paperWithdrawing.withdrawPaper`.
 * @param {{ site: string, key: string, sha256: string, version?: string,
 *   typedName: string }} paper
 * @returns {Promise<{ result: "accepted", openTasks: number,
 *   signatures: number } | { result: "refused" | "unclear" }>} "unclear" for
 * every error, because the paper can be withdrawn when only the answer was lost.
 */
export async function withdrawSignPaper({
  site,
  key,
  sha256,
  version,
  typedName,
}) {
  const send = jobAt(site, key, "paperWithdrawing:withdrawPaper");
  const answer = await send({ sha256, typedName, ...(version && { version }) });
  const { result, openTasks, signatures } = answer ?? {};
  if (result === "refused") return { result };
  if (result === "accepted" && isCount(openTasks) && isCount(signatures)) {
    return { result, openTasks, signatures };
  }
  return { result: "unclear" };
}
