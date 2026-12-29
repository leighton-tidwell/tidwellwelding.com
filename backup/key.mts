/**
 * The key pair of the backups. The public half only locks, and is saved on the
 * computer that makes them. The secret half opens, and exists only on paper.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Decrypter, Encrypter, identityToRecipient } from "age-encryption";
import { sha256 } from "./contents.mts";
import { attempt, Stop } from "./stop.mts";

export const SECRET_LENGTH = 74;

export async function lock(file: Uint8Array, key: string): Promise<Buffer> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(key);
  return Buffer.from(await encrypter.encrypt(file));
}

export async function unlock(
  file: Uint8Array,
  secret: string,
): Promise<Buffer> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(secret);
  return Buffer.from(await decrypter.decrypt(file));
}

/** Short enough to compare with the one on paper: "1a2b 3c4d 5e6f 7a8b". */
export function fingerprint(key: string): string {
  return (sha256(Buffer.from(key)).slice(0, 16).match(/.{4}/g) ?? []).join(" ");
}

/** The secret as typed from paper, in any groups and either case. */
export async function readSecret(typed: string): Promise<string> {
  const secret = typed.replace(/\s/g, "").toUpperCase();
  return attempt(
    1,
    "That isn't a whole secret key. Compare it with the paper, character by character.",
    async () => {
      if (secret.length !== SECRET_LENGTH) throw new Error("wrong length");
      await identityToRecipient(secret); // Also checks the check characters.
      return secret;
    },
  );
}

/** Locks a made-up text with the public half and opens it with the secret. */
export async function prove(key: string, secret: string): Promise<void> {
  const text = "Made-up text to try the key.";
  await attempt(
    1,
    "FAILED: this secret key doesn't open what the saved key locks.",
    async () => {
      const opened = await unlock(await lock(Buffer.from(text), key), secret);
      if (opened.toString() !== text) throw new Error("another text");
    },
  );
}

const keyFile = (home: string) => path.join(home, ".tsws-backup", "key.json");

/** Only for a key that `prove` accepted. A saved key is never replaced. */
export async function saveKey(home: string, key: string): Promise<void> {
  const file = keyFile(home);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const text = `${JSON.stringify({ key })}\n`;
  await attempt(2, "The key wasn't saved. Is there one already?", () =>
    writeFile(file, text, { flag: "wx", mode: 0o600 }),
  );
}

/** The saved public half, or undefined when there is none. */
export async function savedKey(home: string): Promise<string | undefined> {
  const text = await readFile(keyFile(home), "utf8").catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw new Stop(2, "The saved key can't be read.");
  });
  if (text === undefined) return undefined;
  return attempt(2, "The saved key is damaged.", () => {
    const { key } = JSON.parse(text);
    if (!/^age1[a-z0-9]{58}$/.test(key)) throw new Error("not a key");
    return key as string;
  });
}
