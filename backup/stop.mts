/**
 * An end that isn't "OK". Only these messages are ever shown, so none of them
 * may hold a secret, a name or anything else out of the data.
 */
export class Stop extends Error {
  readonly exitCode: 1 | 2;

  /** 1: checked, and something is wrong. 2: not done. */
  constructor(exitCode: 1 | 2, message: string) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** Runs `work`; any error in it becomes this message, and its own is dropped. */
export async function attempt<T>(
  exitCode: 1 | 2,
  message: string,
  work: () => T | Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw error instanceof Stop ? error : new Stop(exitCode, message);
  }
}
