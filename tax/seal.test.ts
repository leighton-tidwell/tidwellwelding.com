import { afterEach, expect, test, vi } from "vitest";
import {
  importMainKey,
  mainKeyNumber,
  type Place,
  rewrap,
  seal,
  unseal,
} from "./seal.mjs";

const REFUSED = "The file can't be opened.";
const place: Place = {
  person: "person-ab",
  record: "c-record",
  version: 1,
  revision: "2024-03",
  kind: "full",
};
const text = "Invented W-9 of Test Person, 987-65-4321, 00-1234567";
const file = new TextEncoder().encode(text);

const CONTENT_SIZE = 1_048_576;
const SEALED_SIZE = 1_048_604;
const LARGEST = 1_048_572;
const WRONG_SIZE = "A file must have from 1 to 1048572 bytes.";
/** An invented file of this many bytes, none of them zero. */
const fileOf = (size: number) =>
  new Uint8Array(size).map((_, i) => (i % 251) + 1);

const newHex = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const newMainKey = (number: number) => importMainKey(number, newHex());

/** The same bytes with the one at `at` changed. */
function changed(bytes: Uint8Array<ArrayBuffer>, at: number) {
  const copy = bytes.slice();
  copy[at]! ^= 1;
  return copy;
}

/** What gets encrypted: a length, the file and zeros, as the format says. */
function contentOf(original: Uint8Array, length = original.length) {
  const content = new Uint8Array(CONTENT_SIZE);
  new DataView(content.buffer).setUint32(0, length);
  content.set(original, 4);
  return content;
}

/** Seals with the right keys, but with `content` inside or another purpose. */
async function sealAs(
  mainKey: Awaited<ReturnType<typeof newMainKey>>,
  content: Uint8Array<ArrayBuffer>,
  purpose?: string,
) {
  const real = crypto.subtle.encrypt.bind(crypto.subtle);
  const encrypt = vi
    .spyOn(crypto.subtle, "encrypt")
    .mockImplementationOnce((algorithm, key) => {
      const gcm = algorithm as AesGcmParams;
      const bound = Buffer.from(gcm.additionalData as Uint8Array).toString();
      const [current, ...details] = JSON.parse(bound);
      const additionalData = new TextEncoder().encode(
        JSON.stringify([purpose ?? current, ...details]),
      );
      return real({ ...gcm, additionalData }, key, content);
    });
  const sealed = await seal(file, place, mainKey);
  encrypt.mockRestore();
  return sealed;
}

afterEach(() => vi.restoreAllMocks());

test("a sealed file opens again, byte for byte the same", async () => {
  const mainKey = await newMainKey(7);
  for (const original of [file, fileOf(500_000)]) {
    const { sealedFile, wrappedKey } = await seal(original, place, mainKey);
    expect(mainKeyNumber(wrappedKey)).toBe(7);
    const opened = await unseal(sealedFile, wrappedKey, place, [mainKey]);
    expect(Buffer.from(opened).equals(original)).toBe(true);
  }
  for (const size of [0, 3_000_000]) {
    await expect(seal(fileOf(size), place, mainKey)).rejects.toThrow(
      WRONG_SIZE,
    );
  }
});

test("every sealed file has one size, and opens to exactly its own bytes", async () => {
  const mainKey = await newMainKey(1);
  const endsInZeros = new Uint8Array([...file, 0, 0, 0]);
  for (const original of [
    fileOf(1),
    file,
    endsInZeros,
    new Uint8Array(1),
    new Uint8Array(5_000),
    fileOf(500_000),
    fileOf(LARGEST - 1),
    fileOf(LARGEST),
    new Uint8Array(LARGEST),
  ]) {
    for (const kind of ["full", "hidden"] as const) {
      const here = { ...place, kind };
      const { sealedFile, wrappedKey } = await seal(original, here, mainKey);
      expect(sealedFile.length).toBe(SEALED_SIZE);
      const opened = await unseal(sealedFile, wrappedKey, here, [mainKey]);
      // The whole buffer, so that nothing else can be reached through it.
      expect(Buffer.from(opened.buffer).equals(original)).toBe(true);
    }
  }
});

