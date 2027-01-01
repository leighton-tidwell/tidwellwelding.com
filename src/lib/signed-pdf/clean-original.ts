import { deflateSync } from "node:zlib";
import { PDFArray, PDFDocument, PDFRawStream } from "pdf-lib";
import { currentWording } from "../../../convex/lib/consent";
import { isDrawnOneWay } from "./drawn-values";
import { finishSignedPdf, sha256Hex } from "./finish-signed-pdf";
import { FitsTogether } from "./fits-together";
import { withoutPrograms } from "./font-file";
import { MAX_ORIGINAL_BYTES } from "./limits";
import {
  EDITION_MAX,
  FIRST_TIME,
  LAYOUT_VERSION,
  type SignatureFacts,
  STATEMENT_MAX,
  TITLE_MAX,
} from "./page-texts";
import {
  type Dict,
  dictOf,
  must,
  once,
  PdfReader,
  Ref,
  Stream,
  spelled,
  type Value,
  whole,
} from "./pdf-reader";
import { addSampleBand, SAMPLE_TEXT } from "./sample-band";
import { SignedPdfError } from "./signature-page";

const LIMITS = { bytes: MAX_ORIGINAL_BYTES, pages: 150 };
type Limits = { bytes: number; pages: number; work?: number };
type Options = Limits & {
  /** Empties the programs in TrueType fonts. */
  emptyFontPrograms?: boolean;
};
const MAX_TREE_DEPTH = 50;
/** How long all texts in pairs of digits may be together. */
const MAX_DIGITS = 64 * 1024;

const keys = (names: string) => names.split(" ").map((name) => `/${name}`);
// A key that is in neither list of its kind refuses the file.
const INHERITED = keys("Resources MediaBox CropBox Rotate");
const PAGE_KEPT = keys("Resources Rotate Group");
const PAGE_LEFT_OUT = keys(
  "Type Parent Contents Annots StructParents Tabs Metadata PieceInfo LastModified Thumb Trans Dur B ID MediaBox CropBox UserUnit BleedBox TrimBox ArtBox",
);
const CATALOG_KEPT = keys("Lang");
const CATALOG_LEFT_OUT = keys(
  "Type Pages Dests Names OpenAction Version Extensions Metadata Outlines StructTreeRoot MarkInfo PageLabels PageLayout PageMode ViewerPreferences OutputIntents PieceInfo LastModified PTEX.Fullbanner",
);
const LINK_KEPT = keys("Rect QuadPoints Contents");
const LINK_LEFT_OUT = keys(
  "Type Subtype A Dest P StructParent M NM Border BS C H F DA AP",
);
const LEFT_OUT_EVERYWHERE = keys("PieceInfo AF Metadata");
/** The lists in resources. In the first kind, each part is a dictionary. */
const DICTIONARY_LISTS = keys("Font ExtGState");
const OTHER_LISTS = keys("XObject ColorSpace Pattern Shading");
/** Colors that a page uses in place of the plain ones, and how many numbers
 * make one color of each. */
const IN_PLACE_OF_PLAIN = new Map([
  ["/DefaultGray", 1],
  ["/DefaultRGB", 3],
  ["/DefaultCMYK", 4],
]);
/** More lists with names that the paper chose: small drawings and inks. */
const NAMED_BY_PAPER = keys("CharProcs Colorants Solidities DotGain");
/** Resources and lists have keys that the paper chose, or lists inside. Notes
 * say something about a piece of the page: nothing is drawn with them. */
type Role =
  | ""
  | "resources"
  | "dictionaries"
  | "colors"
  | "list"
  | "notes"
  | "note"
  | "font file";
