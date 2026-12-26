/**
 * Seals one W-9 file. Only Web Crypto, so the same code runs in a Worker and in
 * Node (tax/restore.mjs). Nothing in src/ or convex/ may import this folder.
 *
 * Content: length of the file (4 bytes, big-endian), the file, then zeros up to
 * CONTENT_SIZE. So every sealed file has the same size.
 * Sealed file: nonce (12 bytes), then the content as AES-256-GCM ciphertext, and
 * its tag (16).
 * Wrapped key: number of the main key (4 bytes, big-endian), nonce (12), then
 * the file's own key, encrypted with that main key, and its tag (48).
 */

/** Where a file belongs. It opens only with exactly the same values. */
export type Place = {
  person: string;
  record: string;
  version: number;
  /** Revision of the blank form, such as "2024-03". */
  revision: string;
  kind: "full" | "hidden";
};

export type MainKey = { number: number; key: CryptoKey };

type Bytes = Uint8Array<ArrayBuffer>;

const AES = { name: "AES-GCM", length: 256 };
const CONTENT_SIZE = 1_048_576;
const FILE_START = 4;
const MAX_FILE_SIZE = CONTENT_SIZE - FILE_START;
const SEALED_FILE_SIZE = 12 + CONTENT_SIZE + 16;
const WRAPPED_KEY_LENGTH = 64;
// Far below any four letters or digits, so a text file of 64 characters, such
// as a saved main key, never counts as a wrapped key and shows as its number.
const MAX_KEY_NUMBER = 65_535;
// A new format needs new names, so that old and new can't be mixed up.
const FILE_PURPOSE = "tidwellwelding.com/w9/file/v2";
const KEY_PURPOSE = "tidwellwelding.com/w9/file-key/v1";

/** `hex` is the 32-byte key as 64 characters. No error repeats any of it. */
export async function importMainKey(
  number: number,
  hex: string,
): Promise<MainKey> {
  if (!isKeyNumber(number)) {
    throw new Error("The number of a main key must be from 1 to 65535.");
  }
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error(
      "The main key must be exactly 64 characters, only 0 to 9 and a to f.",
    );
  }
  const raw = Uint8Array.from(hex.match(/../g) ?? [], (pair) =>
    Number.parseInt(pair, 16),
  );
  const key = await crypto.subtle.importKey("raw", raw, AES, false, [
    "wrapKey",
    "unwrapKey",
  ]);
  return { number, key };
}

/** Which main key a wrapped key needs. Not proven until the file opens. */
export function mainKeyNumber(wrappedKey: Bytes): number {
  if (wrappedKey.length === WRAPPED_KEY_LENGTH) {
    const { buffer, byteOffset } = wrappedKey;
    const number = new DataView(buffer, byteOffset).getUint32(0);
    if (isKeyNumber(number)) return number;
  }
  throw new Error("This is not a wrapped key.");
}

/** Refuses a file that is empty or larger than MAX_FILE_SIZE. */
export async function seal(
  file: Bytes,
  place: Place,
  mainKey: MainKey,
): Promise<{ sealedFile: Bytes; wrappedKey: Bytes }> {
  const content = fill(file);
  const fileKey = await crypto.subtle.generateKey(AES, true, ["encrypt"]);
  const nonce = newNonce();
  const ciphertext = await crypto.subtle.encrypt(
    gcm(nonce, bind(FILE_PURPOSE, place)),
    fileKey,
    content,
  );
  return {
    sealedFile: await join(nonce, ciphertext),
    wrappedKey: await wrap(fileKey, place, mainKey),
  };
}

/** Gives back the whole file or throws. Every refusal is the same error. */
export async function unseal(
  sealedFile: Bytes,
  wrappedKey: Bytes,
  place: Place,
  mainKeys: MainKey[],
): Promise<Bytes> {
  try {
    if (sealedFile.length !== SEALED_FILE_SIZE) throw new Error("Wrong size.");
    const fileKey = await unwrap(wrappedKey, place, mainKeys, false);
    const content = await crypto.subtle.decrypt(
      gcm(sealedFile.subarray(0, 12), bind(FILE_PURPOSE, place)),
      fileKey,
      sealedFile.subarray(12),
    );
    return takeFile(new Uint8Array(content));
  } catch {
    throw new Error("The file can't be opened.");
  }
}

/**
 * Wraps the same file key with a new main key, and gives it back only after
 * reading it again. The old main key under a new number is refused. The old
 * wrapped key stays: the caller decides about it.
 */