test("a file that is empty or too large is refused before anything is sealed", async () => {
  const mainKey = await newMainKey(1);
  const encrypt = vi.spyOn(crypto.subtle, "encrypt");
  for (const size of [0, LARGEST + 1, CONTENT_SIZE]) {
    const error = await seal(fileOf(size), place, mainKey).catch((e) => e);
    expect(error).toMatchObject({ message: WRONG_SIZE });
  }
  expect(encrypt).not.toHaveBeenCalled();
});

test("the length, the file and the zeros are sealed in this order", async () => {
  const encrypt = vi.spyOn(crypto.subtle, "encrypt");
  await seal(file, place, await newMainKey(1));
  const content = Buffer.from(encrypt.mock.calls[0]?.[2] as Uint8Array);
  expect(content.equals(contentOf(file))).toBe(true);
});

const fillingFrom = 4 + file.length;
test.each<[string, Uint8Array<ArrayBuffer>]>([
  ["a length of 0", contentOf(new Uint8Array(0))],
  ["a length just above the limit", contentOf(fileOf(LARGEST), LARGEST + 1)],
  ["the largest possible length", contentOf(fileOf(LARGEST), 0xffffffff)],
  ["a length that is too small", contentOf(file, file.length - 1)],
  ["a changed first filling byte", changed(contentOf(file), fillingFrom)],
  ["a changed middle filling byte", changed(contentOf(file), 500_000)],
  ["a changed last filling byte", changed(contentOf(file), CONTENT_SIZE - 1)],
  ["one byte too few", contentOf(file).slice(0, -1)],
  ["one byte too many", new Uint8Array([...contentOf(file), 0])],
  ["two blocks", new Uint8Array([...contentOf(file), ...contentOf(file)])],
])(
  "content with %s is refused, also under the right keys",
  async (_name, content) => {
    const mainKey = await newMainKey(1);
    const { sealedFile, wrappedKey } = await sealAs(mainKey, content);
    expect(sealedFile.length).toBe(content.length + 28);
    const error = await unseal(sealedFile, wrappedKey, place, [mainKey]).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(REFUSED);
    expect(error.cause).toBeUndefined();
    expect(Object.keys(error)).toEqual([]);
  },
);

test("the size is checked both before and after decrypting", async () => {
  const mainKey = await newMainKey(1);
  const { sealedFile, wrappedKey } = await seal(file, place, mainKey);
  const decrypt = vi.spyOn(crypto.subtle, "decrypt");
  for (const wrong of [
    sealedFile.slice(0, -1),
    new Uint8Array([...sealedFile, 0]),
  ]) {
    await expect(unseal(wrong, wrappedKey, place, [mainKey])).rejects.toThrow(
      REFUSED,
    );
  }
  expect(decrypt).not.toHaveBeenCalled();

  const content = contentOf(file);
  for (const wrong of [content.slice(0, -1), new Uint8Array([...content, 0])]) {
    decrypt.mockResolvedValueOnce(wrong.buffer);
    await expect(
      unseal(sealedFile, wrappedKey, place, [mainKey]),
    ).rejects.toThrow(REFUSED);
  }
  expect(decrypt).toHaveBeenCalledTimes(2);
});

test("a file under the earlier purpose name is refused", async () => {
  const mainKey = await newMainKey(1);
  const now = await sealAs(mainKey, contentOf(file));
  expect(
    await unseal(now.sealedFile, now.wrappedKey, place, [mainKey]),
  ).toEqual(file);
  const before = await sealAs(
    mainKey,
    contentOf(file),
    "tidwellwelding.com/w9/file/v1",
  );
  expect(before.sealedFile.length).toBe(SEALED_SIZE);
  await expect(
    unseal(before.sealedFile, before.wrappedKey, place, [mainKey]),
  ).rejects.toThrow(REFUSED);
});

test("what is stored holds nothing readable", async () => {
  const { sealedFile, wrappedKey } = await seal(
    file,
    place,
    await newMainKey(1),
  );
  const stored = Buffer.concat([sealedFile, wrappedKey]).toString("latin1");
  // Long enough never to turn up by chance in a million random bytes.
  const parts = ["987-65-4321", "00-1234567", "Test Person"];
  for (const part of [...parts, place.person, place.record]) {
    expect(stored).not.toContain(part);
  }
});

