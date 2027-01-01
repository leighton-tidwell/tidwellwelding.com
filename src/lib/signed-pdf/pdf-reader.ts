import { inflateSync } from "node:zlib";
import type { UploadProblem } from "./upload-problems";

export class Ref {
  constructor(
    readonly n: number,
    readonly generation: number,
  ) {}
}
export type Dict = Map<string, Value>;
export class Stream {
  constructor(
    readonly dict: Dict,
    /** As the file holds it, a character a byte. */
    readonly data: string,
  ) {}
}
/** A number, a text and the like stay as the file spells them. */
export type Value = string | Ref | Stream | Dict | Value[];

type Cursor = { text: string; at: number };
type Row =
  | { at: number; generation: number }
  | { group: number; index: number; generation: 0 }
  | "free";

/** What reading one file may cost, about a character each, however often its
 * parts point at each other. */
const WORK = 32_000_000;
const COST_OF_VALUE = 200;
const COST_OF_STEP = 10;
/** How many different names one file may use, and how long each may be. */
const MAX_NAMES = 5000;
const MAX_NAME = 128;
/** And how long all of them may be together: pdf-lib never forgets a name. */
const MAX_LETTERS = 64_000;
const MAX_DEPTH = 50;
/** How long one text may be, as the file spells it. */
const MAX_TEXT = 64 * 1024;

// PDF's white space is these six, and a word ends at one of them or a bracket.
const S = "[\\x00\\t\\n\\f\\r ]";
const WORD_END = "(?![^\\x00\\t\\n\\f\\r ()<>[\\]{}/%])";
const GAP = new RegExp(`(?:${S}+|%[^\\r\\n]*)*`, "y");
// Few blanks: a try that fails costs little, so it may not read much either.
const REFERENCE = new RegExp(
  `(\\d{1,9})${S}{1,20}(\\d{1,5})${S}{1,20}R${WORD_END}`,
  "y",
);
const HEADER = new RegExp(`(\\d{1,9})${S}+(\\d{1,5})${S}+obj${WORD_END}`, "y");
const NAME = /\/[^\0\t\n\f\r ()<>[\]{}/%]{0,400}(?![^\0\t\n\f\r ()<>[\]{}/%])/y;
const ATOM = new RegExp(
  `(?:[+-]?(?:\\d{1,20}(?:\\.\\d{0,40})?|\\.\\d{1,40})|true|false|null)${WORD_END}|<[\\dA-Fa-f\\x00\\t\\n\\f\\r ]*>`,
  "y",
);
const END = new RegExp(`startxref${S}+(\\d{1,10})${S}+%%EOF${S}*$`);

/** Why a file can't be read, if that is a reason somebody can do something about. */
export class UnreadablePdf extends Error {
  constructor(readonly problem: UploadProblem) {
    super("Not a PDF this can read");
  }
}

/** Everything that isn't as it should be ends here. */
export function must(
  ok: unknown,
  problem: UploadProblem = "unreadable",
): asserts ok {
  if (!ok) throw new UnreadablePdf(problem);
}

/** A single value, spelled as it should be. A list or an object never is. */
export function spelled(value: Value | undefined, how: RegExp): string {
  must(typeof value === "string" && how.test(value));
  return value;
}

export function whole(value: Value | undefined): number {
  return Number(spelled(value, /^\d{1,10}$/));
}

/** Reads a part once: a part with a number can be used on every page. */
export function once<T>(
  known: Map<string, T>,
  how: string,
  value: Value | undefined,
  read: () => T,
): T {
  if (!(value instanceof Ref)) return read();
  const id = `${how} ${value.n} ${value.generation}`;
  const found = known.get(id) ?? read();
  known.set(id, found);
  return found;
}

export function dictOf(value: Value | undefined): Dict {
  must(value instanceof Map);
  return value;
}

