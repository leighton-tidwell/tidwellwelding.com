import { type Point, sizeOf } from "./drawn-shapes";
import { must } from "./pdf-reader";

/** One of a font's tables that say which drawing belongs to a letter. */
export type LetterTable = {
  kind: "symbols" | "windows" | "mac" | "other";
  /** The number of the drawing, 0 for none. */
  find: (code: number) => number;
};

const STARTS = ["\0\x01\0\0", "true"];
/** Other ways to draw letters. A font may only have the plain one (`glyf`). */
const OTHER_DRAWINGS = "CFF ,CFF2,SVG ,COLR,CBDT,sbix,bdat,gvar,fvar".split(
  ",",
);
/** The kinds of table that a letter can have, by who made the kind and its number. */
const KINDS = new Map<string, LetterTable["kind"]>([
  ["3 0", "symbols"],
  ["3 1", "windows"],
  ["3 10", "other"],
  ["1 0", "mac"],
]);
/** How far a letter may be from where its font says it starts, as a part of its
 * size. Real fonts have it in the same place, or nearly. Some italic signs
 * are farther. */
const MOST_AWAY = 2 / 25;
/** The highest number for a place in a letter. */
const MOST_PLACE = 32_767;
/** Parts in parts of a letter: real fonts have one or two levels. */
const MOST_LEVELS = 8;
/** Tables that give letters their drawings. Real fonts have up to about ten. */
const MOST_LETTER_TABLES = 32;
/** Tables with programs that fit letters to a screen, and the numbers for them. */
const PROGRAMS = ["fpgm", "prep", "cvt "];
/** For reading the directory entry, letter or group of letters. */
const COST = 20;

/** Reads a TrueType font as far as it is needed to draw letters. Throws at
 * anything that is missing, cut off or out of order. */
export class FontFile {
  private readonly tables = new Map<string, { at: number; end: number }>();
  private readonly fine = new Set<number>();
  private readonly isLong: boolean;
  private readonly glyphs: number;
  /** How many numbers make the size of a letter. */
  private readonly unit: number;
  /** How many letters have a width of their own. */
  private readonly widths: number;

  constructor(
    private readonly data: string,
    private readonly spend: (cost: number) => void,
  ) {
    must(STARTS.some((start) => data.startsWith(start)));
    const count = this.two(4);
    spend(count * COST);
    for (let i = 0, from = 12; i < count; i++, from += 16) {
      const [name, at] = [data.slice(from, from + 4), this.four(from + 8)];
      const end = at + this.four(from + 12);
      must(!this.tables.has(name) && end <= data.length);
      this.tables.set(name, { at, end });
    }
    must(!OTHER_DRAWINGS.some((name) => this.tables.has(name)));
    const head = this.table("head", 54);
    this.unit = this.two(head + 18);
    must(this.four(head + 12) === 0x5f0f3cf5);
    must(this.unit >= 16 && this.unit <= 16_384);
    must(this.two(head + 50) <= 1);
    this.isLong = this.two(head + 50) === 1;
    const most = this.table("maxp", 6);
    this.glyphs = this.two(most + 4);
    must(this.four(most) === 0x10000 && this.glyphs > 0);
    this.widths = this.two(this.table("hhea", 36) + 34);
    must(this.widths > 0 && this.widths <= this.glyphs);
    this.table("hmtx", 2 * (this.glyphs + this.widths));
    this.table("loca", (this.glyphs + 1) * (this.isLong ? 4 : 2));
    spend(this.glyphs);
    for (let i = 0; i < this.glyphs; i++) this.place(i);
  }

  /** Whether a letter is there and draws nothing. Throws if it can't be drawn. */
  isBlank(glyph: number, level = 0): boolean {
    must(glyph < this.glyphs && level < MOST_LEVELS);
    const { at, end } = this.place(glyph);
    if (at === end) return true;
    if (this.fine.has(glyph)) return false;
    this.spend(COST + end - at);
    const before = Math.min(glyph, this.widths);
    const start = this.table("hmtx", 0) + 2 * (before + glyph);
    const own = this.signed(start + (glyph < this.widths ? 2 : 0));
    must(Math.abs(own - this.signed(at + 2)) <= this.unit * MOST_AWAY);
    const lines = this.signed(at);
    must(lines >= -1);
    const from = at + 10;
    const last =
      lines < 0 ? this.parts(from, end, level) : this.points(from, lines, end);
    must(last <= end);
    this.fine.add(glyph);
    return false;
  }

