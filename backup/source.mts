/** Which database a command may talk to, and Convex's own command for it. */
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { run } from "./run.mts";
import { attempt, Stop } from "./stop.mts";

export type Local = { url: string; adminKey: string };
export type Source = Local | { live: string };

const LIVE_FROM = Date.UTC(2027, 0, 1);
const THIS_COMPUTER = ["localhost", "127.0.0.1", "[::1]"];

/** The database on this computer that the environment names. */
export function localSource(env: NodeJS.ProcessEnv): Local {
  const { CONVEX_SELF_HOSTED_URL, CONVEX_SELF_HOSTED_ADMIN_KEY } = env;
  if (!CONVEX_SELF_HOSTED_URL || !CONVEX_SELF_HOSTED_ADMIN_KEY) {
    throw new Stop(
      2,
      "Set CONVEX_SELF_HOSTED_URL and CONVEX_SELF_HOSTED_ADMIN_KEY for the local database.",
    );
  }
  const url = URL.parse(CONVEX_SELF_HOSTED_URL);
  if (
    url?.protocol !== "http:" ||
    !THIS_COMPUTER.includes(url.hostname) ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Stop(2, "Refused: that address isn't on this computer.");
  }
  return { url: url.origin, adminKey: CONVEX_SELF_HOSTED_ADMIN_KEY };
}

/** The live site, by the name of its deployment, such as "happy-otter-123". */
export function liveSource(name: string, now: Date): Source {
  if (!/^[a-z]+-[a-z]+-\d+$/.test(name)) {
    throw new Stop(2, "Refused: --live needs the name of the deployment.");
  }
  if (!(now.getTime() >= LIVE_FROM)) {
    throw new Stop(2, "Refused: no live backup before January 1, 2027 (UTC).");
  }
  return { live: name };
}

/**
 * Runs Convex's command in a new, empty folder and with an environment of its
 * own. A deploy key or deployment name from the shell or from an env file can't
 * send it to another database.
 */
export async function convex(
  args: string[],
  source: Source,
  scratch: string,
  signal: AbortSignal,
): Promise<string> {
  const cwd = path.join(scratch, "convex");
  await mkdir(cwd, { recursive: true });
  // The command wants to see a project that uses Convex.
  const project = JSON.stringify({ dependencies: { convex: "*" } });
  await writeFile(path.join(cwd, "package.json"), project);
  const env = {
    PATH: process.env.PATH,
    TMPDIR: cwd,
    NODE_ENV: "production" as const,
    CI: "1", // Without it, Convex's command may send error reports.
    ...("live" in source
      ? { HOME: process.env.HOME } // For the sign-in that is saved there.
      : {
          HOME: cwd,
          CONVEX_SELF_HOSTED_URL: source.url,
          CONVEX_SELF_HOSTED_ADMIN_KEY: source.adminKey,
        }),
  };
  const command = path.join(
    path.dirname(createRequire(import.meta.url).resolve("convex/package.json")),
    "bin",
    "main.js",
  );
  const target = "live" in source ? ["--deployment", source.live] : [];
  return attempt(
    2,
    "Convex's own command failed. Wait a minute, then try again.",
    () =>
      run(process.execPath, [command, ...args, ...target], {
        cwd,
        env,
        signal,
      }).catch((error) => {
        throw signal.aborted ? new Stop(2, "Stopped.") : error;
      }),
  );
}
