/** Questions in a terminal whose answers never show, also not afterwards. */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { isOlderSecret } from "./key.mts";

export type Input = NodeJS.ReadableStream & {
  isTTY?: boolean;
  setRawMode?: (on: boolean) => unknown;
};

export type Prompt = {
  /**
   * What was typed, without spaces, over as many lines as it takes to get to
   * `length` characters. A key of the older type is shorter: it comes back at
   * once, to be refused. Undefined after Ctrl+C or a stop from outside.
   */
  ask(question: string, length: number): Promise<string | undefined>;
  /** Hides everything typed until Ctrl+C or a stop from outside. */
  left(): Promise<void>;
};

/** Typing is hidden from here on, before the first question. */
export function hiddenPrompt(
  input: Input,
  output: NodeJS.WritableStream,
  stop: AbortSignal,
  onLeave: () => void,
): Prompt {
  const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() });
  const lines = createInterface({
    input,
    output: nowhere,
    terminal: true,
    historySize: 0,
  });
  lines.on("SIGTSTP", () => {}); // Ctrl+Z does nothing here.
  // Nor does Ctrl+D: readline gets the same `key` next, now without a name.
  input.prependListener("keypress", (_text, key) => {
    if (key.ctrl && key.name === "d") key.name = "";
  });
  // Paused from outside and back (`fg`): the shell has reset the terminal. Off
  // first, because Node skips a mode that it thinks is already on.
  const hideAgain = () => {
    input.setRawMode?.(false);
    input.setRawMode?.(true);
  };
  process.on("SIGCONT", hideAgain);

  let open = true;
  let onLine: (line: string) => void = () => {};
  const closed = new Promise<void>((resolve) => {
    lines.once("close", () => {
      open = false;
      process.off("SIGCONT", hideAgain);
      onLeave();
      resolve();
    });
  });
  lines.on("line", (line) => onLine(line));
  stop.addEventListener("abort", () => lines.close());
  if (stop.aborted) lines.close();

  return {
    ask(question, length) {
      return new Promise((resolve) => {
        let typed = "";
        onLine = (line) => {
          typed += line.replace(/\s/g, "");
          output.write("\n");
          if (typed.length < length && !isOlderSecret(typed)) {
            output.write(
              `Not ${length} characters yet. Go on, or press Ctrl+C to stop: `,
            );
            return;
          }
          onLine = () => {};
          resolve(typed);
        };
        closed.then(() => resolve(undefined));
        if (open) output.write(question);
      });
    },
    left() {
      if (open) output.write("Press Ctrl+C to leave.\n");
      return closed;
    },
  };
}