  /** Where the font's programs are: in tables of their own, and after the lines or
   * parts of each letter, with their length first. */
  *programs(): Generator<{ at: number; end: number }> {
    for (const name of PROGRAMS) {
      const table = this.tables.get(name);
      if (table) yield table;
    }
    for (let i = 0; i < this.glyphs; i++) {
      const { at, end } = this.place(i);
      if (at === end) continue;
      const lines = this.signed(at);
      const made = lines < 0 ? this.partsIn(at + 10, end) : undefined;
      const from = made?.end ?? at + 10 + 2 * lines;
      // A letter made of others has a program only if one of its parts says so.
      const has = made ? made.parts.some(({ how }) => how & 256) : from < end;
      if (!has) continue;
      const last = from + 2 + this.two(from);
      must(last <= end, "font");
      yield { at: from + 2, end: last };
    }
  }

  /** All tables that give a letter its drawing. */
  letterTables(): LetterTable[] {
    const start = this.table("cmap", 4);
    const count = this.two(start + 2);
    must(count <= MOST_LETTER_TABLES);
    const tables: LetterTable[] = [];
    for (let i = 0; i < count; i++) {
      const [owner, kind] = [0, 2].map((more) =>
        this.two(start + 4 + 8 * i + more),
      );
      if (owner === 0 && kind === 5) continue; // Only other shapes of a letter.
      const find = this.finder(start + this.four(start + 8 + 8 * i));
      const known = KINDS.get(`${owner} ${kind}`);
      must(known || owner === 0);
      tables.push({ kind: known ?? "other", find });
    }
    return tables;
  }

  private byte(at: number): number {
    must(at < this.data.length);
    return this.data.charCodeAt(at);
  }
  private two(at: number): number {
    return this.byte(at) * 256 + this.byte(at + 1);
  }
  private signed(at: number): number {
    return (this.two(at) << 16) >> 16;
  }
  private four(at: number): number {
    return this.two(at) * 65_536 + this.two(at + 2);
  }

  private table(name: string, size: number): number {
    const { at, end } = this.tables.get(name) ?? { at: 0, end: 0 };
    must(end - at >= size);
    return at;
  }

  /** Where the drawing of a letter is. */
  private place(glyph: number) {
    const [list, all] = [this.table("loca", 0), this.tables.get("glyf")];
    must(all);
    const [from = 0, to = 0] = [glyph, glyph + 1].map((i) =>
      this.isLong ? this.four(list + 4 * i) : 2 * this.two(list + 2 * i),
    );
    must(from <= to && all.at + to <= all.end);
    return { at: all.at + from, end: all.at + to };
  }

  /** A drawing of lines: gives where it ends. */
  private points(from: number, lines: number, end: number): number {
    let points = 0;
    const ends: number[] = [];
    for (let i = 0; i < lines; i++) {
      const next = this.two(from + 2 * i) + 1;
      must(next > points);
      points = next;
      ends.push(next);
    }
    let at = from + 2 * lines;
    if (lines > 0) at += 2 + this.two(at);
    const hows: number[] = []; // How each point is written.
    this.spend(points);
    while (hows.length < points) {
      must(at < end);
      const how = this.byte(at++);
      const times = how & 8 ? this.byte(at++) + 1 : 1;
      must(!(how & 8) || times > 1);
      for (let i = 0; i < times; i++) hows.push(how);
    }
    must(hows.length === points);
    const [across = [], up = []] = [
      [2, 16],
      [4, 32],
    ].map(([isSmall = 0, isMore = 0]) => {
      let place = 0;
      return hows.map((how) => {
        if (how & isSmall) place += (how & isMore ? 1 : -1) * this.byte(at++);
        else if (!(how & isMore)) {
          place += this.signed(at);
          at += 2;
        }
        must(Math.abs(place) <= MOST_PLACE);
        return place;
      });
    });
    const all = across.map((x, i): Point => [x, up[i] ?? 0]);
    for (const [i, last] of ends.entries()) {
      // One line, there and back, is no shape. A single point is fine.
      const { length, thick } = sizeOf(all.slice(ends[i - 1] ?? 0, last));
      must(length === 0 || thick > 0);
    }
    return at;
  }

