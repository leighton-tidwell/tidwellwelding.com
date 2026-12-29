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
  ["/CalGray", 1],
  ["/DeviceRGB", 3],
  ["/CalRGB", 3],
  ["/Lab", 3],
  ["/DeviceCMYK", 4],
]);
const MEASURED = /^\/(?:Cal|Lab)/;
/** What a state or a mask changes its colors with. */
const CURVES = ["/TR", "/TR2", "/BG", "/BG2", "/UCR", "/UCR2"];

/** Checks the settings of one part against each other: counts and kinds. */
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
    for (const curve of CURVES.flatMap((key) => at(key) ?? [])) {
      if (typeof curve !== "string") this.turns(curve, 1, 1);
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
      const [family, a, b, c] = [space].flat();
      const kind = String(family);
      if (kind === "/ICCBased") return this.profile(a);
      const own = this.pdf.resolve(a);
      const plain = COLORS.get(kind);
      if (plain !== undefined) {
        if (MEASURED.test(kind)) {
          const [x = 0, y, z = 0] =
            this.numbers(dictOf(own), "/WhitePoint") ?? [];
          must(x > 0 && y === 1 && z > 0);
        }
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

  /** The same for colors that others are made from. */
  private base(value: Value | undefined): number {
    const count = this.colors(value);
    must(count > 0 && this.family(value) !== "/Indexed");
    return count;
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
    // A backslash and what follows is one character, or none at a line's end.
    return text
      .slice(1, -1)
      .replace(/\\(?:\r\n|\r|\n)|\\(?:[0-7]{1,3}|[\s\S])|\r\n/g, (part) =>
        /^\\[\r\n]/.test(part) ? "" : "x",
      ).length;
  }

  private shading(part: Dict) {
    const n = this.base(part.get("/ColorSpace"));
    const how = part.get("/Function");
    this.count(part, "/Background", n);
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
      } else must(one instanceof Stream);
      this.count(how, "/Range", 2 * to);
      if (type === "0") {
        this.count(how, "/Size", from);
        this.count(how, "/Encode", 2 * from);
        this.count(how, "/Decode", 2 * to);
      }
      return [from, to];
    });
  }

  private profile(value: Value | undefined): number[] {
    return once(this.known, "profile", value, () => {
      const profile = this.pdf.resolve(value);
      must(profile instanceof Stream);
      const n = Number(this.pdf.resolve(profile.dict.get("/N")));
      const other = profile.dict.get("/Alternate");
      must([1, 3, 4].includes(n) && (!other || this.colors(other) === n));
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
    must(
      family === "/Lab" || decode.every((color) => color >= 0 && color <= top),
    );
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
    const n = this.colors(group.get("/CS"));
    must(n > 0);
    this.count(mask, "/BC", n);
  }

  private numbers(part: Dict, key: string): number[] | undefined {
    const list = this.pdf.resolve(part.get(key));
    if (list === undefined) return undefined;
    must(Array.isArray(list));
    return list.map((one) => Number(this.pdf.resolve(one)));
  }

  private count(part: Dict, key: string, count: number) {
    must((this.numbers(part, key)?.length ?? count) === count);
  }
}
