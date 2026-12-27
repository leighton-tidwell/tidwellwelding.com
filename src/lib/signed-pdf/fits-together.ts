import {
  type Dict,
  dictOf,
  must,
  once,
  type PdfReader,
  Stream,
  type Value,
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

/** Checks the settings of one part against each other: counts and kinds. */
export class FitsTogether {
  private readonly known = new Map<string, number[]>();

  constructor(private readonly pdf: PdfReader) {}

  check(part: Dict) {
    const at = (key: string) => this.pdf.resolve(part.get(key));
    const soft = at("/SMask");
    if (at("/Subtype") === "/Image") this.picture(part, soft);
    else must(!(soft instanceof Stream));
    if (part.has("/ShadingType")) this.colors(part.get("/ColorSpace"));
    if (part.has("/FirstChar") && part.has("/LastChar")) {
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
        must(!MEASURED.test(kind) || dictOf(own).has("/WhitePoint"));
        return [plain];
      }
      if (kind === "/Indexed") {
        must(this.colors(a) > 0 && Number(this.pdf.resolve(b)) <= 255 && c);
        return [1];
      }
      must(kind === "/Separation" || kind === "/DeviceN");
      must(this.colors(b) > 0 && c);
      return [[own].flat().length];
    });
    return count;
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
    const mask = at("/Mask");
    if (mask instanceof Stream) {
      must(mask.dict.get("/Subtype") === "/Image");
      must(this.pdf.resolve(mask.dict.get("/ImageMask")) === "true");
    } else {
      const most = 2 ** Number(at("/BitsPerComponent") ?? 16);
      must(this.numbers(part, "/Mask")?.every((color) => color < most) ?? 1);
      if (space) this.count(part, "/Mask", 2 * n);
    }
    must(!(soft instanceof Map));
    if (soft instanceof Stream) {
      const gray = this.pdf.resolve(soft.dict.get("/ColorSpace"));
      must(soft.dict.get("/Subtype") === "/Image" && gray === "/DeviceGray");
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