test.each<[string, Partial<Place>]>([
  ["person", { person: "person-xy" }],
  ["record", { record: "d-record" }],
  ["version", { version: 2 }],
  ["revision", { revision: "2025-03" }],
  ["kind of copy", { kind: "hidden" }],
  ["split of the same letters", { person: "person-a", record: "bc-record" }],
  ["missing person", { person: "" }],
])("another %s doesn't open the file or the key", async (_name, other) => {
  const mainKey = await newMainKey(1);
  const mine = await seal(file, place, mainKey);
  const wrong = { ...place, ...other };
  await expect(
    unseal(mine.sealedFile, mine.wrappedKey, wrong, [mainKey]),
  ).rejects.toThrow(REFUSED);
  await expect(
    rewrap(mine.wrappedKey, wrong, mainKey, await newMainKey(2)),
  ).rejects.toThrow("The key can't be wrapped again.");
});

test("the file itself is tied to its place, not only its key", async () => {
  // Same file key for two places, as if somebody had moved the file.
  const mainKey = await newMainKey(1);
  const generated = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"],
  );
  vi.spyOn(crypto.subtle, "generateKey").mockResolvedValue(generated as never);
  const mine = await seal(file, place, mainKey);
  for (const change of [
    { person: "person-xy" },
    { record: "d-record" },
    { version: 2 },
    { revision: "2025-03" },
    { kind: "hidden" as const },
  ]) {
    const other = { ...place, ...change };
    const theirs = await seal(file, other, mainKey);
    await expect(
      unseal(mine.sealedFile, theirs.wrappedKey, other, [mainKey]),
    ).rejects.toThrow(REFUSED);
  }
  // A place that is empty or not valid is refused before anything is sealed.
  for (const change of [
    { person: "" },
    { record: "" },
    { revision: "" },
    { person: 1 as never },
    { version: 0 },
    { version: -1 },
    { version: 1.5 },
    { version: Number.NaN },
    { version: "1" as never },
    { kind: "" as never },
    { kind: "other" as never },
  ]) {
    await expect(seal(file, { ...place, ...change }, mainKey)).rejects.toThrow(
      "Person, record, version, revision or kind is wrong.",
    );
  }
});

test("one changed, missing or extra byte anywhere refuses", async () => {
  const mainKey = await newMainKey(1);
  const { sealedFile, wrappedKey } = await seal(file, place, mainKey);
  // Every byte of the nonce, the length, the file, the first zeros and the tag,
  // and some of the other zeros: all of them would take many minutes.
  const positions = [
    ...Array(100).keys(),
    ...[1_000, 500_000, 1_000_000],
    ...Array.from({ length: 20 }, (_, i) => sealedFile.length - 1 - i),
  ];
  for (const at of positions) {
    await expect(
      unseal(changed(sealedFile, at), wrappedKey, place, [mainKey]),
    ).rejects.toThrow(REFUSED);
  }
  for (let at = 0; at < wrappedKey.length; at++) {
    await expect(
      unseal(sealedFile, changed(wrappedKey, at), place, [mainKey]),
    ).rejects.toThrow(REFUSED);
  }
  const longer = new Uint8Array([...wrappedKey, 0]);
  for (const [f, k] of [
    [sealedFile.slice(0, -1), wrappedKey],
    [new Uint8Array(0), wrappedKey],
    [sealedFile, wrappedKey.slice(0, -1)],
    [sealedFile, longer],
    [sealedFile, new Uint8Array(0)],
  ] as const) {
    await expect(unseal(f, k, place, [mainKey])).rejects.toThrow(REFUSED);
  }
});

test("two files or two wrapped keys swapped refuse", async () => {
  const mainKey = await newMainKey(1);
  const a = await seal(file, place, mainKey);
  const b = await seal(file, place, mainKey);
  for (const [f, k] of [
    [a.sealedFile, b.wrappedKey],
    [b.sealedFile, a.wrappedKey],
  ] as const) {
    await expect(unseal(f, k, place, [mainKey])).rejects.toThrow(REFUSED);
  }
});

