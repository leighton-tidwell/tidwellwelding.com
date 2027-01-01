import {
  type Dict,
  dictOf,
  must,
  once,
  type PdfReader,
  Stream,
  spelled,
  type Value,
  whole,
} from "./pdf-reader";

/** A picture's dots: 11 by 17 inches at 600 to the inch stays under this. */
const MAX_DOTS = 70_000_000;
/** How many numbers make one color. A pattern has none of its own. */
const COLORS = new Map([
  ["/Pattern", 0],
  ["/DeviceGray", 1],
  ["/DeviceRGB", 3],
  ["/DeviceCMYK", 4],
]);
/** How many parts the list has that describes a color, for each kind. */
const PARTS = new Map([
  ["/Pattern", [1, 2]],
  ["/ICCBased", [2]],
  ["/Indexed", [4]],
  ["/Separation", [4]],
  ["/DeviceN", [4, 5]],
]);
/** The colors that a profile says it is for, and how many numbers they have. */
const PROFILES = new Map([
  ["GRAY", 1],
  ["RGB ", 3],
  ["CMYK", 4],
]);
/** The colors that a group may be drawn in, or that may stand in place of plain ones. */
const GROUPS = /^\/(?:Device(?:Gray|RGB|CMYK)|ICCBased)$/;
/** What a state makes black with, and takes the other colors away with. */
const CURVES = ["/BG", "/BG2", "/UCR", "/UCR2"];

/** Whether each number is higher than the one before it. */
const isRising = (list: number[]) =>
  list.every((one, i) => i === 0 || one > (list[i - 1] ?? one));

/** Checks the settings of one part against each other: counts, kinds and order. */
export class FitsTogether {
  private readonly known = new Map<string, number[]>();

  constructor(private readonly pdf: PdfReader) {}

  check(part: Dict) {
    const at = (key: string) => this.pdf.resolve(part.get(key));
    must(Number(at("/Colors") ?? 1) > 0);
    const soft = at("/SMask");
    if (at("/Subtype") === "/Image") this.picture(part, soft);
    else must(!(soft instanceof Stream));
    if (part.has("/ShadingType")) this.shading(part);
    for (const key of CURVES) {
      if (typeof (at(key) ?? "") !== "string") this.turns(part.get(key), 1, 1);
    }
    if (part.has("/Widths")) {
      const last = Number(at("/LastChar")) + 1;
      this.count(part, "/Widths", last - Number(at("/FirstChar")));
    }
  }

