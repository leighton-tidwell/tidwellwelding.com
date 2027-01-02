import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { PDFArray, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { currentWording } from "../../../convex/lib/consent";
import { cleanOriginal, LONGEST } from "./clean-original";
import { finishSignedPdf, sha256Hex } from "./finish-signed-pdf";
import {
  EDITION_MAX,
  LAYOUT_VERSION,
  STATEMENT_MAX,
  TITLE_MAX,
} from "./page-texts";
import { drawnCode, readPdf, readRows } from "./read-back";
import { addSampleBand, SAMPLE_TEXT } from "./sample-band";
import { facts } from "./sample-facts";
import { SignedPdfError } from "./signature-page";

// As it is, but a test can change what comes back.
vi.mock("./finish-signed-pdf", async (importOriginal) => {
  const real = await importOriginal<typeof import("./finish-signed-pdf")>();
  return { ...real, finishSignedPdf: vi.fn(real.finishSignedPdf) };
});

// Every PDF here is made up and written by hand, without pdf-lib.
type Objects = Record<number, string>;
type Save = {
  /** By number. The first save also has the ones in ORDINARY. */
  objects?: Objects;
  /** Stands after the objects. No index names it. */
  unlisted?: string;
  /** More keys for the trailer. */
  keys?: string;
  /** What the trailer says, if not one above the highest number. */
  size?: number;
  /** "packed" is a stream too, and most objects are kept inside another one. */
  index?: "table" | "stream" | "packed";
  /** How the stream around the objects is packed, if not in the usual way. */
  around?: (data: Buffer, keys: string) => string;
  /** The number that the stream around an object gives it, if not its own. */
  named?: Record<number, number>;
};

const page = (contents: number, more = "") =>
  `<</Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources <</Font <</F 7 0 R>>>> /Contents ${contents} 0 R ${more}>>`;
const stream = (data: string, keys = "") =>
  `<<${keys} /Length ${data.length}>>\nstream\n${data}\nendstream`;
const packed = (data: string | Buffer, keys = "") =>
  stream(deflateSync(data).toString("latin1"), `/Filter /FlateDecode ${keys}`);
const shows = (words: string) =>
  stream(`BT /F 12 Tf 50 200 Td (${words}) Tj ET`);
const pages = (kids: string, count: number, more = "") =>
  `<</Type /Pages /Kids [${kids}] /Count ${count} ${more}>>`;
const catalog = (more = "") => `<</Type /Catalog /Pages 2 0 R ${more}>>`;
const written = (n: number, body: string) => `${n} 0 obj\n${body}\nendobj\n`;

const ORDINARY: Objects = {
  1: catalog(),
  2: pages("3 0 R 4 0 R", 2),
  3: page(5),
  4: page(6),
  5: shows("Page 1"),
  6: shows("Page 2"),
  7: "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>",
};
const PACKED_ROW = 7;

function write(...saves: Save[]): string {
  let text = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  let highest = 0;
  let start = 0;
  saves.forEach((save, i) => {
    const { unlisted = "", keys = "", index = "table", named = {} } = save;
    const { around = packed } = save;
    const objects = { ...(i === 0 ? ORDINARY : {}), ...save.objects };
    const all = Object.entries(objects).map(([n, body]) => [+n, body] as const);
    highest = Math.max(highest, ...all.map(([n]) => n));
    // Each row of the index: number, kind, place (or group), place in the group.
    const rows: [n: number, kind: number, at: number, inGroup: number][] = [];
    const add = (n: number, body: string) => {
      rows.push([n, 1, text.length, 0]);
      text += written(n, body);
    };
    const inside = all.filter(
      ([, body]) => index === "packed" && !body.includes("\nstream\n"),
    );
    for (const [n, body] of all) {
      if (!inside.some(([other]) => other === n)) add(n, body);
    }
    if (inside.length > 0) {
      const group = ++highest;
      let [head, bodies] = ["", ""];
      inside.forEach(([n, body], place) => {
        rows.push([n, 2, group, place]);
        head += `${named[n] ?? n} ${bodies.length} `;
        bodies += `${body} `;
      });
      const about = `/Type /ObjStm /N ${inside.length} /First ${head.length}`;
      add(group, around(Buffer.from(head + bodies, "latin1"), about));
    }
    text += unlisted;

    const previous = i > 0 ? `/Prev ${start}` : "";
    start = text.length;
    if (index !== "table") rows.push([++highest, 1, start, 0]);
    const trailer = `/Size ${save.size ?? highest + 1} /Root 1 0 R ${previous} ${keys}`;
    if (index === "table") {
      const lines = rows.map(
        ([n, , at]) => `${n} 1\n${String(at).padStart(10, "0")} 00000 n \n`,
      );
      text += `xref\n0 1\n0000000000 65535 f \n${lines.join("")}trailer\n<<${trailer}>>\n`;
    } else {
      const plain = Buffer.alloc(rows.length * PACKED_ROW);
      rows.forEach(([, kind, at, inGroup], r) => {
        plain.writeUInt8(kind, r * PACKED_ROW);
        plain.writeUInt32BE(at, r * PACKED_ROW + 1);
        plain.writeUInt16BE(inGroup, r * PACKED_ROW + 5);
      });
      // Each row starts with 2 and holds the difference with the row above.
      const data = rows.flatMap((_, r) => [
        2,
        ...Array.from(
          plain.subarray(r * PACKED_ROW, (r + 1) * PACKED_ROW),
          (byte, c) => byte - (plain[(r - 1) * PACKED_ROW + c] ?? 0),
        ),
      ]);
      const about = `/Type /XRef /W [1 4 2] /Index [${rows.map(([n]) => `${n} 1`).join(" ")}] /DecodeParms <</Predictor 12 /Columns ${PACKED_ROW}>>`;
      text += written(
        highest,
        packed(Buffer.from(data), `${about} ${trailer}`),
      );
    }
    text += `startxref\n${start}\n%%EOF\n`;
  });
  return text;
}

const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const clean = (text: string) => cleanOriginal(bytesOf(text));
const cleanText = async (text: string) => latin1((await clean(text)).bytes);

/** The words on each page. */
async function words(bytes: Uint8Array) {
  const pdf = await readPdf(bytes);
  return pdf.getPages().map(({ node }) => {
    const part = node.lookup(PDFName.of("Contents"), PDFArray).lookup(0);
    if (!(part instanceof PDFRawStream)) throw new Error("not a stream");
    return /\((.*)\) Tj/.exec(latin1(part.getContents()))?.[1];
  });
}

/** Two saves; the second has one page only. */
const EDITED = write({}, { objects: { 2: pages("4 0 R", 1) } });
const starts = (text: string) =>
  Array.from(text.matchAll(/startxref\n(\d+)/g), ([, at = ""]) => at);
/** `count` pages that all show the same text. */
function many(count: number, more = "", others: Objects = {}) {
  const numbers = Array.from({ length: count }, (_, i) => 100 + i);
  const objects = Object.fromEntries(numbers.map((n) => [n, page(5, more)]));
  objects[2] = pages(numbers.map((n) => `${n} 0 R`).join(" "), count);
  return write({ objects: { ...objects, ...others } });
}
const linked = (link: string, more: Save = {}) =>
  write({
    ...more,
    objects: { 3: page(5, `/Annots [<<${link}>>]`), ...more.objects },
  });
/** A table whose trailer names a stream as one more index, with these keys. */
function twoIndexes(keys: string) {
  const more = stream("", `/Type /XRef /W [1 1 1] /Index [] ${keys}`);
  const text = write({
    unlisted: written(20, more),
    keys: "/XRefStm 0000000000",
  });
  const at = String(text.indexOf("\n20 0 obj") + 1).padStart(10, "0");
  return text.replace("/XRefStm 0000000000", `/XRefStm ${at}`);
}
const LINK = "/Type /Annot /Subtype /Link /Rect [10 10 50 50]";

describe("cleanOriginal", () => {
  it.each([
    ["a table", write({})],
    ["a stream", write({ index: "stream" })],
    ["a stream, most objects inside another one", write({ index: "packed" })],
  ])("gives a new file with every page, from %s", async (_, original) => {
    const { bytes, sha256, pages: count } = await clean(original);
    expect(count).toBe(2);
    expect(sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(await words(bytes)).toEqual(["Page 1", "Page 2"]);

    // One index, and it finds every number from 1 on.
    const text = latin1(bytes);
    const [, index = ""] = text.split("\nxref\n");
    expect(starts(text)).toEqual([String(text.indexOf("\nxref\n") + 1)]);
    const rows = Array.from(index.matchAll(/^(\d{10}) 00000 n $/gm), ([, at]) =>
      Number(at),
    );
    expect(rows).toHaveLength(7);
    rows.forEach((at, i) => {
      expect(text.slice(at)).toMatch(new RegExp(`^${i + 1} 0 obj\n`));
    });
    expect(index).toContain("0 8\n0000000000 65535 f \n");
    expect(index).toContain("<</Size 8 /Root 1 0 R>>");
  });

  it("gives the same bytes again, and from its own file too", async () => {
    const first = await cleanText(EDITED);
    expect(await cleanText(EDITED)).toBe(first);
    expect(await cleanText(first)).toBe(first);
  });

  it("gives a file that can be finished", async () => {
    const { bytes, sha256 } = await clean(write({ index: "packed" }));
    const finished = await finishSignedPdf(bytes, LAYOUT_VERSION, {
      ...facts,
      sha256,
    });
    expect(latin1(finished).startsWith(latin1(bytes))).toBe(true);
    expect((await readPdf(finished)).getPageCount()).toBe(3);
    const rows = await readRows(finished, 2);
    expect(rows[0]).toEqual(["Document", facts.title]);
    expect(rows).toContainEqual(["SHA-256 of the document's file", sha256]);
  });

  it("keeps how a page is cropped and turned, also when its list says so", async () => {
    const list = "/Rotate 90 /CropBox [10 10 60 80]";
    const { bytes } = await clean(
      write({
        objects: {
          2: pages("3 0 R 4 0 R", 2, list),
          4: page(6, "/Rotate 180"),
        },
      }),
    );
    const read = (await readPdf(bytes)).getPages();
    expect(read.map((p) => p.getRotation().angle)).toEqual([90, 180]);
    const crop = { x: 10, y: 10, width: 50, height: 70 };
    expect(read.map((p) => p.getCropBox())).toEqual([crop, crop]);
  });

  it("keeps the language, and leaves out what no page shows", async () => {
    const more =
      "/Lang (en-US) /Outlines 10 0 R /PageLabels 10 0 R /StructTreeRoot 10 0 R";
    const text = await cleanText(
      write({
        objects: {
          1: catalog(more),
          8: "<</Title (Invented title)>>",
          10: "<</Sample (Invented bookmark)>>",
        },
        keys: "/Info 8 0 R",
      }),
    );
    expect(text).toContain("/Lang (en-US)");
    expect(text).not.toContain("Invented");
    expect(text).not.toMatch(/Info|Outlines|PageLabels|StructTreeRoot/);
  });

  const other = pages("4 0 R", 1);
  const attached = write({ objects: { 2: other } });
  it.each<[string, string, string[]]>([
    ["edited later", EDITED, ["Page 2"]],
    [
      "edited later, with streams",
      write(
        { index: "packed" },
        { index: "packed", objects: { 2: pages("4 0 R", 1) } },
      ),
      ["Page 2"],
    ],
    [
      "with another list of pages after its own",
      write({ unlisted: written(2, other) }),
      ["Page 1", "Page 2"],
    ],
    [
      "with another list of pages after its own, with streams",
      write({ index: "packed", unlisted: written(2, other) }),
      ["Page 1", "Page 2"],
    ],
    [
      "with another list of pages inside a second catalog",
      write({
        objects: { 12: other },
        unlisted: written(1, "<</Type /Catalog /Pages 12 0 R>>"),
      }),
      ["Page 1", "Page 2"],
    ],
    [
      "whose end names its first index",
      EDITED.replace(/\d+(?=\n%%EOF\n$)/, starts(EDITED)[0] ?? ""),
      ["Page 1", "Page 2"],
    ],
    [
      "with another PDF attached",
      write({ objects: { 9: stream(attached) } }),
      ["Page 1", "Page 2"],
    ],
    [
      "that has given up an object",
      write({ objects: { 9: "(Invented)" } }, {}).replace(
        /9 1\n\d{10} 00000 n/,
        "9 1\n0000000000 00001 f",
      ),
      ["Page 1", "Page 2"],
    ],
  ])(
    "takes the pages the index gives of a PDF %s",
    async (_, original, want) => {
      const { bytes, sha256, pages: count } = await clean(original);
      expect(count).toBe(want.length);
      expect(await words(bytes)).toEqual(want);
      const finished = await readPdf(
        await finishSignedPdf(bytes, LAYOUT_VERSION, { ...facts, sha256 }),
      );
      expect(finished.getPageCount()).toBe(want.length + 1);
    },
  );

  const go = "/Dest [4 0 R /XYZ 0 100 null]";
  /** A link the way Apple's PDFKit saves it, and what draws it. */
  const redrawn = (
    link: string,
    drawing = packed("q Q", "/Subtype /Form /BBox [0 0 0 0]"),
    look = "/N 8 0 R",
  ) =>
    linked(
      `${LINK} /DA (/Helvetica 12 Tf 0 g) /BS <</W 0>> /AP 9 0 R ${link}`,
      { objects: { 8: drawing, 9: `<<${look}>>` } },
    );
  const twice = `${go} /A <</S /GoTo /D [4 0 R /XYZ 0 100 null]>>`;
  it.each<[string, string, string]>([
    ["to a page", linked(`${LINK} ${go}`), go],
    [
      "to a page by an action",
      linked(`${LINK} /A <</S /GoTo /D [4 0 R /XYZ 0 100 null]>>`),
      go,
    ],
    [
      "to a page by its name",
      linked(`${LINK} /Dest /Sample`, {
        objects: {
          1: catalog("/Dests 9 0 R"),
          9: "<</Sample [4 0 R /XYZ 0 100 null]>>",
        },
      }),
      go,
    ],
    [
      "to a page by a name for a set of keys",
      linked(`${LINK} /A <</S /GoTo /D /Sample>>`, {
        objects: {
          1: catalog("/Dests <</Sample <</D [4 0 R /XYZ 0 100 null]>>>>"),
        },
      }),
      go,
    ],
    [
      "to a website",
      linked(`${LINK} /A <</S /URI /URI ( https://example.com/)>>`),
      "/A <</S /URI /URI ( https://example.com/)>>",
    ],
    ["to a page that it names twice", linked(`${LINK} ${twice}`), go],
    ["to a page, saved by PDFKit", redrawn(twice), go],
    [
      "to a website, saved by PDFKit",
      redrawn("/A <</S /URI /URI (https://example.com/)>>"),
      "/A <</S /URI /URI (https://example.com/)>>",
    ],
  ])("keeps a link %s", async (_, original, want) => {
    const text = await cleanText(original);
    expect(text).toContain(`/Rect [10 10 50 50]${want.replace(/^/, " ")}>>`);
    expect(text).not.toContain("Sample");
  });

  it("takes a link with an empty drawing, and no other", async () => {
    const box = (sides: string) => `/Subtype /Form /BBox [${sides}]`;
    const empty = stream("q\nQ\n", box("0 0 0 0"));
    expect((await clean(redrawn(go, empty))).pages).toBe(2);
    for (const refused of [
      redrawn(go, stream("q Q", box("0 0 9 0"))),
      redrawn(go, stream("q Q", box("0 0 0"))),
      redrawn(go, stream("q Q", "/BBox [0 0 0 0]")),
      redrawn(go, stream("q 0 0 9 9 re f Q", box("0 0 0 0"))),
      redrawn(go, stream("qQ", box("0 0 0 0"))),
      redrawn(go, stream("q Q 0 0 9 9 re f", box("0 0 0 0"))),
      redrawn(go, `<<${box("0 0 0 0")}>>`),
      redrawn(go, empty, "/N 8 0 R /D 8 0 R"),
      redrawn(go, empty, "/N <</On 8 0 R>>"),
      redrawn(go, empty, ""),
      linked(`${LINK} ${twice.replace(go, "").replace("GoTo", "GoToR")}`),
      linked(`${LINK} ${twice.replace("100", "200")}`),
      linked(`${LINK} ${twice.replace("4 0 R", "3 0 R")}`),
      linked(`${LINK} ${go} /A <</S /URI /URI (https://example.com/)>>`),
    ]) {
      await expect(clean(refused)).rejects.toThrow(SignedPdfError);
    }
  });

  it("keeps a link that goes nowhere without a target", async () => {
    const text = await cleanText(linked(`${LINK} /Dest /Sample`));
    expect(text).toContain("/Rect [10 10 50 50]>>");
  });

  const objects = (changes: Objects) => write({ objects: changes });
  const action = (body: string) => linked(`${LINK} /A <<${body}>>`);
  const nested = (count: number, kid: string) =>
    objects({
      2: pages("3 0 R 8 0 R", 2),
      8: pages("4 0 R", count, "/Parent 2 0 R"),
      4: kid,
    });
  const inner = page(6).replace("/Parent 2", "/Parent 8");
  const cutAt = (text: string, end: string) => text.replace(/%%EOF\n$/, end);

  it("takes a list of pages inside another one", async () => {
    const { bytes } = await clean(nested(1, inner));
    expect(await words(bytes)).toEqual(["Page 1", "Page 2"]);
  });

  it.each<[string, string]>([
    ["isn't a PDF", "Invented text"],
    ["starts with an empty line", `\n${write({})}`],
    ["ends without its last line", cutAt(EDITED, "")],
    ["ends with a comment in its last lines", cutAt(EDITED, "% Note\n%%EOF\n")],
    ["ends in the middle", EDITED.replace(/startxref\n\d+\n%%EOF\n$/, "")],
    ["goes on after its last line", EDITED + written(2, other)],
    ["is encrypted", write({ keys: "/Encrypt 7 0 R" })],
    [
      "is encrypted, with streams",
      write({ index: "packed", keys: "/Encrypt 7 0 R" }),
    ],
    ["is encrypted by a name in code", write({ keys: "/Encr#79pt 7 0 R" })],
    ["is encrypted by its first index", write({ keys: "/Encrypt 7 0 R" }, {})],
    ["counts one object too few", write({ size: 7 })],
    [
      "counts one object too few, with streams",
      write({ index: "packed", size: 9 }),
    ],
    ["counts far too few objects", write({ index: "stream", size: 3 })],
    ["counts far too many objects", write({ size: 8_000_000 })],
    [
      "has an object with a huge number",
      write({ objects: { 999999999: "null" } }),
    ],
    [
      "says its index has a billion rows",
      write({}).replace("xref\n0 1\n", "xref\n0 999999999\n"),
    ],
    ["has a table, then a stream", write({}, { index: "stream" })],
    ["has a stream, then a table", write({ index: "stream" }, {})],
    [
      "has an index that leads back to itself",
      write({ keys: "/Prev 0000000000" }).replace(
        /Prev 0+([\s\S]*startxref\n)(\d+)/,
        (_, between, at) => `Prev ${at.padStart(10, "0")}${between}${at}`,
      ),
    ],
    [
      "has an index that names another object",
      write({}).replace("\n4 0 obj", "\n8 0 obj"),
    ],
    [
      "has an index that names another object, with streams",
      write({ index: "packed", named: { 7: 9 } }),
    ],
    [
      "has a font of another generation",
      objects({ 4: page(6).replace("7 0 R", "7 1 R") }),
    ],
    [
      "has a font that names another generation",
      write({}).replace("\n7 0 obj", "\n7 1 obj"),
    ],
    [
      "has an index row with another generation",
      write({}).replace(/(7 1\n\d{10}) 00000/, "$1 00001"),
    ],
    ["has a catalog without a type", objects({ 1: "<</Pages 2 0 R>>" })],
    [
      "has its list of pages in the catalog",
      objects({ 1: `<</Type /Catalog /Pages ${ORDINARY[2]}>>` }),
    ],
    ["has no pages", objects({ 2: pages("", 0) })],
    [
      "has a page without a type",
      objects({ 4: page(6).replace("/Type /Page", "") }),
    ],
    [
      "has a page without a type in a list of its own",
      nested(1, inner.replace("/Type /Page", "")),
    ],
    [
      "has an empty place for a page",
      objects({ 2: pages("3 0 R null 4 0 R", 2) }),
    ],
    ["counts too many pages", objects({ 2: pages("3 0 R 4 0 R", 3) })],
    ["counts too many pages in a list of its own", nested(2, inner)],
    ["counts too few pages in a list of its own", nested(0, inner)],
    ["has the same page twice", objects({ 2: pages("3 0 R 3 0 R", 2) })],
    [
      "has a page that names another list",
      objects({ 4: page(6).replace("/Parent 2", "/Parent 1") }),
    ],
    [
      "has a page without a size",
      objects({ 4: page(6).replace(/\/MediaBox \[.*?\]/, "") }),
    ],
    ["has the same key twice", objects({ 4: page(6, "/Contents 5 0 R") })],
    [
      "has the same key twice, once in code",
      objects({ 4: page(6, "/C#6fntents 5 0 R") }),
    ],
    ["has a page with its text missing", objects({ 4: page(28) })],
    ["has a page whose text is no text", objects({ 4: page(7) })],
    ["has a page with an unknown key", objects({ 4: page(6, "/Sample 1") })],
    [
      "has a font that isn't there",
      objects({ 7: "<</Type /Font /Sample 29 0 R>>" }),
    ],
    [
      "has a font above its highest number",
      objects({ 7: "<</Type /Font /Sample 99 0 R>>" }),
    ],
    [
      "has text in another file",
      objects({
        7: "<</Sample 8 0 R>>",
        8: stream("Invented", "/F (other.txt)"),
      }),
    ],
    [
      "has a stream shorter than it says",
      objects({ 6: shows("Page 2").replace(/\/Length \d+/, "/Length 5000") }),
    ],
    [
      "has a stream longer than it says",
      objects({ 6: shows("Page 2").replace(/\/Length \d+/, "/Length 10") }),
    ],
    [
      "has a page that unpacks to 70 MB",
      objects({ 6: packed(Buffer.alloc(70_000_000)) }),
    ],
    [
      "uses more than 5,000 names",
      objects({
        7: `<<${Array.from({ length: 5001 }, (_, i) => `/N${i} 1`).join(" ")}>>`,
      }),
    ],
    [
      "has lists inside lists without an end",
      objects({ 7: "[".repeat(60) + "]".repeat(60) }),
    ],
    ["has a form", objects({ 1: catalog("/AcroForm <</Fields []>>") })],
    ["has a field on a page", linked("/Type /Annot /Subtype /Widget /FT /Tx")],
    [
      "has a note on a page",
      linked("/Type /Annot /Subtype /Text /Contents (Note)"),
    ],
    [
      "has parts that can be hidden",
      objects({ 1: catalog("/OCProperties <<>>") }),
    ],
    [
      "has a part that belongs to a layer",
      objects({ 7: "<</Sample <</Type /OCG>>>>" }),
    ],
    [
      "has a second version of a picture",
      objects({ 7: "<</Sample <</Alternates []>>>>" }),
    ],
    [
      "has a stream for a printer",
      objects({ 7: "<</Sample 8 0 R>>", 8: stream("1", "/Subtype /PS") }),
    ],
    [
      "has a stream packed in an unknown way",
      objects({ 7: "<</Sample 8 0 R>>", 8: stream("1", "/Filter /Crypt") }),
    ],
    [
      "has files attached by name",
      objects({ 1: catalog("/Names <</EmbeddedFiles 7 0 R>>") }),
    ],
    [
      "runs a script when it opens",
      objects({ 1: catalog("/OpenAction <</S /JavaScript /JS (1)>>") }),
    ],
    ["runs an action on a page", objects({ 3: page(5, "/AA <<>>") })],
    ["has a link that runs a script", action("/S /JavaScript /JS (1)")],
    ["has a link to a file", action("/S /GoToR /F (other.pdf) /D [0 /Fit]")],
    ["has a link that opens a program", action("/S /URI /URI (file:///a)")],
    ["has a link that does more", action("/S /URI /URI (tel:1) /Next 7 0 R")],
    [
      "has a link to something else than a page",
      linked(`${LINK} /Dest [7 0 R /Fit]`),
    ],
    ["has 151 pages", many(151)],
    [
      "is larger than 4 MB",
      write({ unlisted: `%${"x".repeat(4 * 1024 * 1024)}\n` }),
    ],
    ["gets larger than 4 MB", large(4 * 1024 * 1024)],
  ])("refuses a file that %s, and takes the next one", async (_, original) => {
    const refused = clean(original);
    await expect(refused).rejects.toThrow(SignedPdfError);
    await expect(refused).rejects.toThrow(
      /^This PDF can't be used for signing$/,
    );
    expect((await clean(write({}))).pages).toBe(2);
  });

  const font = (more: string, eighth = "null") =>
    objects({ 7: `<</Type /Font ${more}>>`, 8: eighth });
  /** A font whose letters are small drawings. */
  const drawn = (letters: string, eighth: string) =>
    font(
      `/Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [1 0 0 1 0 0] /CharProcs <<${letters}>> /Encoding <</Differences [97 /a]>> /FirstChar 97 /LastChar 97 /Widths [9]`,
      eighth,
    );
  const kept = (data: string, keys: string) =>
    font("/Sample 8 0 R", stream(data, keys));
  const sized = (box: string, more = "") =>
    objects({
      4: page(6, more).replace(/\/MediaBox \[.*?\]/, `/MediaBox ${box}`),
    });

  /** The second page with these resources, and one more object. */
  const draws = (resources: string, eighth = "null") =>
    objects({
      4: page(6).replace("<</Font <</F 7 0 R>>>>", resources),
      8: eighth,
    });
  const shown = (data: Buffer, keys: string) =>
    objects({ 6: packed(data, `/DecodeParms <<${keys}>>`) });
  const masked = (form: string) =>
    draws("<</ExtGState <</G <</SMask <</S /Alpha /G 8 0 R>>>>>>>>", form);
  const FORM = "/Subtype /Form /BBox [0 0 50 50]";
  const GLASS = "/Group <</S /Transparency>>";
  const LIGHT = `${FORM} /Group <</S /Transparency /CS /DeviceGray>>`;
  const spaced = (one: number, two: number) =>
    font(`/Sample 8${" ".repeat(one)}0${" ".repeat(two)}R`, "1");
  const named = (count: number) => {
    const name = (_: unknown, i: number) => `/${"A".repeat(94)}${i + 1000}`;
    return font(`/Sample [${Array.from({ length: count }, name).join(" ")}]`);
  };

  /** The second page made of these parts. */
  const joined = (...parts: string[]) => {
    const all = parts.map((part, i) => [20 + i, stream(part)] as const);
    const list = all.map(([n]) => `${n} 0 R`).join(" ");
    return objects({
      4: page(6).replace("6 0 R", `[${list}]`),
      ...Object.fromEntries(all),
    });
  };
  const MASK = "<</ExtGState <</G <</SMask <</G 8 0 R /S /Luminosity>>>>>>>>";
  const PICTURE = "/Subtype /Image /Width 1 /Height 1";
  const TINT = "/FunctionType 2 /Domain [0 1] /N 1";
  const BLEND = `/ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 9 9] /Function <<${TINT}>>`;

  it.each(
    [
      kept("8 0 null", "/Type /ObjStm /N 1 /First 4"),
      kept("8 0 null", "/Type /Obj#53tm /N 1 /First 4"),
      kept("1", "/Type /XRef /Size 1 /W [1 1 1]"),
      font("/Sample <</Type 8 0 R>>", "/Sample"),
      font("/Sample <</Subtype 8 0 R>>", "/Sample"),
      font("/Sample <</Usage <<>>>>"),
      font("/Sample <</FontFile 8 0 R /FontFile2 8 0 R>>", stream("1")),
      font("/Sample /A#00B"),
      kept("1", "/DP <<>>"),
      kept("1", "/IM true"),
      kept("1", "/Subtype2 /PS"),
      kept("1", "/PS <<>>"),
      kept("1", "/Subtype /Form"),
      kept("1", "/Subtype /Form /BBox [0 0 50 /X]"),
      kept("1", "/Subtype /Form /BBox [0 0 50 50] /Matrix [1 0 0 1 0]"),
      kept("1", "/PatternType 1 /BBox [0 0 50 50] /Filter /FlateDecode"),
      sized("[0 0 300 null]"),
      sized("[0 0 300 (400)]"),
      sized("[0 0 300 [400]]"),
      sized("[0 0 300 400]", "/CropBox [300 0 600 400]"),
      sized("[0 0 300 400]", "/UserUnit 2"),
      action("/S /URI /URI (https://example.com/\\056)"),
      font(`/Sample [/${"A".repeat(400)}1]`),
      linked(`${LINK} /Dest /Sample`, {
        objects: { 1: catalog("/Names <</Dests 7 0 R>>") },
      }),
      linked(`${LINK} /Dest (Sample)`),
      twoIndexes("/Encrypt 7 0 R"),
      twoIndexes("/Prev 0"),
      objects({ 4: page(6, "/Rotate 45") }),
      linked(`${LINK} /Dest [0 /Fit]`),
      linked(`${LINK} /F 2`),
      linked(`${LINK} /F 36`),
      action(`/S /URI /URI (tel:${"1".repeat(2001)})`),
      objects({ 4: page(6).replace("/F 7 0 R", "/AF 7 0 R") }),
      objects({
        4: page(6).replace("<</F 7 0 R>>", "8 0 R"),
        8: "<</AF 7 0 R>>",
      }),
      draws("<</XObject <</Metadata 8 0 R>>>>", "<<>>"),
      draws("<</ColorSpace <</AF 8 0 R>>>>", "<<>>"),
      draws("<</ExtGState <</PieceInfo 8 0 R>>>>", "<<>>"),
      draws("<</Pattern <</AF 8 0 R>>>>", "<<>>"),
      draws("<</Shading <</AF 8 0 R>>>>", "<<>>"),
      draws("<</Properties <</AF 8 0 R>>>>", "<<>>"),
      drawn("/AF 8 0 R", stream("1")),
      font("/Colorants <</AF 8 0 R>>", "<<>>"),
      font("/Sample <</VE []>>"),
      font("/Sample <</OCGs []>>"),
      font("/Sample <</EF <<>>>>"),
      font("/Sample <</Type (Sample)>>"),
      font("/Sample <</Subtype (Form)>>"),
      font("/Sample <</Subtype [/Form]>>"),
      font(`/Sample /${"A".repeat(128)}`),
      font(`/Sample /${"\xe9".repeat(43)}`),
      font(`/${"A".repeat(128)} 1`),
      kept("1", "/Filter [[/FlateDecode]]"),
      objects({ 4: page(6, "/Rotate [90]") }),
      sized("[0 0 0.9 400]"),
      sized("[0 0 300 0.9]"),
      sized("[0 0 14401 400]"),
      sized("[0 0 300 400]", "/CropBox [10 0 10.5 400]"),
      ...["/Other", "(OCMD)", "<4F434D44>", "1"].flatMap((type) => [
        font(`/Sample <</Type ${type} /VE []>>`),
        font(`/Sample <</Type ${type} /OCGs []>>`),
      ]),
      ...["(Sample)", "<4F434D44>", "1", "[/Sample]"].flatMap((kind) => [
        font(`/Sample <</Type ${kind}>>`),
        font(`/Sample <</Subtype ${kind}>>`),
        kept("1", `/Subtype ${kind}`),
      ]),
      action("/S /URI /URI [(https://example.com)]"),
      ...["0", "3", "9", "16", "[12]", "(12)"].map((predictor) =>
        kept("1", `/DecodeParms <</Predictor ${predictor}>>`),
      ),
      kept("1", "/DecodeParms [<</Predictor 16>>]"),
      shown(Buffer.from([0, 1]), "/Predictor 16"),
      shown(Buffer.from([0, 0]), "/Predictor 12 /Columns 0"),
      draws("[]"),
      draws("8 0 R", stream("")),
      draws("<</Font []>>"),
      draws("<</Font 8 0 R>>", stream("")),
      draws("<</XObject 8 0 R>>", "[]"),
      draws("<</Font <</F []>>>>"),
      draws("<</Font <</F 8 0 R>>>>", stream("")),
      draws("<</Font <</F 8 0 R>>>>", "[]"),
      draws("<</ExtGState <</F 8 0 R>>>>", stream("")),
      draws("<</Properties <</F 8 0 R>>>>", stream("")),
      draws("<</XObject 8 0 R /Font 8 0 R>>", "<</F []>>"),
      font("/Resources <</Font <</F []>>>>"),
      masked(stream("", `/BBox [0 0 50 50] ${GLASS}`)),
      masked("<</Subtype /Form>>"),
      masked("null"),
      spaced(21, 1),
      spaced(1, 21),
      write({ index: "stream" }).replace("/Predictor 12", "/Predictor 16"),
      named(647),
      ...["EmbeddedFile", "Filespec", "Action"].map((type) =>
        font(`/Sample <</Type /${type}>>`),
      ),
      objects({ 1: catalog("/Lang /Sample") }),
      objects({ 1: catalog("/Lang 8 0 R"), 8: stream("en") }),
      joined("0 0 9", "", "9 re"),
      linked("/Subtype /Link /Rect [10 10 50]"),
      linked("/Subtype /Link /Rect [10 10 50 (50)]"),
      linked(`${LINK} /Contents /Sample`),
      linked(`${LINK} /QuadPoints /Sample`),
      linked(`${LINK} /QuadPoints [${"10 ".repeat(7)} /Sample]`),
      font("/Sample /"),
      write({ index: "stream" }).replace(
        /\/DecodeParms (<<.*?>>)/,
        "/DecodeParms [$1]",
      ),
      kept("1", "/Filter [/DCTDecode] /DecodeParms <<>>"),
      kept("1", "/Filter [/DCTDecode] /DecodeParms [<<>> <<>>]"),
      font("/Sample <</LW (1)>>"),
      font("/Sample <</LW 8 0 R>>"),
      font("/Sample <</ColorSpace [/Sample [[[[1]]]]]>>"),
      kept("1", "/Width 0"),
      kept("1", `${PICTURE} /BitsPerComponent 8`),
      draws("<</XObject <</F 8 0 R>>>>", stream("")),
      draws("<</XObject <</F 8 0 R>>>>", "<</Subtype /Form>>"),
      draws("<</Pattern <</F 8 0 R>>>>", stream("", FORM)),
      draws("<</Shading <</F 8 0 R>>>>", "<<>>"),
      draws("<</Shading <</F 8 0 R>>>>", `<<${BLEND.replace("2", "4")}>>`),
      draws("<</Shading <</F 8 0 R>>>>", `<<${BLEND.replace("2", "3")}>>`),
      kept("1", `${PICTURE} /BitsPerComponent 12`),
      draws("<</ColorSpace <</F 8 0 R>>>>", "(Sample)"),
      draws("<</ColorSpace 8 0 R /Font 8 0 R>>", "<<>>"),
      draws(MASK.replace("/Luminosity", "/Sample"), stream("", LIGHT)),
      objects({ 4: page(6, "/Group <<>>") }),
      objects({ 4: page(6, "/Group <</S /Sample>>") }),
      font("/Sample <</FontFile3 8 0 R>>", stream("1", "/Subtype /Sample")),
      font("/Subtype /Type1 /Encoding 8 0 R", stream("1")),
      drawn("/a 8 0 R", stream("1", "/Filter /DCTDecode")),
    ].map((original, i) => [i + 1, original] as const),
  )("refuses an original it can't copy safely (%i)", async (_, original) => {
    await expect(clean(original)).rejects.toThrow(SignedPdfError);
  });

  it("keeps a part with a size of its own", async () => {
    const keys = "/Subtype /Form /BBox [0 0 50 50] /Matrix [1 0 0 1 0 0]";
    expect(await cleanText(kept("1", keys))).toContain(keys);
    const pattern =
      "/PatternType 1 /PaintType 1 /TilingType 1 /XStep 10 /YStep 10 /Resources <<>> /BBox [0 0 50 50]";
    expect((await clean(kept("1", pattern))).pages).toBe(2);
    for (const refused of [
      kept("1", pattern.replace("50 50", "50")),
      kept("1", `${pattern} /Matrix [1 0 0 1 0]`),
      kept("1", `${pattern} /Filter /LZWDecode`),
      kept("1", `${PICTURE} /ColorSpace /DeviceGray`),
      draws(
        "<</XObject <</F 8 0 R>> /Shading <</F 8 0 R>>>>",
        stream("", FORM),
      ),
    ]) {
      await expect(clean(refused)).rejects.toThrow(SignedPdfError);
    }
  });

  it("ends the visible part of a page where the page ends", async () => {
    const { bytes } = await clean(
      sized("[0 0 300 400]", "/CropBox [-10 20 900 390.5]"),
    );
    const [, second] = (await readPdf(bytes)).getPages();
    expect(second?.node.CropBox()?.asRectangle()).toEqual({
      x: 0,
      y: 20,
      width: 300,
      height: 370.5,
    });
  });

  it.each([
    ["a mask that is a form", masked(stream("", `${FORM} ${GLASS}`))],
    [
      "a form in the resources",
      draws("<</XObject <</F 8 0 R>>>>", stream("", FORM)),
    ],
    ["a part as it is", kept("1", "/DecodeParms <</Predictor 1>>")],
    ["a part in rows", kept("1", "/DecodeParms <</Predictor 2>>")],
    ["a part in rows of a kind", kept("1", "/DecodeParms <</Predictor 15>>")],
    ["20 blanks in a row", spaced(20, 20)],
    ["many names", named(640)],
    [
      "one name many times",
      draws(
        "<</Properties <</P 8 0 R>>>>",
        `<</List [${"/Sample ".repeat(10_000)}]>>`,
      ),
    ],
  ])("takes %s", async (_, original) => {
    expect((await clean(original)).pages).toBe(2);
  });

  // What is taken, then nearly the same, which isn't.
  const blanks = (count: number) =>
    action(`/S /URI /URI (${" ".repeat(count)}https://example.com)`);
  it("takes each way that a part can be packed", async () => {
    /** Most objects are in a stream that is packed like this. */
    const around = (how: string, change = (data: Buffer) => data) =>
      write({
        index: "packed",
        around: (data, about) =>
          stream(deflateSync(change(data)).toString("latin1"), about + how),
      });
    const FLATE = "/Filter [/FlateDecode]";
    /** Each byte in a row of its own, the last row of this kind. */
    const rows = (more = "", kind = 0) =>
      around(
        `${FLATE} /DecodeParms [<</Predictor 12 /Columns 1 ${more}>>]`,
        (data) => {
          const all = [...data].flatMap((byte) => [0, byte]);
          return Buffer.from([...all, kind, 0]);
        },
      );
    const ways =
      "LZWDecode ASCII85Decode ASCIIHexDecode RunLengthDecode DCTDecode CCITTFaxDecode JBIG2Decode";
    const kinds = ["CIDFontType0C", "OpenType"];
    for (const taken of [
      around(`${FLATE} /DecodeParms [null]`),
      rows(),
      rows("", 2),
      ...ways.split(" ").map((way) => kept("1", `/Filter /${way}`)),
      ...kinds.map((kind) =>
        font("/Sample <</FontFile3 8 0 R>>", stream("1", `/Subtype /${kind}`)),
      ),
    ]) {
      expect((await clean(taken)).pages).toBe(2);
    }
    const others = "FFilter FDecodeParms Ref CS D W H BPC I";
    for (const refused of [
      around(`${FLATE} /DecodeParms [1]`),
      ...["/FlateDecode /FlateDecode", "/LZWDecode"].map((filter) =>
        around(`/Filter [${filter}]`),
      ),
      // The sample can't be made of a page that is packed with settings.
      objects({ 6: packed("n", "/DecodeParms <<>>") }),
      rows("/Colors 1"),
      rows("/BitsPerComponent 8"),
      rows("", 1),
      rows("", 3),
      ...others.split(" ").map((key) => kept("1", `/${key} 1`)),
    ]) {
      await expect(clean(refused)).rejects.toThrow(SignedPdfError);
    }
  });

  /** Texts in pairs of digits: 64 KB together with a last one of 4. */
  const digits = (last: number) => {
    const lengths = [...Array<number>(7).fill(8 * 1024), 8 * 1024 - 4, last];
    const texts = lengths.map((length) => `<${"4".repeat(length - 2)}>`);
    return font(`/Sample [${texts.join(" ")}]`);
  };
  /** One number made from two others. */
  const PAIR = stream(
    "1111",
    "/FunctionType 0 /Domain [0 1 0 1] /Range [0 1] /Size [2 2] /BitsPerSample 8",
  );
  /** A color of one ink, with how it mixes with another. */
  const mixed = (inks: string) => {
    const hints = `/Solidities <</A 1 /I .5 /Default 1>> /PrintingOrder [/A /I] /DotGain <<${inks}>>`;
    const space = `[/DeviceN [/A] /DeviceGray 8 0 R <</Subtype /NChannel /MixingHints <<${hints}>>>>]`;
    return draws(`<</ColorSpace <</S ${space}>>>>`, `<<${TINT}>>`);
  };
  const noted = (keys: string) => draws(`<</Properties <</M <<${keys}>>>>>>`);
  const names = (state: string) =>
    draws(
      `<</Font <</LW 7 0 R /Resources 7 0 R>> /ColorSpace <</SMask /DeviceGray>> /Properties <</Width <<>>>> /ExtGState <</LW <<${state}>>>>>>`,
    );
  it.each([
    [
      "a mask by how light it is",
      draws(MASK, stream("", LIGHT)),
      draws(MASK.replace("/S /Luminosity", ""), stream("", LIGHT)),
    ],
    [
      "parts with a blank between them",
      joined("0 0 9", "", " 9 re ", "", "n"),
      joined("0 0 9", "9 re"),
    ],
    [
      "a link around some words",
      linked(
        `${LINK} /Contents (Sample) /QuadPoints [${"10 40 40 40 10 20 40 20 ".repeat(2)}]`,
      ),
      linked(`${LINK} /Contents (Sample) /QuadPoints [${"10 ".repeat(15)}]`),
    ],
    ["an address after 20 blanks", blanks(20), blanks(21)],
    [
      "a text of 64 KB",
      font(`/Sample (${"x".repeat(64 * 1024 - 2)})`),
      font(`/Sample (${"x".repeat(64 * 1024 - 1)})`),
    ],
    [
      "a text of 64 KB in pairs of digits",
      font(`/Sample <${"41".repeat(32 * 1024 - 1)}>`),
      font(`/Sample <${"41".repeat(32 * 1024)}>`),
    ],
    [
      "values in objects of their own",
      font("/Sample <</LW 8 0 R>>", "1.5"),
      font("/Sample <</LW 8 0 R>>", "/Sample"),
    ],
    [
      "a list of settings",
      kept("1", "/Filter [/FlateDecode] /DecodeParms [<<>>]"),
      kept("1", "/Filter /FlateDecode /DecodeParms [<<>>]"),
    ],
    [
      "a font file of its own kind",
      font("/Sample <</FontFile3 8 0 R>>", stream("1", "/Subtype /Type1C")),
      font("/Sample <</FontFile3 8 0 R>>", stream("1")),
    ],
    [
      "a small drawing named N",
      drawn("/N 8 0 R", stream("1")),
      drawn("/N 8 0 R", "<<>>"),
    ],
    [
      "a small drawing named CharProcs",
      drawn("/CharProcs 8 0 R", stream("1")),
      draws("<</CharProcs <</a 8 0 R>>>>", stream("1")),
    ],
    [
      "a setting named N",
      draws("<</ExtGState <</N <</LW 1>>>>>>"),
      draws("<</ExtGState <</CharProcs <</a 8 0 R>>>>>>", stream("1")),
    ],
    [
      "notes named N",
      draws("<</Properties <</N <</Width (5in)>>>>>>"),
      draws("<</Properties <</CharProcs <</a 8 0 R>>>>>>", stream("1")),
    ],
    [
      "notes without small drawings",
      noted("/Width (5in)"),
      draws("<</Properties <</M <</CharProcs <</a 8 0 R>>>>>>>>", stream("1")),
    ],
    [
      "a font with small drawings",
      drawn("/a 8 0 R", stream("1")),
      font("/Subtype /Type1 /CharProcs <</a 8 0 R>>", stream("1")),
    ],
    [
      "a setting without small drawings",
      draws("<</ExtGState <</G <</LW 1>>>>>>"),
      draws("<</ExtGState <</G <</CharProcs <</a 8 0 R>>>>>>>>", stream("1")),
    ],
    [
      "notes with a dictionary inside",
      noted("/Sample <</LW 1>>"),
      draws(
        "<</Properties <</M <</Sample <</CharProcs <</a 8 0 R>>>>>>>>>>",
        stream("1"),
      ),
    ],
    [
      "a part without small drawings",
      kept("1", ""),
      kept("1", "/CharProcs <</a 8 0 R>>"),
    ],
    [
      "notes of the same kind as such a font",
      noted("/Subtype /Type3"),
      draws(
        "<</Properties <</M <</Subtype /Type3 /CharProcs <</a 8 0 R>>>>>>>>",
        stream("1"),
      ),
    ],
    ...["Colorants", "Solidities", "DotGain"].map(
      (list): [string, string, string] => [
        `an ink named CharProcs in /${list}`,
        noted(`/${list} <</CharProcs 1>>`),
        draws(
          `<</Properties <</M <</${list} <</CharProcs <</a 8 0 R>>>>>>>>>>`,
          stream("1"),
        ),
      ],
    ),
    ["names that mean something else elsewhere", names(""), names("/LW ()")],
    ["64 KB of texts in pairs of digits", digits(4), digits(5)],
    [
      "notes about a piece of a page",
      noted("/O /Layout /Width (5in) /Matrix (a) /Sample <</LW 1>>"),
      noted("/O /Layout /Width (5in) /Matrix (a) /Sample <</LW (1)>>"),
    ],
    [
      "notes with a type of their own",
      noted("/Width (5in) /Type /Sample"),
      noted("/Width (5in) /Type /OCG"),
    ],
    ["notes with a list", noted("/Width [5]"), noted("/Width [5] /OCGs []")],
    [
      "notes with a text",
      noted("/Width (5in)"),
      noted("/Width (5in) /VE (5in)"),
    ],
    [
      "notes with resources of their own",
      noted("/Width (5in) /Resources <</Font <</LW 7 0 R>>>>"),
      noted("/Width (5in) /Resources <</Font <</LW (1)>>>>"),
    ],
    [
      "notes in an object of their own",
      draws("<</Properties <</M 8 0 R /N 8 0 R>>>>", "<</Width (5in)>>"),
      draws(
        "<</Properties <</M 8 0 R>> /ExtGState <</G 8 0 R>>>>",
        "<</Width (5in)>>",
      ),
    ],
    [
      "how inks mix",
      mixed(`/A <<${TINT}>> /I <<${TINT}>>`),
      mixed(`/A <<${TINT}>> /I <<${TINT.replace("2", "9")}>>`),
    ],
  ])("takes %s, but not nearly that", async (_, taken, refused) => {
    expect((await clean(taken)).pages).toBe(2);
    await expect(clean(refused)).rejects.toThrow(SignedPdfError);
  });

  /** The second page with a picture of 1 by 1, and one more object. */
  const pictured = (keys: string, ninth = "null") =>
    objects({
      4: page(6).replace("<</Font <</F 7 0 R>>>>", "<</XObject <</F 8 0 R>>>>"),
      8: stream("1", `${PICTURE} ${keys}`),
      9: ninth,
    });
  const state = (keys: string) => draws(`<</ExtGState <</G <<${keys}>>>>>>`);
  /** The start of a made-up profile, which says what colors it is for. */
  const profile = (kind: string) => `${"0".repeat(16)}${kind}`;
  /** The second page with these colors, and a profile of so many. */
  const colored = (space: string, n = "3", kind = KIND[Number(n[0])]) =>
    draws(
      `<</ColorSpace <</S ${space}>>>>`,
      stream(profile(kind ?? "RGB "), `/N ${n}`),
    );
  const KIND = ["", "GRAY", "", "RGB ", "CMYK"];
  const GRAY = "/BitsPerComponent 8 /ColorSpace /DeviceGray";
  const RGB = "/BitsPerComponent 8 /ColorSpace /DeviceRGB";
  const TINTED = `<<${TINT}>>`;
  const TINTED_RGB = `<<${TINT} /C0 [0 0 0] /C1 [1 1 1]>>`;
  /** A picture in these inks, made from a plain color by this function. */
  const inked = (inks: string, from: string, how: string, decode: string) =>
    pictured(
      `/BitsPerComponent 8 /ColorSpace [/DeviceN [${inks}] ${from} 9 0 R] /Decode [${decode}]`,
      how,
    );
  const light = (color: string, group = "/S /Transparency /CS /DeviceGray") =>
    draws(
      MASK.replace("/G 8", `${color} /G 8`),
      stream("", `${FORM} /Group <<${group}>>`),
    );
  it.each([
    ["a state with a width", state("/LW 9"), state("/Font [7 0 R 9]")],
    [
      "a state with a mask",
      masked(stream("", LIGHT)),
      draws("<</ExtGState <</G <</SMask 8 0 R>>>>>>", stream("1")),
    ],
    [
      "a mask with a group",
      masked(stream("", `${FORM} ${GLASS}`)),
      masked(stream("", FORM)),
    ],
    [
      "a mask by how light its colors are",
      light(""),
      light("", "/S /Transparency"),
    ],
    ["a mask with one color behind it", light("/BC [0]"), light("/BC [0 0 0]")],
    [
      "a mask in three colors",
      light("/BC [0 0 0]", "/S /Transparency /CS /DeviceRGB"),
      light("", "/S /Transparency /CS /Pattern"),
    ],
    [
      "a group with colors",
      objects({ 4: page(6, "/Group <</S /Transparency /CS /DeviceCMYK>>") }),
      objects({ 4: page(6, "/Group <</S /Transparency /CS /Sample>>") }),
    ],
    [
      "a font with a width for each letter",
      font("/FirstChar 32 /LastChar 33 /Widths [278 278]"),
      font("/FirstChar 32 /LastChar 33 /Widths [278]"),
    ],
    [
      "a list of 256 colors",
      colored(`[/Indexed /DeviceRGB 255 <${"00".repeat(768)}>]`),
      colored(`[/Indexed /DeviceRGB 256 <${"00".repeat(771)}>]`),
    ],
    [
      "a list of gray colors",
      colored("[/Indexed /DeviceGray 1 <00FF>]"),
      colored("[/Indexed /Pattern 1 <00FF>]"),
    ],
    [
      "a list of colors with its table",
      colored("[/Indexed [/ICCBased 8 0 R] 1 <000000FFFFFF>]"),
      colored("[/Indexed [/ICCBased 8 0 R] 1]"),
    ],
    [
      "a named color",
      colored(`[/Separation /Sample /DeviceGray ${TINTED}]`),
      colored(`[/Separation /Sample /Pattern ${TINTED}]`),
    ],
    [
      "a named color with its function",
      colored(`[/DeviceN [/Sample] /DeviceGray ${TINTED}]`),
      colored("[/DeviceN [/Sample] /DeviceGray]"),
    ],
    [
      "colors of a known kind",
      colored("[/Pattern]"),
      colored(`[/Sample /Sample /DeviceGray ${TINTED}]`),
    ],
    [
      "a profile of four colors",
      colored("[/ICCBased 8 0 R]", "4"),
      colored("[/ICCBased 8 0 R]", "2"),
    ],
    [
      "a profile with as many other colors",
      colored("[/ICCBased 8 0 R]", "3 /Alternate /DeviceRGB"),
      colored("[/ICCBased 8 0 R]", "3 /Alternate /DeviceGray"),
    ],
    [
      "a profile that stands on its own",
      colored("[/ICCBased 8 0 R]", "3 /Alternate /DeviceRGB"),
      colored("[/ICCBased 8 0 R]", "3 /Alternate [/ICCBased 8 0 R]"),
    ],
    [
      "colors that run into each other",
      draws("<</Shading <</F 8 0 R>>>>", `<<${BLEND}>>`),
      draws(
        "<</Shading <</F 8 0 R>>>>",
        `<<${BLEND.replace("/DeviceGray", "/Sample")}>>`,
      ),
    ],
  ])("takes %s, but not when the parts differ", async (_, taken, refused) => {
    expect((await clean(taken)).pages).toBe(2);
    await expect(clean(refused)).rejects.toThrow(SignedPdfError);
  });

  /** A shading with these parts, on the second page. */
  const shaded = (keys: string, data?: string) =>
    draws(
      "<</Shading <</F 8 0 R>>>>",
      data === undefined ? `<<${keys}>>` : stream(data, keys),
    );
  const across = (how: string, more = "/ColorSpace /DeviceGray") =>
    shaded(`/ShadingType 2 /Coords [0 0 9 9] /Function ${how} ${more}`);
  const mesh = (decode: string, more = "") =>
    shaded(
      `/ShadingType 4 /ColorSpace /DeviceRGB /BitsPerCoordinate 8 /BitsPerComponent 8 /BitsPerFlag 8 /Decode [${decode}] ${more}`,
      "1",
    );
  /** A color made by this function, which is an object of its own. */
  const made = (how: string, names = "/Sample", more = "") =>
    draws(
      `<</ColorSpace <</S [/DeviceN [${names}] /DeviceGray 8 0 R]>> ${more}>>`,
      how,
    );
  const joinedBy = (parts: string, bounds: string, encode: string) =>
    made(
      `<</FunctionType 3 /Domain [0 1] /Functions [${parts}] /Bounds [${bounds}] /Encode [${encode}]>>`,
    );
  const sampled = (keys: string, names?: string) =>
    made(stream("1111", `/FunctionType 0 /BitsPerSample 8 ${keys}`), names);
  const TWO_STEPS =
    "/FunctionType 0 /BitsPerSample 8 /Domain [0 1] /Range [0 1] /Size [2]";
  const softened = (keys: string, own = RGB) =>
    pictured(`${own} /SMask 9 0 R`, stream("1", `${PICTURE} ${GRAY} ${keys}`));
  const table = (eighth: string, last = 1) =>
    draws(
      `<</ColorSpace <</S [/Indexed /DeviceGray ${last} 8 0 R]>>>>`,
      eighth,
    );
  const listed = (text: string, last: number, from = "/DeviceGray") =>
    colored(`[/Indexed ${from} ${last} ${text}]`);
  const eight = "/BitsPerComponent 8";
  const letters = "/FirstChar 32 /LastChar 33 /Widths [278 278]";
  it.each([
    // Colors.
    [
      "a pattern in one color",
      colored("[/Pattern /DeviceGray]"),
      colored("[/Pattern /Pattern]"),
    ],
    ["a table as a text", listed("(12)", 1), listed("(1)", 1)],
    [
      "a table as a text with signs",
      listed("(\\061\\\\\\)1)", 3),
      listed("(\\061\\\\\\)1)", 4),
    ],
    [
      "a table as a text on two lines",
      listed("(1\\\n1\n1)", 3),
      listed("(1\\\n1\n1)", 4),
    ],
    ["a table in digits", listed("<00 F>", 1), listed("<00 >", 1)],
    [
      "a table in an object of its own",
      table(stream("11")),
      table(stream("1")),
    ],
    [
      "a packed table",
      table(packed("1".repeat(200)), 199),
      table(packed("1".repeat(200)), 200),
    ],
    [
      "a table for three colors",
      listed("(111111)", 1, "/DeviceRGB"),
      listed("(11111)", 1, "/DeviceRGB"),
    ],
    [
      "a table with a whole number of colors",
      listed("(11)", 1),
      listed("(11)", 0.5),
    ],
    [
      "a named color made from gray",
      colored(`[/Separation /Sample /DeviceGray ${TINTED}]`),
      colored(`[/Separation /Sample [/Indexed /DeviceGray 0 (1)] ${TINTED}]`),
    ],
    [
      "a named color made from three",
      colored(`[/Separation /Sample /DeviceRGB ${TINTED_RGB}]`),
      colored(`[/Separation /Sample /DeviceRGB ${TINTED}]`),
    ],
    [
      "a color for all inks",
      colored(`[/Separation /All /DeviceGray ${TINTED}]`),
      colored(`[/Separation /None /DeviceGray ${TINTED}]`),
    ],
    [
      "a color with a name",
      colored(`[/Separation /Sample /DeviceGray ${TINTED}]`),
      colored(`[/Separation (Sample) /DeviceGray ${TINTED}]`),
    ],
    [
      "inks in a list",
      colored(`[/DeviceN [/Sample] /DeviceGray ${TINTED}]`),
      colored(`[/DeviceN /Sample /DeviceGray ${TINTED}]`),
    ],
    // Functions.
    [
      "a function from one color to another",
      made(`<<${TINT} /C0 [0] /C1 [1]>>`),
      made(`<<${TINT} /C0 [0] /C1 [1 1]>>`),
    ],
    [
      "a function that starts at one number",
      made(`<<${TINT} /C0 [0]>>`),
      made(`<<${TINT} /C0 [0 0 0]>>`),
    ],
    [
      "a function with a range",
      made(`<<${TINT} /Range [0 1]>>`),
      made(`<<${TINT} /Range [0 1 0 1]>>`),
    ],
    [
      "a function of two parts",
      joinedBy(`${TINTED} ${TINTED}`, "0.5", "0 1 0 1"),
      joinedBy(`${TINTED} ${TINTED}`, "0.5 0.7", "0 1 0 1"),
    ],
    [
      "a function of one part",
      joinedBy(TINTED, "", "0 1"),
      joinedBy(TINTED, "", "0 1 0 1"),
    ],
    [
      "a function of the same parts",
      joinedBy(`${TINTED} ${TINTED}`, "0.5", "1 0 0 1"),
      joinedBy(`${TINTED} ${TINTED_RGB}`, "0.5", "1 0 0 1"),
    ],
    [
      "a function of other functions",
      joinedBy(TINTED, "", "1 0"),
      joinedBy("8 0 R", "", "1 0"),
    ],
    [
      "a function that turns its steps around",
      sampled("/Domain [0 1] /Range [0 1] /Size [2] /Encode [1 0]"),
      sampled("/Domain [0 1] /Range [0 1] /Size [2] /Encode [1 0 1 0]"),
    ],
    [
      "a function that turns its colors around",
      sampled("/Domain [0 1] /Range [0 1] /Size [2] /Decode [1 0]"),
      sampled("/Domain [0 1] /Range [0 1] /Size [2] /Decode [1 0 1 0]"),
    ],
    [
      "a function with its own steps",
      made(stream("1111", TWO_STEPS)),
      made(`<<${TWO_STEPS}>>`),
    ],
    [
      "a function that gives one number",
      sampled("/Domain [0 1] /Range [0 1] /Size [2]"),
      sampled("/Domain [0 1] /Range [0 1 0 1] /Size [2]"),
    ],
    ...["BG", "BG2", "UCR", "UCR2"].map((key): [string, string, string] => [
      `a state with its own ${key}`,
      state(`/${key} ${TINTED}`),
      state(`/${key} ${TINTED_RGB}`),
    ]),
    ...["TR", "TR2"].map((key): [string, string, string] => [
      `a state with a ${key} that has a name`,
      state(`/${key} /Identity`),
      state(`/${key} ${TINTED}`),
    ]),
    [
      "a state with one curve for black",
      state(`/BG2 ${TINTED}`),
      state(`/BG2 [${TINTED}]`),
    ],
    [
      "a mask with a curve that has a name",
      light("/TR /Identity"),
      light(`/TR ${TINTED}`),
    ],
    // Colors that run into each other.
    ["one function for gray", across(TINTED), across(TINTED_RGB)],
    [
      "a function for each color",
      across(`[${TINTED} ${TINTED} ${TINTED}]`, "/ColorSpace /DeviceRGB"),
      across(`[${TINTED} ${TINTED}]`, "/ColorSpace /DeviceRGB"),
    ],
    [
      "a list of one function",
      across(`[${TINTED}]`),
      across(`[${TINTED_RGB}]`),
    ],
    [
      "a color behind it",
      across(TINTED, "/ColorSpace /DeviceGray /Background [1]"),
      across(TINTED, "/ColorSpace /DeviceGray /Background [1 1 1]"),
    ],
    [
      "gray that runs",
      across(TINTED),
      across(TINTED, "/ColorSpace [/Indexed /DeviceGray 0 (1)]"),
    ],
    [
      "corners with three colors",
      mesh("0 9 0 9 0 1 0 1 0 1"),
      mesh("0 9 0 9 0 1"),
    ],
    [
      "corners with one number",
      mesh("0 9 0 9 0 1", `/Function ${TINTED_RGB}`),
      mesh("0 9 0 9 0 1 0 1 0 1", `/Function ${TINTED_RGB}`),
    ],
    // Pictures.
    // Taken: a state with no picture in it. Refused: one that is a picture.
    [
      "a picture that is one",
      state("/Type /ExtGState"),
      state(`${PICTURE} ${GRAY}`),
    ],
    // Fonts.
    [
      "a font that names its first letter",
      font(letters),
      font(letters.replace("/FirstChar 32", "")),
    ],
    [
      "a font that names its last letter",
      font(letters),
      font(letters.replace("/LastChar 33", "")),
    ],
  ])(
    "takes %s, and refuses parts that don't fit",
    async (_, taken, refused) => {
      expect((await clean(taken)).pages).toBe(2);
      await expect(clean(refused)).rejects.toThrow(SignedPdfError);
    },
  );

  /** The second page with these colors under a name that has a meaning. */
  const standing = (name: string, space: string, more = "") =>
    draws(`<</ColorSpace <<${more} /${name} ${space}>>>>`, "[/DeviceRGB]");
  /** Colors with a white of their own. */
  const [CAL_GRAY, CAL_RGB, LAB] = ["CalGray", "CalRGB", "Lab"].map(
    (kind) => `[/${kind} <</WhitePoint [0.9 1 1]>>]`,
  ) as [string, string, string];
  const grouped = (space: string) =>
    objects({
      4: page(6, `/Group <</S /Transparency /CS ${space}>>`),
      8: stream(profile("RGB "), "/N 3"),
    });
  const lit = (space: string) => light("", `/S /Transparency /CS ${space}`);
  /** A function that holds its colors in a table, and gives three numbers. */
  const tabled = (data: string, keys: string, range = "0 1 0 1 0 1") =>
    draws(
      "<</ColorSpace <</S [/Separation /Sample /DeviceRGB 8 0 R]>>>>",
      stream(data, `/FunctionType 0 /Domain [0 1] /Range [${range}] ${keys}`),
    );
  const LONG = "/Size [2] /BitsPerSample 8";
  const STEPS = "/FunctionType 0 /Domain [0 1] /Range [0 1] /BitsPerSample 8";
  const steps = (size: string, keys = STEPS) =>
    made(stream("1111", `${keys} /Size [${size}]`));
  const surface = (how: string, keys = "") =>
    draws(
      `<</Shading <</F <</ShadingType 1 /ColorSpace /DeviceGray /Function 8 0 R ${keys}>>>>>>`,
      how,
    );
  const three = `${TINTED} ${TINTED} ${TINTED}`;
  const noting = (inks: string, note: string) =>
    colored(`[/DeviceN [${inks}] /DeviceGray ${TINTED} <<${note}>>]`);
  const ink = (space: string) =>
    `/Colorants <</A [/Separation /A ${space} ${TINTED}]>>`;
  /** An ink with a color of which one part stands on its own. */
  const inkInParts = (part: string, space: string) =>
    draws(
      `<</ColorSpace <</S [/DeviceN [/A] /DeviceGray ${TINTED} <<${ink(space)}>>]>>>>`,
      part,
    );
  const PROFILE = "[/ICCBased 8 0 R]";
  const INNER = "[/ICCBased 9 0 R]";
  it.each<[string, string, ...string[]]>([
    // Colors in place of the plain ones.
    [
      "other colors for gray",
      standing("DefaultGray", "/DeviceGray"),
      standing("DefaultGray", CAL_GRAY),
      standing("DefaultGray", "/DeviceRGB"),
      standing("DefaultGray", "[/Indexed /DeviceGray 1 (11)]"),
      standing("DefaultGray", "[/Pattern]"),
    ],
    [
      "other colors for three",
      standing("DefaultRGB", "8 0 R"),
      standing("DefaultRGB", "/DeviceGray"),
      standing("DefaultRGB", CAL_RGB),
      standing("DefaultRGB", LAB),
    ],
    [
      "other colors for four",
      standing("DefaultCMYK", "/DeviceCMYK"),
      standing("DefaultCMYK", "8 0 R"),
    ],
    [
      "colors that have a second name",
      standing("DefaultRGB", "8 0 R", "/A 8 0 R"),
      standing("DefaultGray", "8 0 R", "/A 8 0 R"),
    ],
    [
      "a drawing with the name of a color",
      draws("<</XObject <</DefaultGray 8 0 R>>>>", stream("", FORM)),
      standing("DefaultGray", "/DeviceCMYK"),
    ],
    // The colors of a group.
    [
      "a group in gray",
      grouped("/DeviceGray"),
      grouped("[/Indexed /DeviceGray 1 (11)]"),
      grouped(CAL_GRAY),
    ],
    [
      "a group in three colors",
      grouped("/DeviceRGB"),
      grouped(CAL_RGB),
      grouped(LAB),
      grouped("/Pattern"),
    ],
    [
      "a mask in the colors of a screen",
      lit("/DeviceRGB"),
      lit("[/Indexed /DeviceGray 1 (11)]"),
      lit(CAL_RGB),
    ],
    [
      "a mask in gray",
      lit("/DeviceGray"),
      lit(`[/Separation /Sample /DeviceGray ${TINTED}]`),
    ],
    // Colors with a white of their own, wherever a color can stand.
    [
      "a table of three plain colors",
      listed("(111)", 0, "/DeviceRGB"),
      listed("(111)", 0, "[/Indexed /DeviceGray 0 (1)]"),
      listed("(111)", 0, CAL_RGB),
      listed("(111)", 0, LAB),
    ],
    [
      "a pattern in one plain color",
      colored("[/Pattern /DeviceGray]"),
      colored(`[/Pattern ${CAL_GRAY}]`),
    ],
    [
      "an ink made from a plain color",
      colored(`[/Separation /Sample /DeviceGray ${TINTED}]`),
      colored(`[/Separation /Sample ${CAL_GRAY} ${TINTED}]`),
      colored(`[/DeviceN [/Sample] ${CAL_GRAY} ${TINTED}]`),
    ],
    [
      "a shading in a plain color",
      across(TINTED),
      across(TINTED, `/ColorSpace ${CAL_GRAY}`),
    ],
    [
      "inks with a note on their colors",
      noting("/Lab", `${ink("/DeviceGray")} /Sample [/Labels <<>>]`),
      noting("/Lab", `${ink("/DeviceGray")} /Sample [/Lab <<>>]`),
      noting("/Lab", ink(CAL_GRAY)),
      noting("/Lab", ink(LAB)),
      noting("/Lab", ink("[/CalGray <<>>]")),
      inkInParts("/Lab", "[8 0 R <<>>]"),
      inkInParts("<<>>", "[/Lab 8 0 R]"),
      noting("/Lab", `/Process <</ColorSpace ${CAL_RGB} /Components [/A]>>`),
    ],
    // How many parts a color has.
    ...[
      ["/DeviceGray"],
      ["/Pattern /DeviceGray"],
      ["/ICCBased 8 0 R"],
      ["/Indexed /DeviceGray 1 (11)"],
      [`/Separation /Sample /DeviceGray ${TINTED}`],
      [`/DeviceN [/Sample] /DeviceGray ${TINTED} <<>>`],
    ].map(([space = ""]): [string, string, string] => [
      `${space.split(" ")[0]} with all its parts`,
      colored(`[${space}]`),
      colored(`[${space} 1]`),
    ]),
    [
      "a table with a return that is spelled out",
      listed("(1\\r1)", 2),
      listed("(1\\\r1)", 1),
    ],
    [
      "a table with a plain line end",
      listed("(1\n1)", 2),
      listed("(1\r\n1)", 2),
    ],
    // Profiles.
    [
      "a profile for three colors",
      colored(PROFILE, "3", "RGB "),
      colored(PROFILE, "3", "CMYK"),
    ],
    [
      "a profile for plain colors",
      colored(PROFILE, "3", "RGB "),
      colored(PROFILE, "3", "Lab "),
      colored(PROFILE, "3", "Sample"),
    ],
    [
      "a profile with a whole number of colors",
      colored(PROFILE, "3"),
      colored(PROFILE, "3.0"),
    ],
    [
      "a profile for gray",
      colored(PROFILE, "1", "GRAY"),
      colored(PROFILE, "1", "RGB "),
    ],
    [
      "a packed profile",
      draws(
        `<</ColorSpace <</S ${PROFILE}>>>>`,
        packed(profile("CMYK"), "/N 4"),
      ),
      colored(PROFILE, "4", "RGB "),
    ],
    [
      "a profile with a range for each color",
      colored(PROFILE, "3 /Range [0 1 0 1 0 1]"),
      colored(PROFILE, "3 /Range [0 1]"),
      colored(PROFILE, "3 /Range [0 1 0 1 1 0]"),
    ],
    [
      "a profile with ranges from 0 to 1",
      colored(PROFILE, "3 /Range [0 1 0.0 1.0 0 1]"),
      colored(PROFILE, "3 /Range [0 1 0 1 0 2]"),
      colored(PROFILE, "3 /Range [0 1 0 0.9 0 1]"),
      colored(PROFILE, "3 /Range [-1 1 0 1 0 1]"),
    ],
    // States.
    [
      "a state with a mode that the format names",
      state("/BM /Multiply"),
      state("/BM /Sample"),
      state("/BM [/Multiply /Normal]"),
    ],
    [
      "a state with a curve that changes nothing",
      state("/TR /Identity"),
      state("/TR /Default"),
      state("/TR /Sample"),
    ],
    [
      "a state with the usual curve",
      state("/TR2 /Default"),
      state("/TR2 /Sample"),
    ],
    // Functions.
    [
      "a function of a kind that is known",
      made(TINTED),
      made(stream("{}", "/FunctionType 4 /Domain [0 1] /Range [0 1]")),
    ],
    ["a function with all its steps", steps("4"), steps("5"), steps("0")],
    [
      "a function that says its kind",
      steps("4"),
      steps("4", STEPS.replace("/FunctionType 0", "")),
      steps("4", STEPS.replace("/FunctionType 0", "/FunctionType null")),
      steps("5", STEPS.replace("/FunctionType 0", "")),
      made(stream("{pop}", "/Domain [0 1] /Range [0 1]")),
    ],
    [
      "a function with small steps",
      steps("8", STEPS.replace("8", "4")),
      steps("9", STEPS.replace("8", "4")),
    ],
    [
      "a function with large steps",
      steps("2", STEPS.replace("8", "16")),
      steps("2", STEPS.replace("8", "12")),
      steps("1", STEPS.replace("8", "24")),
      steps("1", STEPS.replace("8", "32")),
    ],
    [
      "a function with steps in one direction",
      sampled("/Domain [0 1] /Range [0 1] /Size [4]"),
      sampled("/Domain [0 1] /Range [0 1] /Size [2 2]"),
      sampled("/Domain [0 1 0 1] /Range [0 1] /Size [2 2]", "/A /B"),
      sampled("/Domain [0 1 0 1] /Range [0 1] /Size [2 3]", "/A /B"),
      sampled("/Domain [0 1 0 1] /Range [0 1] /Size [2]", "/A /B"),
    ],
    [
      "one ink from one number",
      made(TINTED, "/A"),
      made(TINTED, "/A /B"),
      made(PAIR, "/A"),
      made(PAIR, "/A /B"),
    ],
    [
      "an ink that has a color",
      made(TINTED, "/Sample"),
      made(TINTED, "/None"),
      made(PAIR, "/None /None"),
      made(PAIR, "/None /Sample"),
    ],
    [
      "a function with steps for three colors",
      tabled("111111", LONG),
      tabled("11111", LONG),
    ],
    [
      "a function with packed steps",
      made(packed("1".repeat(200), `${STEPS} /Size [200]`)),
      made(packed("1".repeat(200), `${STEPS} /Size [201]`)),
    ],
    [
      "a function of three parts in a row",
      joinedBy(three, "0.5 0.7", "0 1 0 1 0 1"),
      joinedBy(three, "0.7 0.5", "0 1 0 1 0 1"),
      joinedBy(three, "0.5 0.5", "0 1 0 1 0 1"),
    ],
    [
      "a function of two parts that share its numbers",
      joinedBy(`${TINTED} ${TINTED}`, "0.5", "0 1 0 1"),
      joinedBy(`${TINTED} ${TINTED}`, "1.5", "0 1 0 1"),
      joinedBy(`${TINTED} ${TINTED}`, "0", "0 1 0 1"),
    ],
    [
      "a function that takes numbers that go up",
      made(TINTED),
      made(TINTED.replace("[0 1]", "[1 0]")),
      steps("4", STEPS.replace("[0 1]", "[1 0]")),
    ],
    [
      "a function that gives numbers that go up",
      made(`<<${TINT} /Range [0 1]>>`),
      made(`<<${TINT} /Range [1 0]>>`),
      tabled("111111", LONG, "0 1 1 0 0 1"),
    ],
    [
      "a function with limits from 0 to 1",
      made(`<<${TINT} /Range [0 1]>>`),
      made(`<<${TINT} /Range [0 0.5]>>`),
      made(`<<${TINT} /Range [0.5 1]>>`),
      made(`<<${TINT} /Range [0 2]>>`),
    ],
    [
      "a function that takes a number from 0 to 1",
      made(TINTED),
      made(TINTED.replace("[0 1]", "[0 0.5]")),
      made(TINTED.replace("[0 1]", "[0.5 1]")),
      made(TINTED.replace("[0 1]", "[0 2]")),
    ],
    [
      "a function of parts with limits from 0 to 1",
      joinedBy(TINTED, "", "0 1] /Range [0 1"),
      joinedBy(TINTED, "", "0 1] /Range [0 0.5"),
      joinedBy(TINTED, "", "0 1] /Range [0 2"),
    ],
    // Colors that run into each other.
    [
      "colors that run from low to high",
      across(TINTED, "/ColorSpace /DeviceGray /Domain [0 1]"),
      across(TINTED, "/ColorSpace /DeviceGray /Domain [1 0]"),
    ],
    [
      "colors along a line, not on a surface",
      across(TINTED),
      surface(PAIR),
      surface(TINTED),
      surface(PAIR, "/Domain [0 1 0 1]"),
      surface(PAIR, "/Domain [0 1 1 0]"),
    ],
  ])("takes %s, and refuses nearly the same", async (_, taken, ...others) => {
    expect((await clean(taken)).pages).toBe(2);
    for (const refused of others) {
      await expect(clean(refused)).rejects.toThrow(SignedPdfError);
    }
  });

  it.each<[string, ...string[]]>([
    [
      "a picture of one color",
      kept("1", `${PICTURE} /ImageMask true`),
      kept("1", `${PICTURE} /ImageMask false`),
    ],
    [
      "a picture that says its own colors",
      kept("1", `${PICTURE} /Filter /JPXDecode`),
      kept("1", `${PICTURE} /Filter /DCTDecode`),
    ],
    [
      "a picture behind a picture of one color",
      pictured(
        `${GRAY} /Mask 9 0 R`,
        stream("1", `${PICTURE} /ImageMask true`),
      ),
      pictured(`${GRAY} /Mask 9 0 R`, stream("1", `${PICTURE} ${GRAY}`)),
    ],
    [
      "a picture behind one that says what it is",
      pictured(
        `${GRAY} /Mask 9 0 R`,
        stream("1", `${PICTURE} /ImageMask true`),
      ),
      pictured(
        `${GRAY} /Mask 9 0 R`,
        stream("1", "/Width 1 /Height 1 /ImageMask true"),
      ),
    ],
    [
      "a picture behind a gray one",
      pictured(`${RGB} /SMask 9 0 R`, stream("1", `${PICTURE} ${GRAY}`)),
      pictured(`${RGB} /SMask 9 0 R`, stream("1", `${PICTURE} ${RGB}`)),
    ],
    [
      "a picture that says it has no mask",
      pictured(`${GRAY} /SMask /None`),
      pictured(
        `${GRAY} /SMask <</S /Alpha /G 9 0 R>>`,
        stream("", `${FORM} ${GLASS}`),
      ),
    ],
    [
      "a picture turned from dark to light",
      pictured(`${GRAY} /Decode [1 0]`),
      pictured(`${GRAY} /Decode [0 1 0 1]`),
    ],
    [
      "a picture with a range for each color",
      pictured(`${RGB} /Decode [0 1 0 1 1 0]`),
      pictured(`${RGB} /Decode [0 1 0 1 1 1]`),
    ],
    [
      "a picture of one color, turned around",
      pictured("/ImageMask true /Decode [1 0]"),
      pictured("/ImageMask true /Filter /JPXDecode"),
    ],
    [
      "a picture of one color with a plain range",
      pictured("/ImageMask true /Decode [1.0 0]"),
      pictured("/ImageMask true /Decode [1 0.5]"),
    ],
    [
      "a picture of one color with one range",
      pictured("/ImageMask true /Decode [0 1]"),
      pictured("/ImageMask true /Decode [0 1 0 1]"),
    ],
    [
      "a picture behind another picture",
      pictured(`${RGB} /SMask 9 0 R`, stream("11", `${PICTURE} ${GRAY}`)),
      pictured(`${RGB} /SMask 9 0 R`, stream("11", `${FORM} ${GRAY}`)),
    ],
    [
      "a picture of one color without colors",
      pictured("/ImageMask true /BitsPerComponent 1"),
      pictured("/ImageMask true /BitsPerComponent 1 /ColorSpace /DeviceGray"),
    ],
    [
      "a picture without one of its colors",
      pictured(`${RGB} /Mask [0 255 0 255 0 255]`),
      pictured(`${RGB} /Mask [0 255]`),
    ],
    [
      "a picture without its lightest color",
      pictured(`${GRAY} /Mask [255 255]`),
      pictured(`${GRAY} /Mask [255 256]`),
    ],
    [
      "a picture of 70 million dots",
      kept("1", `/Subtype /Image /Width 70000000 /Height 1 ${GRAY}`),
      kept("1", `/Subtype /Image /Width 70000001 /Height 1 ${GRAY}`),
    ],
    [
      "a picture with colors",
      pictured(GRAY),
      pictured("/BitsPerComponent 8 /ColorSpace /Pattern"),
    ],
    [
      "a picture with settings for one color",
      pictured(`${GRAY} /DecodeParms <</Colors 1>>`),
      pictured(`${GRAY} /DecodeParms <</Colors 0>>`),
    ],
    [
      "a picture with a range inside its own",
      pictured(`${GRAY} /Decode [0.2 0.8]`),
      pictured(`${GRAY} /Decode [0 1.5]`),
    ],
    [
      "a picture with a range from 0",
      pictured(`${GRAY} /Decode [0 1]`),
      pictured(`${GRAY} /Decode [-1 1]`),
    ],
    [
      "a picture with a list of colors",
      pictured(
        `${eight} /ColorSpace [/Indexed /DeviceGray 1 (11)] /Decode [0 255]`,
      ),
      pictured(
        `${eight} /ColorSpace [/Indexed /DeviceGray 1 (11)] /Decode [0 256]`,
      ),
    ],
    [
      "a picture of one color on its own",
      pictured("/ImageMask true", stream("1", `${PICTURE} /ImageMask true`)),
      pictured(
        "/ImageMask true /Mask 9 0 R",
        stream("1", `${PICTURE} /ImageMask true`),
      ),
    ],
    [
      "a picture of one color that is not soft",
      pictured("/ImageMask true", stream("1", `${PICTURE} ${GRAY}`)),
      pictured(
        "/ImageMask true /SMask 9 0 R",
        stream("1", `${PICTURE} ${GRAY}`),
      ),
    ],
    ["a soft picture", softened(""), softened("/Mask [0 1]")],
    ["a soft picture on its own", softened(""), softened("/SMask /None")],
    [
      "a soft picture over three colors",
      softened("/Matte [0 0 0]"),
      softened("/Matte [0]"),
    ],
    [
      "a soft picture over the colors it names",
      softened("/Matte [0 0 0]"),
      softened("/Matte [0]", "/Filter /JPXDecode"),
    ],
    [
      "a picture in three plain colors",
      pictured(`${RGB} /Decode [0 1 0 1 0 1]`),
      pictured(`${RGB} /Decode [0 100 -100 100 -100 100]`),
      pictured(`${eight} /ColorSpace ${LAB} /Decode [0 1 0 1 0 1]`),
      pictured(`${eight} /ColorSpace ${LAB} /Decode [0 100 -100 100 -100 100]`),
    ],
    [
      "a picture in a named color",
      inked("/A", "/DeviceRGB", TINTED_RGB, "0 1"),
      inked("/A", "/DeviceRGB", TINTED_RGB, "0 1 0 1 0 1"),
      inked("/A /B", "/DeviceGray", PAIR, "0 1"),
      inked("/A /B", "/DeviceGray", PAIR, "0 1 0 1"),
    ],
    // How many numbers each kind of color has, and those of a mask.
    ...["/DeviceGray", "/DeviceRGB", "/DeviceCMYK"].map(
      (space): [string, ...string[]] => [
        `a picture in ${space} with any range`,
        ...[1, 2, 3, 4].map((count) =>
          pictured(
            `${eight} /ColorSpace ${space} /Decode [${"0 1 ".repeat(count)}]`,
          ),
        ),
      ],
    ),
    [
      "a picture that says its own colors, without some",
      pictured("/Filter /JPXDecode /Mask [0 65535]"),
      pictured("/Filter /JPXDecode /Mask [0 65536]"),
    ],
  ])("refuses %s, like every picture", async (_, ...pictures) => {
    for (const picture of pictures) {
      await expect(clean(picture)).rejects.toThrow(SignedPdfError);
    }
  });

  it("takes no color with a white of its own", async () => {
    const white = (numbers: string, more = "") =>
      `<</WhitePoint [${numbers}] ${more}>>`;
    const own = (more: string) => white("0.9 1 1", more);
    for (const space of [
      "/CalRGB",
      "/CalGray <<>>",
      `/CalGray ${own("")}`,
      `/CalGray ${own("/Gamma 2")}`,
      `/CalGray ${white("0 1 1")}`,
      `/CalRGB ${own("")}`,
      `/CalRGB ${white("0.9 0.9 1")}`,
      `/CalRGB ${white("0.9 1 0.1")}`,
      `/CalRGB ${white("0.9 1 0")}`,
      `/CalRGB ${own("/Gamma [2 2 2]")}`,
      `/CalRGB ${own("/Gamma 2")}`,
      `/CalRGB ${own("/Matrix [1 0 0 0 1 0 0 0 1]")}`,
      `/CalRGB ${own("/Matrix [1 0 0 1 0 0]")}`,
      "/Lab <</Range [0 1 0 1]>>",
      `/Lab ${own("")}`,
      `/Lab ${own("/Range [-9 9 -9 9]")}`,
      `/Lab ${own("/Range [-9 9]")}`,
      `/Lab ${own("/Range [-9 9 9 -9]")}`,
    ]) {
      const refused = clean(colored(`[${space}]`));
      await expect(refused, space).rejects.toThrow(SignedPdfError);
    }
  });

  it("counts in less usual files too", async () => {
    const written = (one: string) =>
      draws(
        `<</ColorSpace <</S [/Separation /Sample /DeviceGray <<${TINT.replace("[0 1]", "[0 8 0 R]")}>>]>>>>`,
        one,
      );
    const tinted = (keys: string) =>
      colored(`[/Separation /Sample /DeviceCMYK <<${TINT} ${keys}>>]`);
    const four = "[0 0 0 0]";
    const nested = (part: string) =>
      draws(
        "<</ColorSpace <</S [/Separation /Sample /DeviceGray <</FunctionType 3 /Domain [0 1] /Functions [8 0 R] /Bounds [] /Encode [0 1]>>]>>>>",
        part,
      );
    const few = (most: number) =>
      pictured(
        `/BitsPerComponent 4 /ColorSpace [/Indexed /DeviceGray 1 (11)] /Decode [0 ${most}]`,
      );
    for (const taken of [
      written("1"),
      listed("(\\12\\1\\012)", 2),
      tinted(`/C0 ${four} /C1 ${four}`),
      nested(TINTED),
    ]) {
      expect((await clean(taken)).pages).toBe(2);
    }
    for (const refused of [
      written("0"),
      steps("0"),
      font("/FirstChar 0 /Widths [700]"),
      font("/LastChar 1 /Widths [700 700]"),
      listed("/abcd", 1),
      listed("(\\12\\1\\012)", 3),
      tinted(`/C0 ${four}`),
      tinted(`/C1 ${four}`),
      nested(PAIR),
      few(15),
      few(200),
    ]) {
      await expect(clean(refused)).rejects.toThrow(SignedPdfError);
    }
  });

  it("takes a pattern in a list of named colors with a profile", async () => {
    const named = `[/Separation /Sample [/ICCBased 8 0 R] ${TINTED_RGB}]`;
    const original = colored(`[/Pattern [/Indexed ${named} 1 <00FF>]]`);
    expect((await clean(original)).pages).toBe(2);
    expect((await clean(colored("[/ICCBased 8 0 R]", "1"))).pages).toBe(2);
    for (const refused of [
      colored("[/ICCBased 8 0 R]", "5"),
      draws("<</ColorSpace <</S [/ICCBased 8 0 R]>>>>", "<</N 3>>"),
    ]) {
      await expect(clean(refused)).rejects.toThrow(SignedPdfError);
    }
  });

  it.each<[string, string, string]>([
    [
      "one number",
      colored(PROFILE, "1 /Alternate [/DeviceGray]"),
      "/S /DeviceGray",
    ],
    ["three numbers", colored(PROFILE), "/S /DeviceRGB"],
    ["four numbers", colored(PROFILE, "4"), "/S /DeviceCMYK"],
    [
      "a list",
      colored("[/Indexed [/ICCBased 8 0 R] 1 <000000FFFFFF>]"),
      "[/Indexed /DeviceRGB 1",
    ],
    ["a group", grouped(PROFILE), "/CS /DeviceRGB"],
    [
      "a drawing",
      objects({
        4: page(6).replace("<</Font", "<</XObject <</X 8 0 R>> /Font"),
        8: stream("", `${FORM} /Group <</S /Transparency /CS ${INNER}>>`),
        9: stream(profile("RGB "), "/N 3"),
      }),
      "/CS /DeviceRGB",
    ],
  ])(
    "writes the colors of %s with a profile as plain ones",
    async (_, original, plain) => {
      const text = await cleanText(original);
      expect(text).toContain(plain);
      expect(text).not.toContain("/ICCBased");
    },
  );

  it("leaves out what stands in place of plain colors", async () => {
    const text = await cleanText(standing("DefaultRGB", "8 0 R"));
    expect(text).not.toMatch(/DefaultRGB|ICCBased/);
  });

  it("takes the strength of each ink", async () => {
    const inks = "/Solidities <</K .5 /Sample 1>>";
    expect(await cleanText(font(`/Sample <<${inks}>>`))).toContain(inks);
  });

  it("takes a number with 40 decimals", async () => {
    const number = (count: number) => font(`/Sample 0.${"1".repeat(count)}`);
    expect(await cleanText(number(40))).toContain(`0.${"1".repeat(40)}`);
    await expect(clean(number(41))).rejects.toThrow(SignedPdfError);
    const bare = (count: number) => font(`/Sample .${"1".repeat(count)}`);
    expect(await cleanText(bare(40))).toContain(`.${"1".repeat(40)}`);
    await expect(clean(bare(41))).rejects.toThrow(SignedPdfError);
  });

  it("takes 150 pages that share a long profile", async () => {
    const long = stream(profile("RGB ").padEnd(300_000, "0"), "/N 3");
    const colors = "<</ColorSpace <</S [/ICCBased 8 0 R]>>>>";
    const sharing = page(5).replace("<</Font <</F 7 0 R>>>>", colors);
    const all = Array.from({ length: 150 }, (_, i) => [100 + i, sharing]);
    const original = many(150, "", { ...Object.fromEntries(all), 8: long });
    expect((await clean(original)).pages).toBe(150);
  });

  it("keeps the values of a paper with fonts, a mask and patterns", async () => {
    const colors = `[/Separation /Sample /DeviceGray <<${TINT} /C0 [1] /C1 [0]>>]`;
    const four =
      "/Domain [0 1] /Range [0 1] /Size [2] /BitsPerSample 8 /Encode [0 1]";
    const resources = `<<
      /Font <</F 7 0 R /T 10 0 R /C 13 0 R>>
      /ExtGState <</G <</Type /ExtGState /ca .5 /CA 1 /BM /Multiply /LW 2 /SMask <</Type /Mask /S /Luminosity /G 8 0 R /BC [0]>>>>>>
      /XObject <</M 8 0 R>>
      /Pattern <</P 18 0 R /B 19 0 R>>
      /Shading <</S 20 0 R>>
      /ColorSpace <</S ${colors} /I [/Indexed /DeviceRGB 1 <000000FF0000>]>>
      /Properties <</P <</Lang (en-US)>>>> /ProcSet [/PDF /Text]>>`;
    const rich: Objects = {
      4: page(6, "/Group <</S /Transparency /CS /DeviceRGB /I true>>").replace(
        "<</Font <</F 7 0 R>>>>",
        "9 0 R",
      ),
      6: stream(
        "BT /F 12 Tf 50 200 Td (Page 2) Tj /T 20 Tf (aa) Tj /C 12 Tf <0001> Tj ET /G gs /Pattern cs /P scn 150 40 60 60 re f /B scn 220 40 60 60 re f /S cs .5 scn 150 120 60 60 re f q 40 300 200 60 re W n /S sh Q",
      ),
      7: "<</Type /Font /Subtype /TrueType /BaseFont /Helvetica /FirstChar 32 /LastChar 33 /Widths [278 278.5] /FontDescriptor 12 0 R /Encoding <</Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [32 /space /exclam]>>>>",
      8: stream(
        "0 g 0 0 300 400 re f 1 g 0 0 300 250 re f",
        "/Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 300 400] /Matrix [1 0 0 1 0 0] /Group <</S /Transparency /CS /DeviceGray>> /Resources <<>>",
      ),
      9: resources,
      10: "<</Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs <</a 11 0 R>> /Encoding <</Differences [97 /a]>> /FirstChar 97 /LastChar 97 /Widths [1000] /Resources <<>>>>",
      11: stream("1000 0 0 0 750 750 d1 0 0 750 750 re f"),
      12: "<</Type /FontDescriptor /FontName /Helvetica /Flags 32 /FontBBox [-166 -225 1000 931] /ItalicAngle 0 /Ascent 718 /Descent -207 /CapHeight 718 /StemV 88 /MissingWidth 278>>",
      13: "<</Type /Font /Subtype /Type0 /BaseFont /Sample /Encoding /Identity-H /DescendantFonts [14 0 R] /ToUnicode 15 0 R>>",
      14: "<</Type /Font /Subtype /CIDFontType2 /BaseFont /Sample /CIDSystemInfo <</Registry (Adobe) /Ordering (Identity) /Supplement 0>> /DW 1000 /W [0 [500 600] 7 9 500] /CIDToGIDMap /Identity /FontDescriptor 12 0 R>>",
      15: stream("1 begincodespacerange <0000> <FFFF> endcodespacerange"),
      18: stream(
        "1 0 0 rg 0 0 5 5 re f",
        "/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources <<>>",
      ),
      19: "<</PatternType 2 /Shading 20 0 R /Matrix [1 0 0 1 0 0]>>",
      20: "<</ShadingType 2 /ColorSpace /DeviceGray /Coords [40 0 280 0] /Extend [true false] /Function 21 0 R>>",
      21: `<</FunctionType 3 /Domain [0 1] /Bounds [.5] /Encode [0 1 0 1] /Functions [<<${TINT} /C0 [0] /C1 [1]>> 22 0 R]>>`,
      22: stream("\x00\xff", `/FunctionType 0 ${four}`),
    };
    const text = await cleanText(objects(rich));
    for (const [n, body] of Object.entries(rich)) {
      // Without the numbers of other objects, which are new, and the blanks.
      const same = (one: string) =>
        one.replace(/\d+ 0 R/g, "").replace(/\s+/g, "");
      if (Number(n) > 4) expect(same(text)).toContain(same(body).slice(0, 80));
    }
    // The same paper with a picture is refused, and with one value of another kind.
    for (const [n, from, to] of [
      [7, "278.5", "/Sample"],
      [8, "/S /Transparency", "/S /Sample"],
      [8, "/Resources <<>>", "/Resources <</XObject <</I 16 0 R>>>>"],
      [9, "/ca .5", "/ca 5"],
      [10, "/FirstChar 97", ""],
      [12, "/StemV 88", "/StemV true"],
      [14, "[500 600]", "[500 ()]"],
      [18, "/XStep 10", "/XStep 0"],
      [20, "[40 0 280 0]", "[40 0 280]"],
      [22, "/Size [2]", ""],
    ] as const) {
      const other: Objects = {
        ...{ ...rich, 16: stream("1", `${PICTURE} ${GRAY}`) },
        [n]: rich[n]?.replace(from, to) ?? "",
      };
      expect(other[n]).not.toBe(rich[n]);
      await expect(clean(objects(other)), from).rejects.toThrow(SignedPdfError);
    }
  });

  it("takes a page of the largest size", async () => {
    const text = await cleanText(sized("[0 0 14400 14400]"));
    expect(text).toContain("/MediaBox [0 0 14400 14400]");
  });

  it("takes a table that names a stream as its second index", async () => {
    expect((await clean(twoIndexes(""))).pages).toBe(2);
    // A place in the middle of a number isn't the place of an object.
    const original = objects({ 17: ORDINARY[7] ?? "" });
    const place = (at: number) => String(at).padStart(10, "0");
    const [seven, seventeen] = [7, 17].map(
      (n) => original.indexOf(`\n${n} 0 obj`) + 1,
    );
    const moved = original.replace(
      `\n7 1\n${place(seven ?? 0)}`,
      `\n7 1\n${place((seventeen ?? 0) + 1)}`,
    );
    expect(moved).not.toBe(original);
    await expect(clean(moved)).rejects.toThrow(SignedPdfError);
  });

  it("takes a name of 127 characters", async () => {
    const name = `/${"A".repeat(127)}`;
    expect(await cleanText(font(`/Sample ${name}`))).toContain(name);
  });

  it("takes an address of 2,000 characters", async () => {
    const address = `(tel:${"1".repeat(2000)})`;
    expect(await cleanText(action(`/S /URI /URI ${address}`))).toContain(
      address,
    );
  });

  it("takes a font of a later generation", async () => {
    const original = write({})
      .replaceAll("7 0 R", "7 1 R")
      .replace("\n7 0 obj", "\n7 1 obj")
      .replace(/(7 1\n\d{10}) 00000/, "$1 00001");
    const text = await cleanText(original);
    expect(text).toContain(`0 obj\n${ORDINARY[7]}\nendobj`);
    // An object that is only the number of another one.
    await expect(clean(font("/Sample 8 0 R", "7 0 R"))).rejects.toThrow(
      SignedPdfError,
    );
    // A list that is fine by itself, but not this far inside others.
    const flat = "/CS [/Sample 8 0 R]";
    const deep = "/ColorSpace [/Sample [[[8 0 R]]]]";
    const within = (keys: string) => font(`/Sample <<${keys}>>`, "[1]");
    expect((await clean(within(flat))).pages).toBe(2);
    await expect(clean(within(`${flat} ${deep}`))).rejects.toThrow(
      SignedPdfError,
    );
  });

  /** Cleans a paper as if its finished file had these pages. */
  const finishedAs = (list: string, second = "Page 2") => {
    const four = page(6).replace("6 0 R", "[6 0 R]");
    const three = page(5).replace("5 0 R", "[5 0 R]");
    const finished = write({
      objects: { 2: list, 3: three, 4: four, 6: shows(second), 8: three },
    });
    vi.mocked(finishSignedPdf).mockResolvedValueOnce(bytesOf(finished));
    return clean(write({}));
  };

  it("takes a paper when the finished file has its pages and a new one", async () => {
    expect((await finishedAs(pages("3 0 R 4 0 R 8 0 R", 3))).pages).toBe(2);
  });

  it.each([
    ["in another order", pages("4 0 R 3 0 R 8 0 R", 3)],
    ["and none is new", pages("3 0 R 4 0 R", 2)],
  ])("refuses when the finished file has the pages %s", async (_, list) => {
    await expect(finishedAs(list)).rejects.toThrow(SignedPdfError);
  });

  it("refuses when a page of the finished file has another text", async () => {
    const list = pages("3 0 R 4 0 R 8 0 R", 3);
    await expect(finishedAs(list, "Page 3")).rejects.toThrow(SignedPdfError);
    // The same text, but on another page than the paper's own.
    const swapped = pages("8 0 R 4 0 R 3 0 R", 3);
    await expect(finishedAs(swapped)).rejects.toThrow(SignedPdfError);
  });

  it("stops when many pages share a long list of parts", async () => {
    const parts = (count: number) =>
      many(150, "", { 8: `[${"9 0 R ".repeat(count)}]`, 9: stream("") });
    const sharing = (count: number) =>
      clean(parts(count).replaceAll("/Contents 5 0 R", "/Contents 8 0 R"));
    expect((await sharing(100)).pages).toBe(150);
    await expect(sharing(250)).rejects.toThrow(SignedPdfError);
    await expect(sharing(1000)).rejects.toThrow(SignedPdfError);
    // The same for one page: many color spaces that share one long table, and
    // many fonts that share one long list of widths.
    const listed = (key: string, count: number, part: string, eighth: string) =>
      write({
        objects: {
          3: page(5).replace(
            "/Font <</F 7 0 R>>",
            `/${key} <<${Array.from({ length: count }, (_, i) => `/F${i} ${part}`).join(" ")}>>`,
          ),
          8: eighth,
        },
      });
    const colors = "[/Indexed /DeviceGray 255 8 0 R]";
    const font =
      "<</Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 0 /LastChar 19999 /Widths 8 0 R>>";
    for (const [key, part, eighth] of [
      ["ColorSpace", colors, `(${"1".repeat(60_000)})`],
      ["Font", font, `[${"1 ".repeat(20_000)}]`],
    ] as const) {
      expect((await clean(listed(key, 2, part, eighth))).pages).toBe(2);
      const many = listed(key, 1500, part, eighth);
      await expect(clean(many)).rejects.toThrow(SignedPdfError);
    }
  });

  it("takes 150 pages that share a long list of fonts", async () => {
    const fonts = Array.from({ length: 2000 }, (_, i) => `/F${i} 7 0 R`);
    const list = "<</F 7 0 R>>";
    const original = many(150, "", { 8: `<<${fonts.join(" ")}>>` });
    const shared = original.replaceAll(list, "8 0 R".padEnd(list.length));
    expect((await clean(shared)).pages).toBe(150);
  });

  it("takes 150 pages that each name the same long font", async () => {
    const widths = "500 ".repeat(90_000);
    const original = many(150, "", {
      7: `<</Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 0 /LastChar 89999 /Widths [${widths}]>>`,
    });
    expect((await clean(original)).pages).toBe(150);
  });

  it("stops at 4 MB when many links share a long address", async () => {
    const original = many(150, "/Annots 8 0 R", {
      8: `[${"9 0 R ".repeat(400)}]`,
      9: `<<${LINK} /A <</S /URI /URI 10 0 R>>>>`,
      10: `(https://example.com/${"x".repeat(1900)})`,
    });
    await expect(clean(original)).rejects.toThrow(SignedPdfError);
  });

  it("stops at 4 MB when one long text stands on many pages", async () => {
    const original = many(150, "/Annots 8 0 R", {
      8: `[${"9 0 R ".repeat(400)}]`,
      9: `<<${LINK} /Dest /Sample>>`,
      1: catalog(
        `/Dests <</Sample [100 0 R /XYZ (${"x".repeat(1_000_000)})]>>`,
      ),
    });
    await expect(clean(original)).rejects.toThrow(SignedPdfError);
    // Also when the links have no area on the page, so none is written.
    const beside = (count: number) =>
      linked(`${LINK}>> ${"8 0 R ".repeat(count)}<<${LINK}`, {
        objects: {
          8: "<</Subtype /Link /Rect [310 10 350 50] /Dest /Sample>>",
          1: catalog(`/Dests <</Sample [4 0 R /XYZ (${"x".repeat(60_000)})]>>`),
        },
      });
    expect((await clean(beside(60))).pages).toBe(2);
    await expect(clean(beside(80))).rejects.toThrow(SignedPdfError);
  });

  it("leaves out what only other programs use", async () => {
    const text = await cleanText(
      write({
        objects: {
          1: catalog("/OutputIntents [7 0 R]"),
          4: page(6, "/TrimBox [0 0 9 9] /UserUnit 1"),
          7: "<</Type /Font /PieceInfo 8 0 R /AF 8 0 R /Metadata 8 0 R>>",
          8: "(Sample)",
        },
      }),
    );
    expect(text).toContain("<</Type /Font>>");
    expect(text).not.toMatch(/Sample|OutputIntents|TrimBox|UserUnit/);
  });

  it("ends a link where the page ends", async () => {
    const text = await cleanText(
      linked("/Subtype /Link /Rect [200 -10 1000 50]"),
    );
    expect(text).toContain("/Rect [200 0 300 50]");
  });

  it("puts the corners of a link in order", async () => {
    const text = await cleanText(linked("/Subtype /Link /Rect [50 9 10 5]"));
    expect(text).toContain("/Rect [10 5 50 9]");
  });

  it.each(["310 10 350 50", "10 -50 50 0", "10 10 10 50", "10 10 50 10"])(
    "leaves out a link that has no area on the page: %s",
    async (corners) => {
      const link = `/Subtype /Link /Rect [${corners}]`;
      expect(await cleanText(linked(link))).not.toContain("/Annots");
      await expect(clean(linked(`${link} /F 2`))).rejects.toThrow(
        SignedPdfError,
      );
    },
  );

  it("ends the parts of a link where its box ends", async () => {
    const parts = (list: string) =>
      cleanText(linked(`${LINK} /QuadPoints [${list}]`));
    const [cut, inside, beside, above] = [
      "0 60 60 60 0 5 60 5",
      "11 20.50 40 20.50 11 12 40 12",
      "60 20 90 20 60 12 90 12",
      "11 90 40 90 11 60 40 60",
    ];
    expect(await parts(`${cut} ${beside} ${inside} ${above}`)).toContain(
      `/QuadPoints [10 50 50 50 10 10 50 10 ${inside}]`,
    );
    // Without a part in its box, there is nothing to click on.
    expect(await parts(`${beside} ${above}`)).not.toContain("/Annots");
    const whole = await parts("");
    expect(whole).toContain("/Rect [10 10 50 50]");
    expect(whole).not.toContain("/QuadPoints");
    // One number can be written in two ways.
    expect(await parts("0 20 60 20.0 0.0 12.0 60.0 12")).toContain(
      "/QuadPoints [10 20 50 20.0 10 12.0 50 12]",
    );
    expect(await parts("10.0 20 40 30 15 12 45 14")).toMatch(
      /\/QuadPoints \[10(\.0)? 20 40 30 15 12 45 14\]/,
    );
    // A part without a height, also when its corners are apart.
    expect(await parts("20 20 30 20 40 20 45 20")).not.toContain("/Annots");
    // A part with its corners on two lines that isn't a box stays as it is.
    expect(await parts("20 40 30 40 30 20 30 20")).toContain(
      "/QuadPoints [20 40 30 40 30 20 30 20]",
    );
  });

  it.each([
    ["turned", "30 20 60 30 25 30 55 40"],
    ["leaning to one side", "30 40 60 40 20 20 50 20"],
    ["with three corners", "20 20 60 20 20 40 20 40"],
    ["with a corner twice", "20 20 60 20 20 40 60 20.0"],
    ["with one low corner", "20 40 60 40 20 20 60 19"],
  ])(
    "keeps the whole box of a link with a part %s that ends outside",
    async (_, part) => {
      const parts = (list: string) =>
        cleanText(linked(`${LINK} /QuadPoints [${list}]`));
      const straight = "11 20 40 20 11 12 40 12";
      for (const list of [part, `${straight} ${part}`, `${part} ${straight}`]) {
        const text = await parts(list);
        expect(text).toContain("/Rect [10 10 50 50]>>");
        expect(text).not.toContain("/QuadPoints");
      }
      // In the box it stays as it is, and beside the box it's left out.
      const moved = (by: number) =>
        part
          .split(" ")
          .map((side, i) => (i % 2 ? side : `${Number(side) + by}`))
          .join(" ");
      expect(await parts(moved(-10))).toContain(`/QuadPoints [${moved(-10)}]`);
      expect(await parts(`${moved(50)} ${straight}`)).toContain(
        `/QuadPoints [${straight}]`,
      );
    },
  );

  it.each([
    "5 40 45 42 20 20 40 20",
    "20 40 45 40 20 20 45 5",
    "5 40 60 40 0 20 70 20",
  ])(
    "keeps the whole box of a link with a part of another shape: %s",
    async (part) => {
      const text = await cleanText(linked(`${LINK} /QuadPoints [${part}]`));
      expect(text).toContain("/Rect [10 10 50 50]>>");
      expect(text).not.toContain("/QuadPoints");
    },
  );

  it("refuses a large picture that 150 pages each list", async () => {
    const own = page(5).replace(
      "<</Font <</F 7 0 R>>>>",
      "<</XObject <</P 8 0 R>>>>",
    );
    const all = Array.from({ length: 150 }, (_, i) => [100 + i, own]);
    const listed = (bits: number) => {
      const keys = `${PICTURE} /BitsPerComponent ${bits} /ColorSpace /DeviceGray`;
      const picture = stream("1".repeat(300_000), keys);
      return many(150, "", { ...Object.fromEntries(all), 8: picture });
    };
    await expect(clean(listed(8))).rejects.toThrow(SignedPdfError);
    await expect(clean(listed(12))).rejects.toThrow(SignedPdfError);
  });

  it("gives a link no frame", async () => {
    const text = await cleanText(
      linked(`${LINK} /Border [0 0 9] /BS <</W 9>> /C [1 0 0] /F 0`),
    );
    expect(text).toContain(
      "<</Type /Annot /Subtype /Link /F 4 /Border [0 0 0] /Rect [10 10 50 50]>>",
    );
  });

  /** The second page with a part that draws `code` and has these lists. */
  const places: Record<string, (lists: string, code: string) => string> = {
    page: (lists, code) =>
      objects({
        4: page(6).replace("<</Font <</F 7 0 R>>>>", lists),
        6: stream(code),
        9: stream("1", `${PICTURE} ${GRAY}`),
      }),
    form: (lists, code) =>
      holding("<</XObject <</P 8 0 R>>>>", code, `${FORM} /Resources ${lists}`),
    pattern: (lists, code) =>
      holding(
        "<</Pattern <</P 8 0 R>>>>",
        code,
        `/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources ${lists}`,
      ),
    letter: (lists, code) =>
      holding(
        `<</Font <</P <</Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [1 0 0 1 0 0] /CharProcs <</a 8 0 R>> /Encoding <</Differences [97 /a]>> /FirstChar 97 /LastChar 97 /Widths [9] /Resources ${lists}>>>>>>`,
        `9 0 d0 ${code}`,
      ),
    mask: (lists, code) => holding(MASK, code, `${LIGHT} /Resources ${lists}`),
  };
  const holding = (resources: string, code: string, keys = "") =>
    objects({
      4: page(6).replace("<</Font <</F 7 0 R>>>>", resources),
      8: stream(code, keys),
      9: stream("1", `${PICTURE} ${GRAY}`),
    });

  it.each(Object.keys(places))("takes no picture in a %s", async (place) => {
    const held = places[place];
    if (!held) throw new Error("no such place");
    const plain = held("<<>>", "0 0 9 9 re f");
    const listed = held("<</XObject <</I 9 0 R>>>>", "/I Do");
    expect((await clean(plain)).pages).toBe(2);
    for (const picture of [
      listed,
      // One that nothing draws, and one whose kind is spelled in another way.
      held("<</XObject <</I 9 0 R>>>>", "0 0 9 9 re f"),
      listed.replace("/Subtype /Image", "/Subtype /Im#61ge"),
      // One that stands in the drawing itself.
      held("<<>>", "BI /W 1 /H 1 /BPC 8 /CS /G ID 1 EI"),
    ]) {
      expect(picture).not.toBe(plain);
      await expect(clean(picture)).rejects.toThrow(SignedPdfError);
    }
  });

  // `addSampleBand` refuses these before it has counted all the drawing code.
  it.each<[string, string, ...string[]]>([
    [
      "a page packed with settings, which the sample doesn't unpack",
      objects({ 6: packed("n") }),
      objects({
        6: packed("n", "/DecodeParms [null]").replace(
          "/FlateDecode",
          "[/FlateDecode]",
        ),
      }),
      objects({
        6: packed("n", "/DecodeParms [<<>>]").replace(
          "/FlateDecode",
          "[/FlateDecode]",
        ),
      }),
      objects({
        6: packed(
          Buffer.from([0, 32, 0, 110, 0, 32]),
          "/DecodeParms <</Predictor 12 /Columns 1>>",
        ),
      }),
    ],
  ])("refuses %s", async (_, taken, ...all) => {
    expect((await clean(taken)).pages).toBe(2);
    for (const refused of all) {
      await expect(clean(refused)).rejects.toThrow(
        "This PDF can't be used for signing",
      );
    }
  });

  it("takes as much drawing code as the sample with the longest texts can have", async () => {
    const { wording, version } = await currentWording();
    /** The finished file, with more code on signature pages than any paper needs. */
    const finished = async (bytes: Uint8Array, more: object = LONGEST) =>
      finishSignedPdf(bytes, LAYOUT_VERSION, {
        ...{
          ...facts,
          ...more,
          sha256: await sha256Hex(new Uint8Array(bytes)),
        },
        ...{ consentWording: wording, consentVersion: version },
        replaces: undefined, // A sample replaces nothing.
      });
    /** One page that draws this many letters of code. */
    const drawing = (length: number) =>
      clean(
        write({
          objects: { 2: pages("3 0 R", 1), 5: packed("n ".padEnd(length)) },
        }),
      );
    const codes = (await readPdf(await finished((await drawing(9)).bytes)))
      .getPages()
      .slice(1)
      .flatMap(drawnCode);
    // Each part counts one more than its length.
    const used = codes.reduce((sum, code) => sum + code.length + 1, 0);
    const room = 256_000 - used - 1;
    const { bytes } = await drawing(room);
    await expect(drawing(room + 1)).rejects.toThrow(SignedPdfError);
    // So the longest texts that a paper and a sample may have fit too.
    const longest = {
      ...{
        title: "W".repeat(TITLE_MAX),
        editionLabel: "W".repeat(EDITION_MAX),
      },
      statement: "x\n".repeat(STATEMENT_MAX / 2),
      editionDate: Date.UTC(2026, 8, 30),
      ...{ typedName: SAMPLE_TEXT, accountName: SAMPLE_TEXT },
      accountEmail: SAMPLE_TEXT,
    };
    const copy = await finished(bytes, longest);
    await expect(addSampleBand(copy)).resolves.toBeTruthy();
  });

  it("refuses a paper whose sample fails only with the most signature pages", async () => {
    /** One page that lists this many fonts. They share a letter with 14 patterns. */
    const lettered = (fonts: number) => {
      const names = (sign: string, count: number, first: number) =>
        Array.from(
          { length: count },
          (_, i) => `/${sign}${i} ${first + i} 0 R`,
        ).join(" ");
      const one = `<</Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [1 0 0 1 0 0] /CharProcs <</a 8 0 R>> /Encoding <</Differences [97 /a]>> /FirstChar 97 /LastChar 97 /Widths [9] /Resources <</Pattern <<${names("P", 14, 10)}>>>>>>`;
      const pattern = stream(
        "",
        "/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources <<>>",
      );
      const numbered = (count: number, first: number, body: string) =>
        Object.fromEntries(
          Array.from({ length: count }, (_, i) => [first + i, body]),
        );
      return write({
        objects: {
          2: pages("3 0 R", 1),
          3: page(5).replace("/F 7 0 R", `/F 7 0 R ${names("T", fonts, 100)}`),
          8: stream(
            `9 0 d0 ${Array.from({ length: 14 }, (_, i) => `/P${i} scn`).join(" ")}`,
          ),
          ...numbered(14, 10, pattern),
          ...numbered(fonts, 100, one),
        },
      });
    };
    expect((await clean(lettered(200))).pages).toBe(1);
    await expect(clean(lettered(300))).rejects.toThrow(
      "This PDF can't be used for signing",
    );
  });

  it("takes 150 pages", async () => {
    expect((await clean(many(150))).pages).toBe(150);
  });

  it("takes a file that gets larger, but not than 4 MB", async () => {
    const original = large(3 * 1024 * 1024);
    expect(original.length).toBeLessThan(100_000);
    expect((await clean(original)).bytes.length).toBeGreaterThan(3_000_000);
  });
});

/** A small file whose font has a text of this length, packed. */
function large(length: number) {
  const font = `<</Type /Font /Sample [${`(${"x".repeat(60_000)})`.repeat(Math.ceil(length / 60_000))}]>>`;
  return write({ index: "packed", objects: { 7: font } });
}
