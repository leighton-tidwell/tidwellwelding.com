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
const BOXES = keys("MediaBox CropBox BleedBox TrimBox ArtBox");
const PAGE_KEPT = keys("Resources Rotate UserUnit Group");
const PAGE_LEFT_OUT = keys(
  "Type Parent Contents Annots StructParents Tabs Metadata PieceInfo LastModified Thumb Trans Dur B ID",
);
const CATALOG_KEPT = keys("Lang OutputIntents");
const CATALOG_LEFT_OUT = keys(
  "Type Pages Dests Names OpenAction Version Extensions Metadata Outlines StructTreeRoot MarkInfo PageLabels PageLayout PageMode ViewerPreferences PieceInfo LastModified PTEX.Fullbanner",
);
const LINK_KEPT = keys("Rect Border BS C H QuadPoints F Contents");
const LINK_LEFT_OUT = keys("Type Subtype A Dest P StructParent M NM");
/** These run, load or show something that isn't always on the page. */
const REFUSED_KEYS = keys("AA JS OC OPI Alternates");
const REFUSED_TYPES = keys("Page Pages Catalog OCG OCMD");
const OUTSIDE_THE_FILE = keys("F FFilter FDecodeParms Ref");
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

/** Copies what the pages show into a new file, each object once. */
class Copy {
  readonly contents: string[] = [];
  private readonly pdf: PdfReader;
  private readonly pages: { ref: Ref; page: Dict }[] = [];
  private readonly seen = new Set<number>();
  private readonly numbers = new Map<string, number>();
  private readonly waiting: Ref[] = [];
  private readonly bodies: string[] = [];
  private dests: Dict = new Map();

  constructor(file: string) {
    this.pdf = new PdfReader(file);
  }