test("another main key or number refuses, and no other key is tried", async () => {
  const hex = newHex();
  const right = await importMainKey(1, hex);
  const { sealedFile, wrappedKey } = await seal(file, place, right);
  const renumbered = wrappedKey.slice();
  renumbered[3] = 2;
  const sameKeyAsTwo = await importMainKey(2, hex);

  const unwrapKey = vi.spyOn(crypto.subtle, "unwrapKey");
  for (const [key, mainKeys] of [
    [wrappedKey, []],
    [wrappedKey, [sameKeyAsTwo]],
    [wrappedKey, [right, await newMainKey(1)]],
  ] as const) {
    await expect(unseal(sealedFile, key, place, [...mainKeys])).rejects.toThrow(
      REFUSED,
    );
  }
  expect(unwrapKey).not.toHaveBeenCalled();

  // Under the right number but another key, and the right key under another number.
  await expect(
    unseal(sealedFile, wrappedKey, place, [await newMainKey(1), sameKeyAsTwo]),
  ).rejects.toThrow(REFUSED);
  await expect(
    unseal(sealedFile, renumbered, place, [right, sameKeyAsTwo]),
  ).rejects.toThrow(REFUSED);
  expect(unwrapKey).toHaveBeenCalledTimes(2);
});

test("sealing the same file twice uses other keys and nonces", async () => {
  const mainKey = await newMainKey(1);
  const wrapKey = vi.spyOn(crypto.subtle, "wrapKey");
  const a = await seal(file, place, mainKey);
  const b = await seal(file, place, mainKey);
  const [keyA, keyB] = await Promise.all(
    wrapKey.mock.calls.map(async ([, key]) =>
      Buffer.from(await crypto.subtle.exportKey("raw", key)).toString("hex"),
    ),
  );
  expect(keyA).toHaveLength(64);
  expect(keyA).not.toBe(keyB);
  const nonces = [
    a.sealedFile.slice(0, 12),
    b.sealedFile.slice(0, 12),
    a.wrappedKey.slice(4, 16),
    b.wrappedKey.slice(4, 16),
  ].map((nonce) => Buffer.from(nonce).toString("hex"));
  expect(new Set(nonces).size).toBe(4);
  expect(a.sealedFile.slice(12)).not.toEqual(b.sealedFile.slice(12));
});

test("a rewrapped key opens with the new main key only", async () => {
  const from = await newMainKey(1);
  const to = await newMainKey(2);
  const { sealedFile, wrappedKey } = await seal(file, place, from);
  const before = wrappedKey.slice();
  const rewrapped = await rewrap(wrappedKey, place, from, to);

  expect(mainKeyNumber(rewrapped)).toBe(2);
  expect(await unseal(sealedFile, rewrapped, place, [from, to])).toEqual(file);
  await expect(unseal(sealedFile, rewrapped, place, [from])).rejects.toThrow(
    REFUSED,
  );
  // The old wrapped key is left as it was.
  expect(wrappedKey).toEqual(before);
  expect(await unseal(sealedFile, wrappedKey, place, [from])).toEqual(file);
});

test("rewrapping refuses the wrong old key and a number used twice", async () => {
  const from = await newMainKey(1);
  const { wrappedKey } = await seal(file, place, from);
  await expect(
    rewrap(wrappedKey, place, await newMainKey(1), await newMainKey(2)),
  ).rejects.toThrow("The key can't be wrapped again.");
  await expect(
    rewrap(wrappedKey, place, from, await newMainKey(1)),
  ).rejects.toThrow("The new main key needs a number of its own.");
});

test("rewrapping refuses the old main key under a new number", async () => {
  const hex = newHex();
  const from = await importMainKey(1, hex);
  const { sealedFile, wrappedKey } = await seal(file, place, from);
  await expect(
    rewrap(wrappedKey, place, from, await importMainKey(2, hex)),
  ).rejects.toThrow("The key can't be wrapped again.");

  const to = await newMainKey(2);
  const rewrapped = await rewrap(wrappedKey, place, from, to);
  expect(await unseal(sealedFile, rewrapped, place, [to])).toEqual(file);
});