/** These run, load or show something that isn't always on the page. */
const REFUSED_KEYS = keys("AA JS OC OPI Alternates Usage OCGs VE EF");
const REFUSED_TYPES = keys(
  "Page Pages Catalog OCG OCMD ObjStm XRef EmbeddedFile Filespec Action",
);
/** On a stream: what is kept outside the file, and what has a longer name. */
const REFUSED_STREAM_KEYS = keys(
  "F FFilter FDecodeParms Ref DP CS D W H IM BPC I Subtype2 PS",
);
export const FONT_FILES = keys("FontFile FontFile2 FontFile3");
const FONT_FILE_3 = /^\/(Type1C|CIDFontType0C|OpenType)$/;
/** A part says by one of these what it is. */
const TYPE = /^\/(Pattern|Shading|Function)Type$/;
const TEXT = /^[(<]/;
/** Colors with a white of their own aren't taken, wherever they stand. */
const OWN_WHITE = /^\/(CalGray|CalRGB|Lab)$/;
const BLANK = /^[\0\t\n\f\r ]$/;
const ADDRESS =
  /^\( {0,20}(https?:\/\/|mailto:|tel:)([ -[\]-\xff]|\\[()]){0,2000}\)$/i;
const NUMBER = /^[-+]?(\d{1,6}(\.\d*)?|\.\d+)$/;
const FILTERS = keys(
  "FlateDecode LZWDecode ASCII85Decode ASCIIHexDecode RunLengthDecode DCTDecode CCITTFaxDecode JBIG2Decode JPXDecode",
);

/** The texts that take the most code on signature pages, and a little more: a
 * statement can be all lines of one letter. No words that a paper may have, and
 * no sample, need as much. Exported only for the tests. */
export const LONGEST: Omit<
  SignatureFacts,
  "sha256" | "consentWording" | "consentVersion"
> = {
  title: "W".repeat(TITLE_MAX),
  editionLabel: "W".repeat(EDITION_MAX),
  editionDate: FIRST_TIME,
  act: "received",
  statement: `${"x\n".repeat(STATEMENT_MAX / 2 + 50)}x`,
  typedName: SAMPLE_TEXT,
  accountName: SAMPLE_TEXT,
  accountEmail: SAMPLE_TEXT,
  // The earliest time a signature page takes.
  releasedAt: FIRST_TIME,
  passwordCheckedAt: FIRST_TIME,
  signedAt: FIRST_TIME,
  recordId: "SAMPLE-nobody-signed-this",
};
/** The statement that takes the most signature pages: almost only empty lines. */
export const EMPTIEST = `x${"\n".repeat(STATEMENT_MAX)}x`;

function pick(dict: Dict, kept: string[], leftOut: string[]): Dict {
  for (const key of dict.keys()) must(kept.concat(leftOut).includes(key));
  return new Map([...dict].filter(([key]) => kept.includes(key)));
}

/** How many different places four corners have, across (0) or up (1). */
const different = (part: string[], way: number) =>
  new Set(part.filter((_, i) => i % 2 === way).map(Number)).size;

/** Whether four corners are the ones of a box that isn't turned. */
function isStraight(part: string[]): boolean {
  const corners = [0, 2, 4, 6].map((i) =>
    part
      .slice(i, i + 2)
      .map(Number)
      .join(),
  );
  const isBox = different(part, 0) === 2 && different(part, 1) === 2;
  return isBox && new Set(corners).size === 4;
}

const idOf = ({ n, generation }: Ref) => `${n} ${generation}`;

/** Copies what the pages show into a new file, each object once. */
class Copy {
  readonly contents: string[] = [];
  private readonly pdf: PdfReader;
  private readonly pages: { ref: Ref; page: Dict }[] = [];
  private readonly seen = new Set<number>();
  private readonly numbers = new Map<string, { n: number; role: Role }>();
  private readonly waiting: { ref: Ref; role: Role }[] = [];
  private readonly parts = new Set<string>();
  private readonly listed = new Set<string>();
  private readonly spellings = new Map<string, string>();
  private readonly fits: FitsTogether;
  private readonly bodies: string[] = [];
  private dests: Dict = new Map();
  private names: Dict = new Map();
  private size = 0;
  private digits = 0;

  constructor(
    file: string,
    private readonly limits: Options,
  ) {
    this.pdf = new PdfReader(file, limits.work);
    this.fits = new FitsTogether(this.pdf);
  }

  /** The new file: the catalog, the list of pages, the pages, all the rest. */
  write(): string {
    const { pdf, pages, bodies, waiting } = this;
    const catalog = dictOf(pdf.read(pdf.root));
    must(catalog.get("/Type") === "/Catalog");
    const kept = pick(catalog, CATALOG_KEPT, CATALOG_LEFT_OUT);
    this.names = dictOf(pdf.resolve(catalog.get("/Names")) ?? new Map());
    pick(this.names, [], ["/Dests"]);
    spelled(pdf.resolve(kept.get("/Lang")) ?? "()", TEXT);
    const opens = pdf.resolve(catalog.get("/OpenAction"));
    must(!(opens instanceof Map) || opens.get("/S") === "/GoTo");
    this.dests = dictOf(pdf.resolve(catalog.get("/Dests")) ?? new Map());
    const tree = catalog.get("/Pages");
    must(tree instanceof Ref && this.listPages(tree, undefined, new Map(), 0));

    const kids = pages.map((_, i) => `${i + 3} 0 R`).join(" ");
    bodies.push(
      `<</Type /Catalog /Pages 2 0 R ${this.text(kept).slice(2, -2)}>>`,
      `<</Type /Pages /Count ${pages.length} /Kids [${kids}]>>`,
      ...pages.map(({ page }) => this.page(page)),
    );
    const dictionaries = new Set<string>();
    for (const { ref, role } of waiting) {
      const value = pdf.read(ref);
      if (value instanceof Map) dictionaries.add(idOf(ref));
      bodies.push(this.object(value, role));
    }
    for (const part of this.parts) must(dictionaries.has(part));

    let file = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
    let index = `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
    bodies.forEach((body, i) => {
      index += `${String(file.length).padStart(10, "0")} 00000 n \n`;
      file += `${i + 1} 0 obj\n${body}\nendobj\n`;
      must(file.length <= this.limits.bytes, "size");
    });
    return `${file}${index}trailer\n<</Size ${bodies.length + 1} /Root 1 0 R>>\nstartxref\n${file.length}\n%%EOF\n`;
  }

  private listPages(
    ref: Ref,
    parent: Ref | undefined,
    above: Dict,
    depth: number,
  ): number {
    const { pdf, pages, seen } = this;
    must(depth < MAX_TREE_DEPTH && !seen.has(ref.n));
    seen.add(ref.n);
    const node = dictOf(pdf.read(ref));
    const back = node.get("/Parent");
    must(parent ? back instanceof Ref && back.n === parent.n : !back);
    const own = new Map(
      [...above, ...node].filter(([key]) => INHERITED.includes(key)),
    );
    if (node.get("/Type") === "/Page") {
      pages.push({ ref, page: new Map([...own, ...node]) });
      must(pages.length <= this.limits.pages, "pages");
      return 1;
    }
    must(node.get("/Type") === "/Pages");
    const kids = pdf.resolve(node.get("/Kids"));
    must(Array.isArray(kids));
    let count = 0;
    for (const kid of kids) {
      must(kid instanceof Ref);
      count += this.listPages(kid, ref, own, depth + 1);
    }
    must(count === whole(pdf.resolve(node.get("/Count"))));
    return count;
  }

  private page(page: Dict): string {
    const { pdf } = this;
    const own = pick(page, PAGE_KEPT, PAGE_LEFT_OUT);
    const none: Value = new Map();
    const kept: Dict = new Map([["/Resources", none], ...own]);
    spelled(pdf.resolve(page.get("/Rotate")) ?? "0", /^(0|90|180|270)$/);
    must(Number(pdf.resolve(page.get("/UserUnit")) ?? 1) === 1);
    const media = this.box(page.get("/MediaBox"));
    kept.set("/MediaBox", media);
    const crop = page.get("/CropBox");
    if (crop) kept.set("/CropBox", this.box(crop, media));
    const contents = page.get("/Contents");
    const list = pdf.resolve(contents);
    const parts = Array.isArray(list) ? list : contents ? [contents] : [];
    let shown = "";
    let last = " ";
    for (const part of parts) {
      const stream = pdf.resolve(part);
      must(stream instanceof Stream);
      const plain = pdf.unpack(stream);
      // A word has to end in the part that it starts in.
      must(!plain || BLANK.test(last) || BLANK.test(plain.charAt(0)));
      last = plain.slice(-1) || last;
      shown += stream.data;
    }
    this.contents.push(shown);
    if (parts.length > 0) kept.set("/Contents", parts);
    const annotations = pdf.resolve(page.get("/Annots")) ?? [];
    must(Array.isArray(annotations));
    const links = annotations.flatMap((one) =>
      this.link(dictOf(pdf.resolve(one)), media),
    );
    const Annots = links.length > 0 ? ` /Annots [${links.join(" ")}]` : "";
    return `<</Type /Page /Parent 2 0 R ${this.text(kept).slice(2, -2)}${Annots}>>`;
  }

  private numberList(value: Value | undefined, count: number): string[] {
    const list = this.pdf.resolve(value);
    must(Array.isArray(list) && list.length === count);
    return list.map((one) => spelled(one, NUMBER));
  }

  /** Left, low, right and top, as far as they are inside the outer box. */
  private inside(box: string[], outer: string[]): string[] {
    return box.map((side, i) => {
      const past = Number(outer[i] ?? side) - Number(side);
      return (i < 2 ? past > 0 : past < 0) ? (outer[i] ?? side) : side;
    });
  }

  private box(value: Value | undefined, outer: string[] = []): string[] {
    const box = this.inside(this.numberList(value, 4), outer);
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = box.map(Number);
    must([x2 - x1, y2 - y1].every((side) => side >= 1 && side <= 14_400));
    return box;
  }

  /** The link as far as it is on the page: nothing, or one. */
  private link(link: Dict, media: string[]): string[] {
    must(link.get("/Subtype") === "/Link");
    const marks = whole(this.pdf.resolve(link.get("/F")) ?? "0");
    must((marks & 34) === 0); // 2 and 32: it isn't on the screen.
    const kept = pick(link, LINK_KEPT, LINK_LEFT_OUT);
    if (link.has("/AP")) this.drawsNothing(link.get("/AP"));
    // It names two corners that face each other, in any order.
    const [x = "", y = "", x2 = "", y2 = ""] = this.numberList(
      link.get("/Rect"),
      4,
    );
    const [left, right] = Number(x) > Number(x2) ? [x2, x] : [x, x2];
    const [low, top] = Number(y) > Number(y2) ? [y2, y] : [y, y2];
    const rect = this.inside([left, low, right, top], media);
    kept.set("/Rect", rect);
    spelled(this.pdf.resolve(link.get("/Contents")) ?? "()", TEXT);
    const target = this.target(link);
    if (Number(rect[0]) >= Number(rect[2])) return [];
    if (Number(rect[1]) >= Number(rect[3])) return [];
    const parts = [this.pdf.resolve(link.get("/QuadPoints")) ?? []];
    if (parts.flat().length > 0) {
      const corners = this.corners(parts[0], rect);
      if (corners?.length === 0) return [];
      if (corners) kept.set("/QuadPoints", corners);
      else kept.delete("/QuadPoints");
    } else kept.delete("/QuadPoints"); // Without parts, its box is the link.
    return [
      `<</Type /Annot /Subtype /Link /F 4 /Border [0 0 0] ${this.text(kept).slice(2, -2)}${target}>>`,
    ];
  }

  /** Some programs give each link a drawing with nothing in it. */
  private drawsNothing(look: Value | undefined) {
    const { pdf } = this;
    const form = pdf.resolve(
      pick(dictOf(pdf.resolve(look)), ["/N"], []).get("/N"),
    );
    must(form instanceof Stream && form.dict.get("/Subtype") === "/Form");
    const box = this.numberList(form.dict.get("/BBox"), 4);
    must(box.every((side) => Number(side) === 0));
    spelled(pdf.unpack(form), /^q\s+Q\s*$/);
  }

  /** The parts of a link, four corners each, as far as they are in its box.
   * Undefined if one that isn't a straight box is partly outside: cut, it would
   * have another shape. */
  private corners(value: Value | undefined, box: string[]) {
    const list = this.pdf.resolve(value);
    must(Array.isArray(list) && list.length % 8 === 0);
    const sides = this.numberList(list, list.length);
    const kept: string[] = [];
    for (let at = 0; at < sides.length; at += 8) {
      const part = sides.slice(at, at + 8);
      const cut = part.map((side, i) => {
        const three = [side, box[i % 2] ?? side, box[(i % 2) + 2] ?? side];
        return three.sort((a, b) => Number(a) - Number(b))[1] ?? side;
      });
      // Without a width or a height, nothing of a part is in the box.
      if (different(cut, 0) === 1 || different(cut, 1) === 1) continue;
      const isCut = cut.some((side, i) => Number(side) !== Number(part[i]));
      if (isCut && !isStraight(part)) return undefined;
      kept.push(...cut);
    }
    return kept;
  }

  /** Where a link goes: a page of this file, or an address. */
  private target(link: Dict): string {
    const { pdf } = this;
    const dest = link.get("/Dest");
    if (!link.has("/A")) return this.place(dest);
    const action = dictOf(pdf.resolve(link.get("/A")));
    must(pick(action, keys("S D URI"), ["/Type"]).size === 2);
    if (action.get("/S") === "/URI") {
      must(!dest);
      const address = spelled(pdf.resolve(action.get("/URI")), ADDRESS);
      return ` /A <</S /URI /URI ${this.text(address)}>>`;
    }
    must(action.get("/S") === "/GoTo");
    const place = this.place(action.get("/D"));
    must(!dest || this.place(dest) === place); // It may say it twice.
    return place;
  }

  /** The page that a link goes to, and what is shown of it. */
  private place(named: Value | undefined): string {
    const { pdf, pages } = this;
    let to = named;
    if (typeof to === "string" && to.startsWith("/")) to = this.dests.get(to);
    to = pdf.resolve(to);
    if (to instanceof Map) to = pdf.resolve(to.get("/D"));
    must(to || this.names.size === 0); // It can be a name that only this has.
    if (!to) return ""; // It went nowhere before, too.
    must(Array.isArray(to));
    const [target, ...view] = to;
    must(target instanceof Ref);
    const page = pages.findIndex(({ ref }) => ref.n === target.n);
    must(page >= 0 && view.every((part) => typeof part === "string"));
    return ` /Dest [${page + 3} 0 R ${view.map((one) => this.text(one)).join(" ")}]`;
  }

  private object(value: Value, role: Role): string {
    const isFont = role === "font file";
    must(!isFont || value instanceof Stream);
    if (!(value instanceof Stream)) return this.text(value, role);
    must(!role || isFont);
    const { dict, data } = isFont ? this.emptied(value) : value;
    must(!REFUSED_STREAM_KEYS.some((key) => dict.has(key)));
    must(dict.get("/Subtype") !== "/PS");
    must(dict.get("/Subtype") !== "/Image"); // A paper has no pictures.
    const filter = this.pdf.resolve(dict.get("/Filter")) ?? [];
    must(this.pdf.isPackedOneWay(dict));
    must([filter].flat().every((one) => FILTERS.some((name) => name === one)));
    if (dict.get("/Subtype") === "/Form" || dict.has("/PatternType")) {
      this.numberList(dict.get("/BBox"), 4);
      if (dict.has("/Matrix")) this.numberList(dict.get("/Matrix"), 6);
      this.pdf.unpack(value);
    }
    const kept = new Map(dict).set("/Length", String(data.length));
    return `${this.text(kept, "", true)}\nstream\n${data}\nendstream`;
  }

  /** The file of a font, without its programs. */
  private emptied(file: Stream): Stream {
    const { pdf } = this;
    const plain = withoutPrograms(pdf.unpack(file), (cost) => pdf.spend(cost));
    const packed = deflateSync(Buffer.from(plain, "latin1"));
    const dict = new Map(file.dict).set("/Filter", "/FlateDecode");
    dict.delete("/DecodeParms");
    return new Stream(dict, packed.toString("latin1"));
  }

  /** A value in the way that the list of kinds spells it. */
  private described(value: Value | undefined, depth = 0): string {
    const text = once(this.spellings, `${depth}`, value, () =>
      this.describedHere(value, depth),
    );
    // A shared part is read once, but its length counts each time it is asked for here.
    if (value instanceof Ref) this.pdf.spend(text.length);
    return text;
  }

  private describedHere(value: Value | undefined, depth: number): string {
    const one = this.pdf.resolve(value);
    must(one && depth < 5);
    const dict = one instanceof Stream ? one.dict : one;
    if (dict instanceof Map) {
      const type = [...dict.keys()].find((key) => TYPE.test(key));
      const which = type
        ? type + this.described(dict.get(type), depth + 1)
        : "";
      return `${one instanceof Stream ? "stream" : "dict"}${which}`;
    }
    if (typeof one === "string") return TEXT.test(one) ? "()" : one;
    must(Array.isArray(one));
    return `[ ${one.map((part) => `${this.described(part, depth + 1)} `).join("")}]`;
  }

  /** What a part of a dictionary is: that decides what its own keys mean. */
  private roleOf(key: string, one: Value, role: Role): Role {
    if (role === "resources") {
      if (DICTIONARY_LISTS.includes(key)) return "dictionaries";
      if (key === "/Properties") return "notes";
      if (!OTHER_LISTS.includes(key)) return "";
      for (const [name, part] of dictOf(this.pdf.resolve(one))) {
        const count = IN_PLACE_OF_PLAIN.get(name);
        if (key === "/ColorSpace" && count) this.fits.inPlace(part, count);
        // A picture can be on every page: looking at it once is enough.
        const id = part instanceof Ref ? `${key} ${idOf(part)}` : "";
        if (this.listed.has(id)) continue;
        if (id) this.listed.add(id);
        const what = this.pdf.resolve(part);
        const own = what instanceof Stream ? what.dict.get("/Subtype") : "";
        must(key !== "/XObject" || own === "/Image" || own === "/Form");
        must(isDrawnOneWay([key], () => this.described(what)));
        if (key === "/ColorSpace") this.fits.colors(part);
      }
      return key === "/ColorSpace" ? "colors" : "list";
    }
    if (role === "dictionaries") {
      // A part can be long: it is checked when it is copied.
      if (one instanceof Ref) this.parts.add(idOf(one));
      else dictOf(one);
    }
    if (role === "notes") return "note";
    if (role && role !== "note") return "";
    if (key === "/Resources") return "resources";
    if (key === "/FontFile2" && this.limits.emptyFontPrograms) {
      return "font file";
    }
    return NAMED_BY_PAPER.includes(key) ? "list" : "";
  }

  /** Fonts, their small drawings, pictures, groups and soft masks, as far as
   * other parts matter. */
  private together(value: Dict) {
    const { pdf } = this;
    const mask = pdf.resolve(value.get("/SMask"));
    if (mask instanceof Map) {
      spelled(pdf.resolve(mask.get("/S")), /^\/(Alpha|Luminosity)$/);
      const form = pdf.resolve(mask.get("/G"));
      must(form instanceof Stream && form.dict.get("/Subtype") === "/Form");
      this.fits.softMask(mask, form.dict);
    }
    if (
      value.get("/Subtype") === "/Image" &&
      pdf.resolve(value.get("/ImageMask")) !== "true" &&
      ![pdf.resolve(value.get("/Filter"))].flat().includes("/JPXDecode")
    ) {
      must(value.has("/ColorSpace") && value.has("/BitsPerComponent"));
    }
    const group = pdf.resolve(value.get("/Group"));
    if (group instanceof Map) spelled(group.get("/S"), /^\/Transparency$/);
    if (group instanceof Map && group.has("/CS")) {
      this.fits.group(group);
    }
    this.fits.check(value);
    must(FONT_FILES.filter((key) => value.has(key)).length < 2);
    const font = pdf.resolve(value.get("/FontFile3"));
    if (font instanceof Stream) spelled(font.dict.get("/Subtype"), FONT_FILE_3);
    if (pdf.resolve(value.get("/Encoding")) instanceof Stream) {
      must(value.get("/Subtype") === "/Type0");
    }
    const drawings = dictOf(pdf.resolve(value.get("/CharProcs")) ?? new Map());
    for (const one of drawings.values()) {
      const drawing = pdf.resolve(one);
      must(drawing instanceof Stream);
      pdf.unpack(drawing);
    }
  }

  private text(value: Value, role: Role = "", isStream = false): string {
    this.size += typeof value === "string" ? value.length : 1;
    must(this.size <= MAX_ORIGINAL_BYTES); // One value can stand in many places.
    if (role) must(value instanceof Map || value instanceof Ref);
    if (typeof value === "string") {
      if (value.startsWith("<")) this.digits += value.length;
      must(this.digits <= MAX_DIGITS);
      return value;
    }
    if (Array.isArray(value)) {
      if (OWN_WHITE.test(String(this.pdf.resolve(value[0])))) {
        must(!(this.pdf.resolve(value[1]) instanceof Map)); // Else it's an ink.
      }
      // Written as the plain colors with as many numbers.
      if (this.pdf.resolve(value[0]) === "/ICCBased") {
        return this.fits.plainName(value);
      }
      return `[${value.map((one) => this.text(one)).join(" ")}]`;
    }
    if (value instanceof Map) {
      must(!REFUSED_KEYS.some((key) => value.has(key)));
      must(!REFUSED_TYPES.includes(spelled(value.get("/Type") ?? "/", /^\//)));
      spelled(value.get("/Subtype") ?? "/", /^\//);
      const predictor = this.pdf.resolve(value.get("/Predictor")) ?? "1";
      spelled(predictor, /^([12]|1[0-5])$/);
      if (!role) {
        const describe = (key: string) => this.described(value.get(key));
        must(isStream || value.get("/Subtype") !== "/Image");
        must(isDrawnOneWay([...value.keys()], describe));
        this.together(value);
      }
      // In a list such a key is a name that the paper chose, so it's needed.
      const isNamed = ["colors", "list", "dictionaries", "notes"].includes(
        role,
      );
      must(!isNamed || !LEFT_OUT_EVERYWHERE.some((key) => value.has(key)));
      // Only this kind of font has small drawings. In a list, a letter or an
      // ink can have that name.
      const isDrawn = !role && value.get("/Subtype") === "/Type3";
      const drawings = this.pdf.resolve(value.get("/CharProcs"));
      const isName =
        ["colors", "list"].includes(role) && !(drawings instanceof Map);
      must(isDrawn || isName || !value.has("/CharProcs"));
      const kept = [...value]
        .filter(([key]) => !LEFT_OUT_EVERYWHERE.includes(key))
        // Checked above: once written, these are the plain colors themselves.
        .filter(([key]) => role !== "colors" || !IN_PLACE_OF_PLAIN.has(key))
        .map(([key, one]) => {
          const as = this.roleOf(key, one, role);
          return `${this.text(key)} ${this.text(one, as)}`;
        });
      return `<<${kept.join(" ")}>>`;
    }
    must(value instanceof Ref);
    const old = idOf(value);
    let known = this.numbers.get(old);
    if (!known) {
      this.waiting.push({ ref: value, role });
      known = { n: this.pages.length + 2 + this.waiting.length, role };
      this.numbers.set(old, known);
    }
    must(known.role === role); // It is one kind of part.
    return `${known.n} 0 R`;
  }
}

/** Finishes the new file on trial: every page is still there, in order, with the
 * same contents. Then it makes the sample of that, and the one with the most
 * signature pages, so that this takes no file whose sample can't be made later,
 * whatever its words are. */
async function readBack(bytes: Uint8Array, sha256: string, contents: string[]) {
  const { wording, version } = await currentWording();
  const facts = {
    ...LONGEST,
    sha256,
    consentWording: wording,
    consentVersion: version,
  };
  const finished = await finishSignedPdf(bytes, LAYOUT_VERSION, facts);
  const pages = (await PDFDocument.load(finished)).getPages();
  must(pages.length > contents.length);
  contents.forEach((content, i) => {
    const { node, ref } = pages[i] ?? {};
    must(node && ref?.objectNumber === i + 3);
    const list = node.Contents();
    const parts = list instanceof PDFArray ? list.asArray() : [];
    const shown = parts.map((part) => {
      const stream = node.context.lookup(part);
      must(stream instanceof PDFRawStream);
      return Buffer.from(stream.getContents()).toString("latin1");
    });
    must(shown.join("") === content);
  });
  await addSampleBand(finished);
  await addSampleBand(
    await finishSignedPdf(bytes, LAYOUT_VERSION, {
      ...facts,
      statement: EMPTIEST,
    }),
  );
}

/**
 * A new PDF with every page of the original, for finishSignedPdf. The new file
 * is the one to read, approve and sign, not the original. Text, the language
 * and links with an area on the page stay; the title, bookmarks, page labels,
 * marks for screen readers, frames around links and print-shop page sizes are
 * left out. The same input always gives the same bytes. All it refuses ends in
 * the same SignedPdfError, with what went wrong as its cause.
 */
export async function cleanOriginal(
  original: Uint8Array,
  limits: Options = LIMITS,
): Promise<{
  bytes: Uint8Array<ArrayBuffer>;
  sha256: string;
  pages: number;
}> {
  try {
    must(original.length <= limits.bytes, "size");
    const copy = new Copy(Buffer.from(original).toString("latin1"), limits);
    const bytes = new Uint8Array(Buffer.from(copy.write(), "latin1"));
    must(bytes.length <= limits.bytes, "size");
    const sha256 = await sha256Hex(bytes);
    await readBack(bytes, sha256, copy.contents);
    return { bytes, sha256, pages: copy.contents.length };
  } catch (cause) {
    throw new SignedPdfError("This PDF can't be used for signing", { cause });
  }
}