  /** The new file: the catalog, the list of pages, the pages, all the rest. */
  write(): string {
    const { pdf, pages, bodies, waiting } = this;
    const catalog = dictOf(pdf.read(pdf.root));
    must(catalog.get("/Type") === "/Catalog");
    const kept = pick(catalog, CATALOG_KEPT, CATALOG_LEFT_OUT);
    const names = dictOf(pdf.resolve(catalog.get("/Names")) ?? new Map());
    pick(names, [], ["/Dests"]);
    const opens = pdf.resolve(catalog.get("/OpenAction"));
    must(!(opens instanceof Map) || opens.get("/S") === "/GoTo");
    this.dests = dictOf(pdf.resolve(catalog.get("/Dests")) ?? new Map());
    const tree = catalog.get("/Pages");
    must(tree instanceof Ref);
    must(this.listPages(tree, undefined, new Map(), 0) > 0);

    const kids = pages.map((_, i) => `${i + 3} 0 R`).join(" ");
    bodies.push(
      `<</Type /Catalog /Pages 2 0 R ${this.text(kept).slice(2, -2)}>>`,
      `<</Type /Pages /Count ${pages.length} /Kids [${kids}]>>`,
      ...pages.map(({ page }) => this.page(page)),
    );
    for (const ref of waiting) bodies.push(this.object(pdf.read(ref)));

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
    const own = pick(page, PAGE_KEPT, [...BOXES, ...PAGE_LEFT_OUT]);
    const none: Value = new Map();
    const kept: Dict = new Map([["/Resources", none], ...own]);
    must(
      /^(0|90|180|270)$/.test(String(pdf.resolve(page.get("/Rotate")) ?? 0)),
    );
    must(page.has("/MediaBox"));
    for (const key of BOXES) {
      const box = pdf.resolve(page.get(key));
      if (box === undefined) continue;
      must(Array.isArray(box) && box.length === 4);
      const [x1, y1, x2, y2] = box.map(Number);
      must(Number(x2) !== Number(x1) && Number(y2) !== Number(y1));
      kept.set(key, box);
    }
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

  private link(link: Dict): string {
    must(link.get("/Subtype") === "/Link");
    const kept = this.text(pick(link, LINK_KEPT, LINK_LEFT_OUT)).slice(2, -2);
    return `<</Type /Annot /Subtype /Link ${kept}${this.target(link)}>>`;
  }

  /** Where a link goes: a page of this file, or an address. */
  private target(link: Dict): string {
    const { pdf, pages } = this;
    let to = link.get("/Dest");
    if (link.has("/A")) {
      const action = dictOf(pdf.resolve(link.get("/A")));
      must(!to && pick(action, keys("S D URI"), ["/Type"]).size === 2);
      if (action.get("/S") === "/URI") {
        const address = String(pdf.resolve(action.get("/URI")));
        must(/^\( *(https?:\/\/|mailto:|tel:)/i.test(address));
        return ` /A <</S /URI /URI ${address}>>`;
      }
      must(action.get("/S") === "/GoTo");
      to = action.get("/D");
    }
    if (typeof to === "string" && to.startsWith("/")) to = this.dests.get(to);
    to = pdf.resolve(to);
    if (to instanceof Map) to = pdf.resolve(to.get("/D"));
    if (to === undefined) return ""; // It went nowhere before, too.
    must(Array.isArray(to));
    const [target, ...view] = to;
    const page = pages.findIndex(
      ({ ref }) => target instanceof Ref && ref.n === target.n,
    );
    must(page >= 0 && view.every((part) => typeof part === "string"));
    return ` /Dest [${page + 3} 0 R ${view.join(" ")}]`;
  }

  private object(value: Value): string {
    if (!(value instanceof Stream)) return this.text(value);
    const { dict, data } = value;
    must(!OUTSIDE_THE_FILE.some((key) => dict.has(key)));
    must(dict.get("/Subtype") !== "/PS");
    const filter = this.pdf.resolve(dict.get("/Filter")) ?? [];
    must([filter].flat().every((one) => FILTERS.includes(String(one))));
    if (dict.get("/Subtype") === "/Form") this.pdf.unpack(value);
    const kept = new Map(dict).set("/Length", String(data.length));
    return `${this.text(kept)}\nstream\n${data}\nendstream`;
  }

  private text(value: Value): string {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      return `[${value.map((one) => this.text(one)).join(" ")}]`;
    }
    if (value instanceof Map) {
      must(!REFUSED_KEYS.some((key) => value.has(key)));
      must(!REFUSED_TYPES.includes(String(value.get("/Type"))));
      return `<<${[...value].map(([key, one]) => `${key} ${this.text(one)}`).join(" ")}>>`;
    }
    must(value instanceof Ref);
    const old = `${value.n} ${value.generation}`;
    let n = this.numbers.get(old);
    if (n === undefined) {
      this.waiting.push(value);
      n = this.pages.length + 2 + this.waiting.length;
      this.numbers.set(old, n);
    }
    return `${n} 0 R`;
  }
}

/** Reads the new file the way finishing it does: every page, all it shows. */
async function readBack(bytes: Uint8Array, sha256: string, contents: string[]) {
  await finishSignedPdf(bytes, sha256, TRIAL);
  const pages = (await PDFDocument.load(bytes)).getPages();
  must(pages.length === contents.length);
  pages.forEach(({ node }, i) => {
    const list = node.Contents();
    const parts = list instanceof PDFArray ? list.asArray() : [];
    const shown = parts.map((part) => {
      const stream = node.context.lookup(part);
      must(stream instanceof PDFRawStream);
      return Buffer.from(stream.getContents()).toString("latin1");
    });
    must(shown.join("") === contents[i]);
  });
}

/**
 * A new PDF with every page of the original and nothing that no page shows, for
 * finishSignedPdf. The new file is the one to read, approve and sign, not the
 * original. Text, links and the language stay; the title, bookmarks, page labels
 * and marks for screen readers are left out. The same input always gives the
 * same bytes. Throws one and the same SignedPdfError for anything it can't take
 * over whole.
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