test("rewrapping refuses when the two main keys can't be compared", async () => {
  const from = await newMainKey(1);
  const to = await newMainKey(2);
  const { wrappedKey } = await seal(file, place, from);
  const real = crypto.subtle.wrapKey.bind(crypto.subtle);
  const wrapKey = vi
    .spyOn(crypto.subtle, "wrapKey")
    .mockImplementationOnce(real)
    .mockRejectedValueOnce(new Error("No answer."));
  await expect(rewrap(wrappedKey, place, from, to)).rejects.toThrow(
    "The key can't be wrapped again.",
  );
  expect(wrapKey).toHaveBeenCalledTimes(2);
});

test("a rewrapped key that fails its check is not given back", async () => {
  const from = await newMainKey(1);
  const to = await newMainKey(2);
  const { wrappedKey } = await seal(file, place, from);
  const stranger = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["decrypt"],
  );
  const real = crypto.subtle.unwrapKey.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "unwrapKey")
    .mockImplementationOnce(real)
    .mockResolvedValueOnce(stranger as never);
  await expect(rewrap(wrappedKey, place, from, to)).rejects.toThrow(
    "The key can't be wrapped again.",
  );
});

test("a main key of the wrong length or shape is refused without showing it", async () => {
  const hex = newHex();
  for (const bad of [
    "",
    hex.slice(1),
    `${hex}a`,
    `${hex}\n`,
    `g${hex.slice(1)}`,
    Buffer.from(hex, "hex").toString("base64"),
  ]) {
    const error = await importMainKey(1, bad).catch((e: Error) => e);
    expect(error).toMatchObject({
      message:
        "The main key must be exactly 64 characters, only 0 to 9 and a to f.",
    });
  }
  for (const number of [0, -1, 1.5, 65_536, Number.NaN]) {
    await expect(importMainKey(number, hex)).rejects.toThrow(
      "The number of a main key must be from 1 to 65535.",
    );
  }
});

test("a file with an impossible key number is not a wrapped key", () => {
  // Such as a main key that was saved as text: its start must not be shown.
  for (const bytes of [
    new Uint8Array(64),
    new Uint8Array(64).fill(1),
    new TextEncoder().encode("0".repeat(64)),
    new TextEncoder().encode(newHex()),
  ]) {
    expect(() => mainKeyNumber(bytes)).toThrow("This is not a wrapped key.");
  }
});

test("a file and a key are each tied to a purpose of their own", async () => {
  const encrypt = vi.spyOn(crypto.subtle, "encrypt");
  const wrapKey = vi.spyOn(crypto.subtle, "wrapKey");
  await seal(file, place, await newMainKey(5));
  const bound = [encrypt.mock.calls[0]?.[0], wrapKey.mock.calls[0]?.[3]].map(
    (gcm) =>
      JSON.parse(
        Buffer.from(
          (gcm as AesGcmParams).additionalData as Uint8Array,
        ).toString(),
      ),
  );
  const details = ["person-ab", "c-record", 1, "2024-03", "full"];
  expect(bound).toEqual([
    ["tidwellwelding.com/w9/file/v2", ...details],
    ["tidwellwelding.com/w9/file-key/v1", ...details, 5],
  ]);
});

test("a main key can't be read back out", async () => {
  expect((await newMainKey(1)).key.extractable).toBe(false);
});

test("a refusal carries nothing but its one sentence", async () => {
  const mainKey = await newMainKey(1);
  const { sealedFile, wrappedKey } = await seal(file, place, mainKey);
  const errors = await Promise.all([
    unseal(changed(sealedFile, 20), wrappedKey, place, [mainKey]).catch(
      (e) => e,
    ),
    unseal(sealedFile, changed(wrappedKey, 20), place, [mainKey]).catch(
      (e) => e,
    ),
    unseal(sealedFile, wrappedKey, { ...place, person: "" }, []).catch(
      (e) => e,
    ),
  ]);
  for (const error of errors) {
    expect(error.message).toBe(REFUSED);
    expect(error.cause).toBeUndefined();
    expect(Object.keys(error)).toEqual([]);
  }
});