export async function rewrap(
  wrappedKey: Bytes,
  place: Place,
  from: MainKey,
  to: MainKey,
): Promise<Bytes> {
  if (from.number === to.number) {
    throw new Error("The new main key needs a number of its own.");
  }
  try {
    const before = await unwrap(wrappedKey, place, [from], true);
    const rewrapped = await wrap(before, place, to);
    const after = await unwrap(rewrapped, place, [to], true);
    const raw = await crypto.subtle.exportKey("raw", before);
    const check = new Uint8Array(await crypto.subtle.exportKey("raw", after));
    if (!new Uint8Array(raw).every((byte, i) => byte === check[i])) {
      throw new Error("Not the same key.");
    }
    // Main keys can't be read, so compare what they make: with the old number and
    // nonce, only the old main key makes the old wrapped key again.
    const renumbered = { number: from.number, key: to.key };
    const nonce = wrappedKey.slice(4, 16);
    const repeated = await wrap(before, place, renumbered, nonce);
    const isOldKey = repeated.every((byte, i) => byte === wrappedKey[i]);
    if (isOldKey) throw new Error("Not a new main key.");
    return rewrapped;
  } catch {
    throw new Error("The key can't be wrapped again.");
  }
}

function fill(file: Bytes): Bytes {
  if (!isFileSize(file.length)) {
    throw new Error(`A file must have from 1 to ${MAX_FILE_SIZE} bytes.`);
  }
  const content = new Uint8Array(CONTENT_SIZE);
  new DataView(content.buffer).setUint32(0, file.length);
  content.set(file, FILE_START);
  return content;
}

/** A copy, so that its buffer holds nothing but the file. */
function takeFile(content: Bytes): Bytes {
  if (content.length !== CONTENT_SIZE) throw new Error("Wrong size.");
  const size = new DataView(content.buffer).getUint32(0);
  const end = FILE_START + size;
  if (!isFileSize(size) || content.subarray(end).some((byte) => byte !== 0)) {
    throw new Error("Wrong length or filling.");
  }
  return content.slice(FILE_START, end);
}

async function wrap(
  fileKey: CryptoKey,
  place: Place,
  mainKey: MainKey,
  nonce = newNonce(),
): Promise<Bytes> {
  const number = new Uint8Array(4);
  new DataView(number.buffer).setUint32(0, mainKey.number);
  const wrapped = await crypto.subtle.wrapKey(
    "raw",
    fileKey,
    mainKey.key,
    gcm(nonce, bind(KEY_PURPOSE, place, mainKey.number)),
  );
  return join(number, nonce, wrapped);
}

async function unwrap(
  wrappedKey: Bytes,
  place: Place,
  mainKeys: MainKey[],
  extractable: boolean,
): Promise<CryptoKey> {
  const number = mainKeyNumber(wrappedKey);
  const [mainKey, ...others] = mainKeys.filter((k) => k.number === number);
  if (!mainKey || others.length > 0) throw new Error("No such main key.");
  return crypto.subtle.unwrapKey(
    "raw",
    wrappedKey.subarray(16),
    mainKey.key,
    gcm(wrappedKey.subarray(4, 16), bind(KEY_PURPOSE, place, number)),
    AES,
    extractable,
    ["decrypt"],
  );
}

/**
 * The bytes a file or key is tied to. JSON quotes every text, so two different
 * sets can't give the same bytes ("ab" + "c" is not "a" + "bc").
 */
function bind(purpose: string, place: Place, ...keyNumber: number[]): Bytes {
  const { person, record, version, revision, kind } = place;
  if (
    ![person, record, revision].every((id) => id && typeof id === "string") ||
    !(Number.isSafeInteger(version) && version > 0) ||
    !["full", "hidden"].includes(kind)
  ) {
    throw new Error("Person, record, version, revision or kind is wrong.");
  }
  const fields = [purpose, person, record, version, revision, kind];
  return new TextEncoder().encode(JSON.stringify([...fields, ...keyNumber]));
}

const isKeyNumber = (number: number) =>
  Number.isInteger(number) && number >= 1 && number <= MAX_KEY_NUMBER;

const isFileSize = (size: number) => size >= 1 && size <= MAX_FILE_SIZE;

const newNonce = () => crypto.getRandomValues(new Uint8Array(12));

const gcm = (iv: Bytes, additionalData: Bytes) => ({
  name: AES.name,
  iv,
  additionalData,
});

const join = async (...parts: BlobPart[]): Promise<Bytes> =>
  new Uint8Array(await new Blob(parts).arrayBuffer());