/** Two spellings of one name come out as one. */
export function plainName(raw: string): string {
  must(!raw.includes("#00"));
  return raw
    .replace(/#([\dA-Fa-f]{2})/g, (_, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .slice(1)
    .replace(
      /[^!-~]|[#()<>[\]{}/%]/g,
      (char) =>
        `#${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
    )
    .replace(/^/, "/");
}

/**
 * Reads a PDF by its own index and by nothing else: an object is what stands,
 * whole, at the place the newest index gives for it. Throws at anything else.
 */
export class PdfReader {
  readonly root: Ref;
  private letters = 0;
  private readonly names = new Set<string>();
  private readonly rows = new Map<number, Row>();
  private readonly groups = new Map<
    number,
    { text: string; first: number; pairs: number[] }
  >();

  constructor(
    private readonly file: string,
    private left = WORK,
  ) {
    this.root = this.readIndex();
  }

  resolve(value: Value | undefined): Value | undefined {
    return value instanceof Ref ? this.read(value) : value;
  }

  read({ n, generation }: Ref): Value {
    const row = this.rows.get(n);
    must(row && row !== "free" && row.generation === generation);
    const value =
      "at" in row
        ? this.objectAt(row.at, `${n} ${generation}`)
        : this.objectInGroup(n, row.group, row.index);
    must(!(value instanceof Ref));
    return value;
  }

  /** Whether each way of packing has its own settings, in the same place. */
  isPackedOneWay(dict: Dict): boolean {
    const [ways, how] = ["/Filter", "/DecodeParms"].map((key) =>
      this.resolve(dict.get(key)),
    );
    if (!ways || !how) return true;
    return Array.isArray(ways) && Array.isArray(how)
      ? ways.length === how.length
      : !Array.isArray(ways) && !Array.isArray(how);
  }

  /** What a stream holds once it is unpacked. */
  unpack({ dict, data }: Stream): string {
    must(this.isPackedOneWay(dict));
    const only = (key: string) => {
      const value = this.resolve(dict.get(key));
      must(!Array.isArray(value) || value.length === 1);
      return this.resolve(Array.isArray(value) ? value[0] : value);
    };
    const filter = only("/Filter");
    const settings = only("/DecodeParms") ?? "null";
    const how: Dict = settings === "null" ? new Map() : dictOf(settings);
    if (filter === undefined) return data;
    must(filter === "/FlateDecode");
    const unpacked = inflateSync(Buffer.from(data, "latin1"), {
      maxOutputLength: this.left,
    });
    this.spend(unpacked.length);
    const predictor = whole(how.get("/Predictor") ?? "1");
    if (predictor === 1) return unpacked.toString("latin1");
    // Each row starts with 0 (as it is) or 2 (the difference with the row above).
    const columns = whole(how.get("/Columns") ?? "1");
    const rows = unpacked.length / (columns + 1);
    must(predictor >= 10 && predictor <= 15);
    must(columns > 0 && Number.isInteger(rows));
    must(!how.has("/Colors") && !how.has("/BitsPerComponent"));
    const plain = Buffer.alloc(rows * columns);
    let isSum = false;
    for (let i = 0, from = 0; i < plain.length; i++) {
      if (i % columns === 0) {
        const kind = unpacked[from++];
        must(kind === 0 || kind === 2);
        isSum = kind === 2;
      }
      const above = isSum ? (plain[i - columns] ?? 0) : 0;
      plain[i] = (unpacked[from++] ?? 0) + above;
    }
    return plain.toString("latin1");
  }

  spend(cost: number) {
    this.left -= cost;
    must(this.left > 0);
  }

  private take(from: Cursor, pattern: RegExp) {
    pattern.lastIndex = from.at;
    const found = pattern.exec(from.text);
    this.spend(COST_OF_STEP + (found?.[0].length ?? 0));
    if (found) from.at = pattern.lastIndex;
    return found;
  }

  private value(from: Cursor, depth = 0): Value {
    must(depth < MAX_DEPTH);
    this.spend(COST_OF_VALUE);
    this.take(from, GAP);
    const reference = this.take(from, REFERENCE);
    if (reference) return new Ref(Number(reference[1]), Number(reference[2]));
    const name = this.take(from, NAME);
    if (name) {
      const plain = plainName(name[0]);
      if (!this.names.has(plain)) this.letters += plain.length;
      must(plain.length > 1 && plain.length <= MAX_NAME);
      must(this.letters <= MAX_LETTERS);
      must(this.names.add(plain).size <= MAX_NAMES);
      return plain;
    }
    const atom = this.take(from, ATOM);
    must((atom?.[0].length ?? 0) <= MAX_TEXT);
    if (atom) return atom[0];
    if (this.take(from, /\(/y)) return this.textFrom(from);
    const list: Value[] = [];
    const isDict = this.take(from, /<</y) !== null;
    must(isDict || this.take(from, /\[/y));
    this.take(from, GAP);
    while (!this.take(from, isDict ? />>/y : /\]/y)) {
      list.push(this.value(from, depth + 1));
      this.take(from, GAP);
    }
    return isDict ? this.dictFrom(list) : list;
  }

  private dictFrom(list: Value[]): Dict {
    const dict: Dict = new Map();
    must(list.length % 2 === 0);
    for (let i = 0; i < list.length; i += 2) {
      const [key, value] = [list[i], list[i + 1]];
      must(typeof key === "string" && key.startsWith("/") && value);
      must(!dict.has(key)); // Each key once.
      dict.set(key, value);
    }
    for (const [key, value] of dict) if (value === "null") dict.delete(key);
    return dict;
  }

  private textFrom(from: Cursor): string {
    const start = from.at - 1;
    for (let open = 1; open > 0; ) {
      const part = this.take(from, /[^()\\]+|\\[\s\S]|[()]/y)?.[0];
      must(part && from.at - start <= MAX_TEXT);
      if (part === "(") open += 1;
      if (part === ")") open -= 1;
    }
    return from.text.slice(start, from.at);
  }

  private objectAt(at: number, expected?: string): Value {
    const from = { text: this.file, at };
    must(/[\0\t\n\f\r ]/.test(this.file.charAt(at - 1))); // Not mid-number.
    const header = this.take(from, HEADER);
    must(header);
    must(!expected || `${Number(header[1])} ${Number(header[2])}` === expected);
    let value = this.value(from);
    this.take(from, GAP);
    if (value instanceof Map && this.take(from, /stream\r?\n/y)) {
      const length = whole(this.resolve(value.get("/Length")));
      this.spend(length);
      const data = this.file.slice(from.at, from.at + length);
      from.at += length;
      must(this.take(from, /(?:\r\n|\r|\n)?endstream/y));
      this.take(from, GAP);
      value = new Stream(value, data);
    }
    must(this.take(from, /endobj/y));
    return value;
  }

  /** An object can be kept in a stream, packed together with others. */
  private objectInGroup(n: number, group: number, index: number): Value {
    let found = this.groups.get(group);
    if (!found) {
      const row = this.rows.get(group);
      must(row && row !== "free" && "at" in row);
      const stream = this.objectAt(row.at, `${group} 0`);
      must(stream instanceof Stream && stream.dict.get("/Type") === "/ObjStm");
      const text = this.unpack(stream);
      const first = whole(this.resolve(stream.dict.get("/First")));
      this.spend(first * COST_OF_STEP);
      const pairs = (text.slice(0, first).match(/\d+/g) ?? []).map(Number);
      must(pairs.length === 2 * whole(this.resolve(stream.dict.get("/N"))));
      found = { text, first, pairs };
      this.groups.set(group, found);
    }
    const { text, first, pairs } = found;
    const at = first + (pairs[2 * index + 1] ?? Number.NaN);
    must(pairs[2 * index] === n && at < text.length);
    return this.value({ text, at });
  }

  /** The newest part of the index comes first, and leads to the one before. */
  private readIndex(): Ref {
    const { file, rows } = this;
    must(file.startsWith("%PDF-"));
    const parts: Dict[] = [];
    const seen = new Set<number>();
    const isTable = (at: number) => file.startsWith("xref", at);
    const last = whole(END.exec(file.slice(-1024))?.[1]);
    for (let at: number | undefined = last; at !== undefined; ) {
      must(!seen.has(at) && seen.size < 100);
      must(isTable(at) === isTable(last)); // One kind for the whole file.
      seen.add(at);
      const added = new Map<number, Row>();
      const part: Dict = isTable(at)
        ? this.readTable(at, added)
        : this.readIndexStream(at, added);
      if (part.has("/XRefStm")) {
        const more = this.readIndexStream(whole(part.get("/XRefStm")), added);
        must(!more.has("/Prev") && !more.has("/Encrypt"));
      }
      for (const [n, row] of added) if (!rows.has(n)) rows.set(n, row);
      parts.push(part);
      const prev: Value | undefined = part.get("/Prev");
      at = prev === undefined ? undefined : whole(prev);
    }
    must(!parts.some((part) => part.has("/Encrypt")), "password");
    const size = whole(parts[0]?.get("/Size"));
    must(size <= file.length / 3); // No file can hold more objects than that.
    for (const n of rows.keys()) must(n < size);
    const root = parts[0]?.get("/Root");
    must(root instanceof Ref);
    return root;
  }

  private readTable(at: number, rows: Map<number, Row>): Dict {
    const from = { text: this.file, at: at + "xref".length };
    this.take(from, GAP);
    for (;;) {
      const head = this.take(from, /(\d{1,9}) (\d{1,9}) ?[\r\n]+/y);
      if (!head) break;
      for (let i = 0; i < Number(head[2]); i++) {
        const row = this.take(from, /(\d{10}) (\d{5}) ([nf])(?: \r| \n|\r\n)/y);
        const n = Number(head[1]) + i;
        must(row && !rows.has(n));
        const used = { at: Number(row[1]), generation: Number(row[2]) };
        rows.set(n, row[3] === "f" ? "free" : used);
      }
    }
    must(this.take(from, /trailer/y));
    return dictOf(this.value(from));
  }

  private readIndexStream(at: number, rows: Map<number, Row>): Dict {
    const stream = this.objectAt(at);
    must(stream instanceof Stream && stream.dict.get("/Type") === "/XRef");
    const widths = stream.dict.get("/W");
    must(Array.isArray(widths) && widths.length === 3);
    const ranges = stream.dict.get("/Index") ?? [
      "0",
      whole(stream.dict.get("/Size")).toString(),
    ];
    must(Array.isArray(ranges) && ranges.length % 2 === 0);
    const data = Buffer.from(this.unpack(stream), "latin1");
    let place = 0;
    const field = (width: number, missing: number) => {
      if (width === 0) return missing;
      let value = 0;
      for (const end = place + width; place < end; place++) {
        value = value * 256 + (data[place] ?? Number.NaN);
      }
      return value;
    };
    const [a, b, c] = widths.map(whole);
    must(a !== undefined && b && c !== undefined && a + b + c <= 20);
    for (let r = 0; r < ranges.length; r += 2) {
      const [first, count] = [whole(ranges[r]), whole(ranges[r + 1])];
      for (let n = first; n < first + count; n++) {
        this.spend(COST_OF_VALUE);
        must(place < data.length && !rows.has(n));
        const [kind, x, y] = [field(a, 1), field(b, 0), field(c, 0)];
        must(kind <= 2);
        if (kind === 0) rows.set(n, "free");
        if (kind === 1) rows.set(n, { at: x, generation: y });
        if (kind === 2) rows.set(n, { group: x, index: y, generation: 0 });
      }
    }
    must(place === data.length);
    return stream.dict;
  }
}
