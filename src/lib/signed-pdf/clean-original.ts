import { PDFArray, PDFDocument, PDFRawStream } from "pdf-lib";
import {
  finishSignedPdf,
  type SignatureFacts,
  sha256Hex,
} from "./finish-signed-pdf";
import {
  type Dict,
  dictOf,
  must,
  PdfReader,
  Ref,
  Stream,
  spelled,
  type Value,
  whole,
} from "./pdf-reader";
import { SignedPdfError } from "./signature-page";

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PAGES = 150;
const MAX_TREE_DEPTH = 50;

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
  "Type Subtype A Dest P StructParent M NM Border BS C H F",
);
const LEFT_OUT_EVERYWHERE = keys("PieceInfo AF Metadata");
/** The lists in resources. In the first kind, each part is a dictionary. */
const DICTIONARY_LISTS = keys("Font ExtGState Properties");
const OTHER_LISTS = keys("XObject ColorSpace Pattern Shading");
/** These run, load or show something that isn't always on the page. */
const REFUSED_KEYS = keys("AA JS OC OPI Alternates Usage OCGs VE EF");
const REFUSED_TYPES = keys("Page Pages Catalog OCG OCMD ObjStm XRef");
/** On a stream: what is kept outside the file, and what has a longer name. */
const REFUSED_STREAM_KEYS = keys(
  "F FFilter FDecodeParms Ref DP CS D W H IM BPC I Subtype2 PS",
);
const FONT_FILES = keys("FontFile FontFile2 FontFile3");
const ADDRESS =
  /^\( *(https?:\/\/|mailto:|tel:)([ -[\]-\xff]|\\[()]){0,2000}\)$/i;
const NUMBER = /^[-+]?(\d{1,6}(\.\d*)?|\.\d+)$/;
const FILTERS = keys(
  "FlateDecode LZWDecode ASCII85Decode ASCIIHexDecode RunLengthDecode DCTDecode CCITTFaxDecode JBIG2Decode JPXDecode",
);

const TRIAL: SignatureFacts = {
  document: "Trial",
  revision: "1",
  act: "received",
  statement: "Trial",
  blanks: [],
  consent: "Trial",
  consentVersion: "1",
  typedName: "Trial",
  accountName: "Trial",
  account: "Trial",
  releasedAt: 0,
  passwordCheckedAt: 0,
  signedAt: 0,
  recordId: "trial",
};

function pick(dict: Dict, kept: string[], leftOut: string[]): Dict {
  for (const key of dict.keys()) must(kept.concat(leftOut).includes(key));
  return new Map([...dict].filter(([key]) => kept.includes(key)));
}

const idOf = ({ n, generation }: Ref) => `${n} ${generation}`;

/** Copies what the pages show into a new file, each object once. */
class Copy {
  readonly contents: string[] = [];
  private readonly pdf: PdfReader;
  private readonly pages: { ref: Ref; page: Dict }[] = [];
  private readonly seen = new Set<number>();
  private readonly numbers = new Map<string, number>();
  private readonly waiting: Ref[] = [];
  private readonly checked = new Set<string>();
  private readonly parts = new Set<string>();
  private readonly bodies: string[] = [];
  private dests: Dict = new Map();
  private names: Dict = new Map();
  private size = 0;

  constructor(file: string) {
    this.pdf = new PdfReader(file);
  }

