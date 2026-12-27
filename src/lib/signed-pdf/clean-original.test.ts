import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { PDFArray, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { cleanOriginal } from "./clean-original";
import { finishSignedPdf, type SignatureFacts } from "./finish-signed-pdf";
import { readPdf, readRows } from "./read-back";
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
      add(group, packed(Buffer.from(head + bodies, "latin1"), about));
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

const FACTS: SignatureFacts = {
  document: "Sample Safety and Health Program",
  revision: "Edition 1, January 2026",
  act: "received",
  statement: "I received this program.",
  blanks: [],
  consent: "I agree to sign this electronically.",
  consentVersion: "sample-v1",
  typedName: "Robin Sample",
  accountName: "Robin B. Sample",
  account: "robin@example.com",
  releasedAt: Date.UTC(2026, 0, 5, 18, 0, 1),
  passwordCheckedAt: Date.UTC(2026, 0, 5, 18, 3, 2),
  signedAt: Date.UTC(2026, 0, 5, 18, 4, 3),
  recordId: "record-2",
};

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
    const finished = await finishSignedPdf(bytes, sha256, FACTS);
    expect(latin1(finished).startsWith(latin1(bytes))).toBe(true);
    expect((await readPdf(finished)).getPageCount()).toBe(3);
    const rows = await readRows(finished, 2);
    expect(rows[0]).toEqual(["Document", FACTS.document]);
    expect(rows).toContainEqual(["SHA-256 of the original", sha256]);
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
        await finishSignedPdf(bytes, sha256, FACTS),
      );
      expect(finished.getPageCount()).toBe(want.length + 1);
    },
  );

  const go = "/Dest [4 0 R /XYZ 0 100 null]";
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
  ])("keeps a link %s", async (_, original, want) => {
    const text = await cleanText(original);
    expect(text).toContain(`/Rect [10 10 50 50]${want.replace(/^/, " ")}>>`);
    expect(text).not.toContain("Sample");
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
    draws("<</ExtGState <</G <</SMask <</G 8 0 R>>>>>>>>", form);
  const FORM = "/Subtype /Form /BBox [0 0 50 50]";
  const spaced = (one: number, two: number) =>
    font(`/Sample 8${" ".repeat(one)}0${" ".repeat(two)}R`, "1");
  const named = (count: number) => {
    const name = (_: unknown, i: number) => `/${"A".repeat(94)}${i + 1000}`;
    return font(`/Sample [${Array.from({ length: count }, name).join(" ")}]`);
  };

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
      font("/CharProcs <</AF 8 0 R>>", "<<>>"),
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
      masked(stream("", "/BBox [0 0 50 50]")),
      masked("<</Subtype /Form>>"),
      masked("null"),
      spaced(21, 1),
      spaced(1, 21),
      write({ index: "stream" }).replace("/Predictor 12", "/Predictor 16"),
      named(647),
    ].map((original, i) => [i + 1, original] as const),
  )("refuses an original it can't copy safely (%i)", async (_, original) => {
    await expect(clean(original)).rejects.toThrow(SignedPdfError);
  });

  it("keeps a part with a size of its own", async () => {
    const keys = "/Subtype /Form /BBox [0 0 50 50] /Matrix [1 0 0 1 0 0]";
    expect(await cleanText(kept("1", keys))).toContain(keys);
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
    ["a mask that is a form", masked(stream("", FORM))],
    [
      "a form in the resources",
      draws("<</XObject <</F 8 0 R>>>>", stream("", FORM)),
    ],
    ["a state with a font", draws("<</ExtGState <</G <</Font [7 0 R 9]>>>>>>")],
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

  it("takes a page of the largest size", async () => {
    const text = await cleanText(sized("[0 0 14400 14400]"));
    expect(text).toContain("/MediaBox [0 0 14400 14400]");
  });

  it("takes a table that names a stream as its second index", async () => {
    expect((await clean(twoIndexes(""))).pages).toBe(2);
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
  });

  it("stops when many pages share a long list of parts", async () => {
    const parts = `[${"9 0 R ".repeat(1000)}]`;
    const original = many(150, "", { 8: parts, 9: stream("") });
    await expect(
      clean(original.replaceAll("/Contents 5 0 R", "/Contents 8 0 R")),
    ).rejects.toThrow(SignedPdfError);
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
      7: `<</Type /Font /Subtype /Type1 /BaseFont /Helvetica /Widths [${widths}]>>`,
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

  it("gives a link no frame", async () => {
    const text = await cleanText(
      linked(`${LINK} /Border [0 0 9] /BS <</W 9>> /C [1 0 0] /F 0`),
    );
    expect(text).toContain(
      "<</Type /Annot /Subtype /Link /F 4 /Border [0 0 0] /Rect [10 10 50 50]>>",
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
  const font = `<</Type /Font /Sample (${"x".repeat(length)})>>`;
  return write({ index: "packed", objects: { 7: font } });
}