  /** How many numbers make one color here. */
  colors(value: Value | undefined): number {
    const [count = 0] = once(this.known, "colors", value, () => {
      const space = this.pdf.resolve(value);
      const parts = [space].flat();
      const [family, a, b, c] = parts;
      const kind = String(family);
      must((PARTS.get(kind) ?? [1]).includes(parts.length));
      if (kind === "/ICCBased") return this.profile(a);
      const own = this.pdf.resolve(a);
      const plain = COLORS.get(kind);
      if (plain !== undefined) {
        must(kind !== "/Pattern" || !a || this.colors(a) > 0);
        return [plain];
      }
      if (kind === "/Indexed") {
        const last = whole(this.pdf.resolve(b));
        must(last <= 255 && this.length(c) >= (last + 1) * this.base(a));
        return [1];
      }
      const names = kind === "/DeviceN" ? own : [own ?? ""];
      must(kind === "/Separation" || kind === "/DeviceN");
      must(Array.isArray(names));
      const inks = names.map((name) => spelled(this.pdf.resolve(name), /^\//));
      must(inks.some((ink) => ink !== "/None"));
      this.turns(c, names.length, this.base(b));
      return [names.length];
    });
    return count;
  }

  /** The last number of a list of colors. Nothing for other colors. */
  last(value: Value | undefined): number | undefined {
    const [family, , last] = [this.pdf.resolve(value)].flat();
    return family === "/Indexed" ? whole(this.pdf.resolve(last)) : undefined;
  }

  /** The same for colors that others are made from. */
  private base(value: Value | undefined): number {
    const count = this.colors(value);
    must(count > 0 && this.family(value) !== "/Indexed");
    return count;
  }

  /** The plain colors with as many numbers as these. */
  plainName(value: Value): string {
    const count = this.colors(value);
    const name = [...COLORS].find(([, numbers]) => numbers === count)?.[0];
    must(name && count > 0);
    return name;
  }

  /** Colors in place of plain ones are plain too or have a profile, and as many
   * numbers as those. */
  inPlace(value: Value | undefined, count: number) {
    spelled(this.family(value), GROUPS);
    must(this.base(value) === count);
  }

  /** How many numbers make one color of a group. Only some kinds may be used. */
  group(group: Dict): number {
    spelled(this.family(group.get("/CS")), GROUPS);
    return this.colors(group.get("/CS"));
  }

  private family(value: Value | undefined): string {
    return String([this.pdf.resolve(value)].flat()[0]);
  }

  /** How many characters a table has, as a text or a stream. */
  private length(value: Value | undefined): number {
    const table = this.pdf.resolve(value);
    if (table instanceof Stream) return this.pdf.unpack(table).length;
    const text = spelled(table, /^[(<]/);
    if (text.startsWith("<")) {
      return Math.ceil(text.replace(/[^\dA-Fa-f]/g, "").length / 2);
    }
    must(!text.includes("\r"));
    // A backslash and what follows is one character, or none at a line's end.
    return text
      .slice(1, -1)
      .replace(/\\(?:[0-7]{1,3}|[\s\S])/g, (part) =>
        part === "\\\n" ? "" : "x",
      ).length;
  }

  private shading(part: Dict) {
    const n = this.base(part.get("/ColorSpace"));
    const how = part.get("/Function");
    this.count(part, "/Background", n);
    this.ranges(part, "/Domain");
    if (part.has("/BitsPerCoordinate")) {
      this.count(part, "/Decode", 4 + 2 * (how ? 1 : n));
    }
    const from = this.pdf.resolve(part.get("/ShadingType")) === "1" ? 2 : 1;
    const each = this.pdf.resolve(how);
    if (!Array.isArray(each)) {
      if (how) this.turns(how, from, n);
      return;
    }
    must(each.length === n);
    for (const one of each) this.turns(one, from, 1);
  }

  /** The function takes so many numbers and gives so many. */
  private turns(value: Value | undefined, from: number, to: number) {
    must(this.sizes(value).join() === `${from},${to}`);
  }

  private sizes(value: Value | undefined): number[] {
    return once(this.known, "function", value, () => {
      const one = this.pdf.resolve(value);
      const how = one instanceof Stream ? one.dict : dictOf(one);
      const count = (key: string) => this.numbers(how, key)?.length;
      const type = this.pdf.resolve(how.get("/FunctionType"));
      const from = (count("/Domain") ?? 0) / 2;
      let to = (count("/Range") ?? 0) / 2;
      if (type === "2") {
        to = count("/C0") ?? 1;
        must((count("/C1") ?? 1) === to);
      } else if (type === "3") {
        const parts = this.pdf.resolve(how.get("/Functions"));
        must(Array.isArray(parts));
        const all = parts.map((part) => this.sizes(part));
        to = all[0]?.[1] ?? 0;
        must(all.every((one) => one.join() === `1,${to}`));
        this.count(how, "/Bounds", parts.length - 1);
        this.count(how, "/Encode", 2 * parts.length);
        const [low = 0, high = 0] = this.numbers(how, "/Domain") ?? [];
        const bounds = this.numbers(how, "/Bounds") ?? [];
        must(isRising([low, ...bounds, high]));
      } else must(type === "0" && one instanceof Stream);
      this.count(how, "/Range", 2 * to);
      // A table takes one number. The limits of the others change nothing.
      if (type === "0") must(from === 1);
      else this.plain(how, "/Range");
      if (type === "2") this.plain(how, "/Domain");
      this.ranges(how, "/Domain");
      this.ranges(how, "/Range");
      if (type === "0" && one instanceof Stream) {
        this.count(how, "/Size", from);
        this.count(how, "/Encode", 2 * from);
        this.count(how, "/Decode", 2 * to);
        const each = to * Number(this.pdf.resolve(how.get("/BitsPerSample")));
        const size = this.numbers(how, "/Size") ?? [];
        const bits = size.reduce((all, steps) => all * steps, each);
        must(bits > 0 && this.pdf.unpack(one).length * 8 >= bits);
      }
      return [from, to];
    });
  }

  private profile(value: Value | undefined): number[] {
    return once(this.known, "profile", value, () => {
      const profile = this.pdf.resolve(value);
      must(profile instanceof Stream);
      const n = whole(this.pdf.resolve(profile.dict.get("/N")));
      const other = profile.dict.get("/Alternate");
      must(!other || this.colors(other) === n);
      must(PROFILES.get(this.pdf.unpack(profile).slice(16, 20)) === n);
      this.count(profile.dict, "/Range", 2 * n);
      this.plain(profile.dict, "/Range");
      return [n];
    });
  }

  private picture(part: Dict, soft: Value | undefined) {
    const at = (key: string) => this.pdf.resolve(part.get(key));
    must(Number(at("/Width")) * Number(at("/Height")) <= MAX_DOTS);
    const isMask = at("/ImageMask") === "true";
    const space = part.get("/ColorSpace");
    const isJpx = [at("/Filter")].flat().includes("/JPXDecode");
    must(!isMask || !(isJpx || space));
    const n = space ? this.colors(space) : 1;
    must(n > 0);
    if (isMask || space) this.count(part, "/Decode", 2 * n);
    const decode = this.numbers(part, "/Decode") ?? [];
    must(decode.every((to, i) => i % 2 === 0 || to !== decode[i - 1]));
    must(!isMask || /^(0,1|1,0)?$/.test(decode.join()));
    const family = space ? this.family(space) : "";
    const bits = Number(at("/BitsPerComponent") ?? 16);
    const top = family === "/Indexed" ? 2 ** bits - 1 : 1;
    must(decode.every((color) => color >= 0 && color <= top));
    const mask = at("/Mask");
    must(!isMask || !(mask || soft));
    if (mask instanceof Stream) {
      must(mask.dict.get("/Subtype") === "/Image");
      must(this.pdf.resolve(mask.dict.get("/ImageMask")) === "true");
    } else {
      must(this.numbers(part, "/Mask")?.every((one) => one < 2 ** bits) ?? 1);
      if (space) this.count(part, "/Mask", 2 * n);
    }
    must(!(soft instanceof Map));
    if (soft instanceof Stream) {
      const gray = this.pdf.resolve(soft.dict.get("/ColorSpace"));
      must(soft.dict.get("/Subtype") === "/Image" && gray === "/DeviceGray");
      must(!soft.dict.has("/Mask") && !soft.dict.has("/SMask"));
      must(space || !soft.dict.has("/Matte"));
      this.count(soft.dict, "/Matte", n);
    }
  }

  /** The form of a mask needs a group. A mask by how light it is also needs the
   * group's colors. */
  softMask(mask: Dict, form: Dict) {
    const group = dictOf(this.pdf.resolve(form.get("/Group")));
    if (this.pdf.resolve(mask.get("/S")) === "/Alpha") return;
    this.count(mask, "/BC", this.group(group));
  }

  private numbers(part: Dict, key: string): number[] | undefined {
    const list = this.pdf.resolve(part.get(key));
    if (list === undefined) return undefined;
    must(Array.isArray(list));
    return list.map((one) => Number(this.pdf.resolve(one)));
  }

  /** Each range goes from a lower number to a higher one. */
  private ranges(part: Dict, key: string) {
    const list = this.numbers(part, key) ?? [];
    must(list.every((_, i) => i % 2 > 0 || isRising(list.slice(i, i + 2))));
  }

  /** Each range goes from 0 to 1. */
  private plain(part: Dict, key: string) {
    const list = this.numbers(part, key) ?? [];
    must(list.every((one, i) => one === i % 2));
  }

  private count(part: Dict, key: string, count: number) {
    must((this.numbers(part, key)?.length ?? count) === count);
  }
}
