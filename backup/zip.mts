/** Reads and writes a ZIP in memory, so that nothing has to be unpacked on a disk. */
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

const END = 0x06054b50;
const END_64 = 0x06064b50;
const LOCATOR_64 = 0x07064b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;
/** The value of a 32-bit field that is too small: see the ZIP64 field. */
const IN_64 = 0xffffffff;

/** Every file in it by name. Any damage is an error, never fewer files. */
export function readZip(zip: Buffer): Map<string, Buffer> {
  const end = zip.lastIndexOf(signature(END));
  // The last field is the length of a comment, and the comment ends the ZIP.
  if (end < 0 || end + 22 + zip.readUInt16LE(end + 20) !== zip.length) {
    throw new Error("not a whole ZIP");
  }
  let count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (end >= 20 && zip.readUInt32LE(end - 20) === LOCATOR_64) {
    const end64 = Number(zip.readBigUInt64LE(end - 12));
    expect(zip, end64, END_64);
    count = Number(zip.readBigUInt64LE(end64 + 32));
    at = Number(zip.readBigUInt64LE(end64 + 48));
  }

  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(zip, at, ENTRY);
    const method = zip.readUInt16LE(at + 10);
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
    const extraEnd = nameEnd + zip.readUInt16LE(at + 30);
    const name = zip.toString("utf8", at + 46, nameEnd);
    const wide = wideNumbers(zip.subarray(nameEnd, extraEnd));
    // In this order, and only the ones that didn't fit.
    const [size, packedSize, start] = [24, 20, 42].map((field) => {
      const value = zip.readUInt32LE(at + field);
      return value === IN_64 ? (wide.shift() ?? Number.NaN) : value;
    }) as [number, number, number];

    expect(zip, start, LOCAL);
    const from =
      start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
    const packed = zip.subarray(from, from + packedSize);
    if (method !== 0 && method !== 8) throw new Error("unknown packing");
    const limit = { maxOutputLength: Math.max(size, 1) }; // 0 isn't allowed.
    const file = method === 0 ? packed : inflateRawSync(packed, limit);
    if (file.length !== size || crc32(file) !== zip.readUInt32LE(at + 16)) {
      throw new Error("a damaged file in the ZIP");
    }
    if (files.has(name)) throw new Error("the same name twice in the ZIP");
    files.set(name, file);
    at = extraEnd + zip.readUInt16LE(at + 32);
  }
  return files;
}

function signature(number: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(number);
  return bytes;
}

function expect(zip: Buffer, at: number, number: number): void {
  if (zip.readUInt32LE(at) !== number) throw new Error("a damaged ZIP");
}

/** The numbers in the ZIP64 field, which has number 1. */
function wideNumbers(extra: Buffer): number[] {
  for (let at = 0; at + 4 <= extra.length; ) {
    const length = extra.readUInt16LE(at + 2);
    if (extra.readUInt16LE(at) === 1) {
      return Array.from({ length: Math.floor(length / 8) }, (_, i) =>
        Number(extra.readBigUInt64LE(at + 4 + i * 8)),
      );
    }
    at += 4 + length;
  }
  return [];
}

/** A ZIP with these files, for Convex's import. `readZip` reads it back. */
export function writeZip(files: Map<string, Buffer>): Buffer {
  const parts: Buffer[] = [];
  const entries: Buffer[] = [];
  let at = 0;
  for (const [name, file] of files) {
    const packed = deflateRawSync(file);
    const text = Buffer.from(name, "utf8");
    // The same 26 bytes stand before each file and in the list at the end.
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0); // Version 2.0 can unpack it.
    about.writeUInt16LE(0x0800, 2); // Names are UTF-8.
    about.writeUInt16LE(8, 4);
    about.writeUInt16LE(0x21, 8); // January 1, 1980: ZIP has no "no date".
    about.writeUInt32LE(crc32(file), 10);
    about.writeUInt32LE(packed.length, 14);
    about.writeUInt32LE(file.length, 18);
    about.writeUInt16LE(text.length, 22);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(at, 10);
    const version = Buffer.from([20, 0]);
    entries.push(signature(ENTRY), version, about, rest, text);
    const local = [signature(LOCAL), about, text, packed];
    parts.push(...local);
    at += local.reduce((sum, part) => sum + part.length, 0);
  }
  const list = Buffer.concat(entries);
  // The ZIP64 end, which Convex writes too: the older one counts to 65,535.
  const end64 = Buffer.alloc(52);
  end64.writeBigUInt64LE(BigInt(44), 0); // The bytes after this field.
  end64.writeUInt16LE(45, 8); // Version 4.5 knows ZIP64.
  end64.writeUInt16LE(45, 10);
  end64.writeBigUInt64LE(BigInt(files.size), 20);
  end64.writeBigUInt64LE(BigInt(files.size), 28);
  end64.writeBigUInt64LE(BigInt(list.length), 36);
  end64.writeBigUInt64LE(BigInt(at), 44);
  const locator = Buffer.alloc(16);
  locator.writeBigUInt64LE(BigInt(at + list.length), 4);
  locator.writeUInt32LE(1, 12); // One disk.
  const end = Buffer.alloc(18);
  end.writeUInt16LE(Math.min(files.size, 0xffff), 4);
  end.writeUInt16LE(Math.min(files.size, 0xffff), 6);
  end.writeUInt32LE(list.length, 8);
  end.writeUInt32LE(at, 12);
  const ends = [signature(END_64), end64, signature(LOCATOR_64), locator];
  return Buffer.concat([...parts, list, ...ends, signature(END), end]);
}
