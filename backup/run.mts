import { type SpawnOptions, spawn } from "node:child_process";

/** Runs a command and returns what it printed. Its messages aren't shown. */
export function run(
  command: string,
  args: string[],
  options: SpawnOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let printed = "";
    child.stdout?.on("data", (chunk) => {
      printed += chunk;
    });
    child.once("error", (error) => {
      // After a stop it can still be writing: "close" says that it has ended.
      if (child.pid === undefined) reject(error);
    });
    child.once("close", (code) => {
      if (code === 0) resolve(printed);
      else reject(new Error(`${path(command)} ended with ${code}`));
    });
  });
}

const path = (command: string) => command.split("/").at(-1);