  /** A letter made of other letters: gives where the list of those ends. */
  private parts(from: number, end: number, level: number): number {
    const made = this.partsIn(from, end);
    for (const { how, glyph } of made.parts) {
      // Only moved by numbers, which no size changes.
      must(how & 2 && !(how & 0x800));
      this.isBlank(glyph, level + 1);
    }
    return made.end;
  }

  private partsIn(from: number, end: number) {
    const parts: { how: number; glyph: number }[] = [];
    for (let at = from; ; ) {
      must(at < end);
      const how = this.two(at);
      must(!(how & 0x2000));
      must([0, 8, 64, 128].includes(how & (8 | 64 | 128)));
      parts.push({ how, glyph: this.two(at + 2) });
      at += how & 1 ? 8 : 6;
      if (how & 8) at += 2;
      else if (how & 64) at += 4;
      else if (how & 128) at += 8;
      if (!(how & 32)) return { parts, end: at };
    }
  }

  private finder(at: number): LetterTable["find"] {
    const format = this.two(at);
    /** The length that a list gives for itself is the one that it needs. */
    const isWhole = (length: number, needed: number) => {
      const end = this.tables.get("cmap")?.end ?? 0;
      must(length === needed && at + length <= end);
    };
    if (format === 0) {
      isWhole(this.two(at + 2), 262);
      return (code) => (code < 256 ? this.byte(at + 6 + code) : 0);
    }
    if (format === 6) {
      const [first, count] = [this.two(at + 6), this.two(at + 8)];
      isWhole(this.two(at + 2), 10 + 2 * count);
      return (code) =>
        code >= first && code < first + count
          ? this.two(at + 10 + 2 * (code - first))
          : 0;
    }
    must(format === 4 || format === 12);
    const isWide = format === 12; // Else the numbers are in lists of their own.
    const count = isWide ? this.four(at + 12) : this.two(at + 6) / 2;
    must(Number.isInteger(count));
    if (isWide) isWhole(this.four(at + 4), 16 + 12 * count);
    this.spend(count * COST);
    const ends = at + 14;
    const starts = ends + 2 + 2 * count;
    const group = (i: number) =>
      isWide
        ? [this.four(at + 16 + 12 * i), this.four(at + 20 + 12 * i)]
        : [this.two(starts + 2 * i), this.two(ends + 2 * i)];
    for (let i = 0, before = -1; i < count; i++) {
      const [from = 0, to = 0] = group(i);
      must(from <= to && from > before);
      before = to;
    }
    return (code) => {
      let [low, high] = [0, count];
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((group(middle)[1] ?? 0) < code) low = middle + 1;
        else high = middle;
      }
      const [from = 0] = low < count ? group(low) : [code + 1];
      if (code < from) return 0;
      if (isWide) return code - from + this.four(at + 24 + 12 * low);
      const more = this.two(starts + 2 * (count + low));
      const list = starts + 2 * (2 * count + low);
      const away = this.two(list);
      const own = away ? this.two(list + away + 2 * (code - from)) : code;
      return away && own === 0 ? 0 : (own + more) % 65_536;
    };
  }
}

/** The same font with zeros in place of its programs, so that each letter is drawn
 * from its lines alone. Nothing moves and no size changes. */
export function withoutPrograms(
  data: string,
  spend: (cost: number) => void,
): string {
  const emptied = (font: string) => {
    const bytes = Buffer.from(font, "latin1");
    for (const { at, end } of new FontFile(font, spend).programs()) {
      bytes.fill(0, at, end);
    }
    return bytes.toString("latin1");
  };
  const plain = emptied(data);
  must(emptied(plain) === plain, "font"); // The programs were in no other one's way.
  return plain;
}