  /** The new file: the catalog, the list of pages, the pages, all the rest. */
  write(): string {
    const { pdf, pages, bodies, waiting } = this;
    const catalog = dictOf(pdf.read(pdf.root));
    must(catalog.get("/Type") === "/Catalog");
    const kept = pick(catalog, CATALOG_KEPT, CATALOG_LEFT_OUT);
    this.names = dictOf(pdf.resolve(catalog.get("/Names")) ?? new Map());
    pick(this.names, [], ["/Dests"]);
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
    for (const ref of waiting) {
      const value = pdf.read(ref);
      if (value instanceof Map) dictionaries.add(idOf(ref));
      bodies.push(this.object(value));
    }
    for (const part of this.parts) must(dictionaries.has(part));

    let file = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
    let index = `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
    bodies.forEach((body, i) => {
      index += `${String(file.length).padStart(10, "0")} 00000 n \n`;
      file += `${i + 1} 0 obj\n${body}\nendobj\n`;
      must(file.length <= MAX_BYTES);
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
      must(pages.length <= MAX_PAGES);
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
    for (const part of parts) {
      const stream = pdf.resolve(part);
      must(stream instanceof Stream);
      pdf.unpack(stream);
      shown += stream.data;
    }
    this.contents.push(shown);
    if (parts.length > 0) kept.set("/Contents", parts);
    const annotations = pdf.resolve(page.get("/Annots")) ?? [];
    must(Array.isArray(annotations));
    const links = annotations.map((one) => this.link(dictOf(pdf.resolve(one))));
    const Annots = links.length > 0 ? ` /Annots [${links.join(" ")}]` : "";
    return `<</Type /Page /Parent 2 0 R ${this.text(kept).slice(2, -2)}${Annots}>>`;
  }

  private numberList(value: Value | undefined, count: number): string[] {
    const list = this.pdf.resolve(value);
    must(Array.isArray(list) && list.length === count);
    return list.map((one) => spelled(one, NUMBER));
  }

  /** Left, low, right and top, as far as they are inside the outer box. */
  private box(value: Value | undefined, outer: string[] = []): string[] {
    const box = this.numberList(value, 4).map((side, i) => {
      const past = Number(outer[i] ?? side) - Number(side);
      return (i < 2 ? past > 0 : past < 0) ? (outer[i] ?? side) : side;
    });
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = box.map(Number);
    must([x2 - x1, y2 - y1].every((side) => side >= 1 && side <= 14_400));
    return box;
  }

  private link(link: Dict): string {
    must(link.get("/Subtype") === "/Link");
    const marks = whole(this.pdf.resolve(link.get("/F")) ?? "0");
    must((marks & 34) === 0); // 2 and 32: it isn't on the screen.
    const kept = this.text(pick(link, LINK_KEPT, LINK_LEFT_OUT)).slice(2, -2);
    return `<</Type /Annot /Subtype /Link /F 4 /Border [0 0 0] ${kept}${this.target(link)}>>`;
  }

  /** Where a link goes: a page of this file, or an address. */
  private target(link: Dict): string {
    const { pdf, pages } = this;
    let to = link.get("/Dest");
    if (link.has("/A")) {
      const action = dictOf(pdf.resolve(link.get("/A")));
      must(!to && pick(action, keys("S D URI"), ["/Type"]).size === 2);
      if (action.get("/S") === "/URI") {
        const address = spelled(pdf.resolve(action.get("/URI")), ADDRESS);
        return ` /A <</S /URI /URI ${this.text(address)}>>`;
      }
      must(action.get("/S") === "/GoTo");
      to = action.get("/D");
    }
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

  private object(value: Value): string {
    if (!(value instanceof Stream)) return this.text(value);
    const { dict, data } = value;
    must(!REFUSED_STREAM_KEYS.some((key) => dict.has(key)));
    must(dict.get("/Subtype") !== "/PS");
    const filter = this.pdf.resolve(dict.get("/Filter")) ?? [];
    must([filter].flat().every((one) => FILTERS.some((name) => name === one)));
    if (dict.get("/Subtype") === "/Form" || dict.has("/PatternType")) {
      this.numberList(dict.get("/BBox"), 4);
      if (dict.has("/Matrix")) this.numberList(dict.get("/Matrix"), 6);
      this.pdf.unpack(value);
    }
    const kept = new Map(dict).set("/Length", String(data.length));
    return `${this.text(kept)}\nstream\n${data}\nendstream`;
  }

  /** Resources, their lists and some parts have to be dictionaries, and a list's
   * keys are names that the paper chose. Looks at each list once, and leaves a
   * part to be checked when it is copied: it can be long. */
  private look(
    value: Value | undefined,
    as: "resources" | "dictionaries" | "list",
  ) {
    const id = value instanceof Ref ? `${idOf(value)} ${as}` : "";
    if (!value || this.checked.has(id)) return;
    if (id) this.checked.add(id);
    for (const [key, one] of dictOf(this.pdf.resolve(value))) {
      if (as === "resources") {
        if (DICTIONARY_LISTS.includes(key)) this.look(one, "dictionaries");
        if (OTHER_LISTS.includes(key)) this.look(one, "list");
      } else {
        must(!LEFT_OUT_EVERYWHERE.includes(key));
        if (as === "list") continue;
        if (one instanceof Ref) this.parts.add(idOf(one));
        else dictOf(one);
      }
    }
  }

  private text(value: Value): string {
    this.size += typeof value === "string" ? value.length : 1;
    must(this.size <= MAX_BYTES); // One value can stand in many places.
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      return `[${value.map((one) => this.text(one)).join(" ")}]`;
    }
    if (value instanceof Map) {
      must(!REFUSED_KEYS.some((key) => value.has(key)));
      must(!REFUSED_TYPES.includes(spelled(value.get("/Type") ?? "/", /^\//)));
      spelled(value.get("/Subtype") ?? "/", /^\//);
      const predictor = this.pdf.resolve(value.get("/Predictor")) ?? "1";
      spelled(predictor, /^([12]|1[0-5])$/);
      this.look(value.get("/Resources"), "resources");
      this.look(value.get("/CharProcs"), "list");
      this.look(value.get("/Colorants"), "list");
      const mask = this.pdf.resolve(value.get("/SMask"));
      if (mask instanceof Map) {
        const form = this.pdf.resolve(mask.get("/G"));
        must(form instanceof Stream && form.dict.get("/Subtype") === "/Form");
      }
      must(FONT_FILES.filter((key) => value.has(key)).length < 2);
      const kept = [...value]
        .filter(([key]) => !LEFT_OUT_EVERYWHERE.includes(key))
        .flat()
        .map((one) => this.text(one));
      return `<<${kept.join(" ")}>>`;
    }
    must(value instanceof Ref);
    const old = idOf(value);
    let n = this.numbers.get(old);
    if (n === undefined) {
      this.waiting.push(value);
      n = this.pages.length + 2 + this.waiting.length;
      this.numbers.set(old, n);
    }
    return `${n} 0 R`;
  }
}

/** Finishes the new file on trial: every page is still there, in order, with the
 * same contents. */
async function readBack(bytes: Uint8Array, sha256: string, contents: string[]) {
  const finished = await finishSignedPdf(bytes, sha256, TRIAL);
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
}

/**
 * A new PDF with every page of the original, for finishSignedPdf. The new file
 * is the one to read, approve and sign, not the original. Text, links and the
 * language stay; the title, bookmarks, page labels, marks for screen readers,
 * frames around links and print-shop page sizes are left out. The same input
 * always gives the same bytes. All it refuses ends in the same SignedPdfError.
 */
export async function cleanOriginal(
  original: Uint8Array,
): Promise<{ bytes: Uint8Array; sha256: string; pages: number }> {
  try {
    must(original.length <= MAX_BYTES);
    const copy = new Copy(Buffer.from(original).toString("latin1"));
    const bytes = new Uint8Array(Buffer.from(copy.write(), "latin1"));
    must(bytes.length <= MAX_BYTES);
    const sha256 = await sha256Hex(bytes);
    await readBack(bytes, sha256, copy.contents);
    return { bytes, sha256, pages: copy.contents.length };
  } catch {
    throw new SignedPdfError("This PDF can't be used for signing");
  }
}
