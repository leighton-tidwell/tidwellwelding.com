import { createHash } from "node:crypto";
import { PDFDocument, PDFName, type PDFRef, StandardFonts } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { finishSignedPdf } from "./finish-signed-pdf";
import {
  LAYOUT_VERSION,
  RECORD_ID_STAND_IN,
  SIGNED_AT_STAND_IN,
  type SignatureFacts,
} from "./page-texts";
import { drawnText, readPdf, readRows } from "./read-back";
import { facts } from "./sample-facts";
import { SignedPdfError } from "./signature-page";

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** Two pages, cropped and turned by the page tree, as some scanners do. */
async function makeOriginal(useObjectStreams = true) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const n of [1, 2]) {
    pdf.addPage([300, 400]).drawText(`Invented page ${n}`, { font });
  }
  pdf.setTitle("Invented title");
  const tree = pdf.catalog.Pages();
  tree.set(PDFName.of("Rotate"), pdf.context.obj(90));
  tree.set(PDFName.of("CropBox"), pdf.context.obj([10, 10, 60, 60]));
  return pdf.save({ useObjectStreams });
}

async function finish(
  more: Partial<SignatureFacts> = {},
  original?: Uint8Array,
  layoutVersion: number | undefined = LAYOUT_VERSION,
) {
  const bytes = original ?? (await makeOriginal());
  const all = { ...facts, sha256: sha256(bytes), ...more };
  return finishSignedPdf(bytes, layoutVersion, all);
}
const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

/** The original with a change in its text, its index still found where it says. */
async function changed(change: (whole: string) => string) {
  const whole = latin1(await makeOriginal(false));
  const text = change(whole);
  expect(text).not.toBe(whole);
  const at = text.lastIndexOf("\nxref") + 1;
  const fixed = text.replace(/(?<=startxref\n)\d+/, String(at));
  return new Uint8Array(Buffer.from(fixed, "latin1"));
}

/** Puts one page in a list of its own that says it holds `count` pages. The count
 * of the whole list stays right. */
const partCounts = (count: number) => (whole: string) =>
  whole
    .replace(/(?<=\/Kids \[ )\d+/, "90")
    .replace(
      "\nxref",
      `\n90 0 obj\n<< /Type /Pages /Kids [4 0 R] /Count ${count} >>\nendobj\nxref`,
    );

const lastIndex = (text: string) =>
  Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)?.[1]);

/** The numbers of the objects in an index of the file, each one really found
 * where that says. pdf-lib doesn't use the index, so it can't show this. */
function indexed(bytes: Uint8Array, start = lastIndex(latin1(bytes))) {
  const text = latin1(bytes);
  const [index = ""] = text.slice(start).split(/\nendobj|startxref/);
  let rows = Array.from(
    index.matchAll(/^(\d+) 1\n(\d{10}) (\d{5}) n $/gm),
    ([, n, at, generation]) => [Number(n), Number(at), Number(generation)],
  );
  if (!index.startsWith("xref\n")) {
    const numbers =
      /\/W \[ 1 4 2 \]\n\/Index \[ (.*?) \]/.exec(index)?.[1]?.split(" ") ?? [];
    const data = start + index.indexOf("stream\n") + 7;
    rows = numbers
      .filter((_, i) => i % 2 === 0)
      .map((n, i) => [
        Number(n),
        Buffer.from(bytes).readUInt32BE(data + i * 7 + 1),
        Buffer.from(bytes).readUInt16BE(data + i * 7 + 5),
      ]);
  }
  for (const [n, at, generation] of rows) {
    expect(text.slice(at)).toMatch(new RegExp(`^${n} ${generation} obj\n`));
  }
  return { numbers: rows.map(([n = 0]) => n), index, rows };
}

type Index = "table" | "stream" | "both";

/** A PDF written by hand, without pdf-lib: saved once for each index named, the
 * older saves left in it. Each later save turns the two pages around and writes
 * page 2 anew. With "both", only the stream knows where page 2's text is. With a
 * generation, the order of the pages is an object of its own, of that one. */
function byHand(
  saves: Index[],
  extra: (save: number) => string = () => "",
  ownOrder?: number,
) {
  let text = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  let previous = "";
  const look = "/MediaBox [0 0 300 400] /Resources << /Font << /F 7 0 R >> >>";
  saves.forEach((kind, save) => {
    const places: [n: number, at: number, generation: number][] = [];
    const add = (n: number, body: string, generation = 0) => {
      places.push([n, text.length, generation]);
      text += `${n} ${generation} obj\n${body}\nendobj\n`;
    };
    const show = (n: number, words: string) => {
      const code = `BT /F 12 Tf 50 200 Td (${words}) Tj ET`;
      add(n, `<< /Length ${code.length} >>\nstream\n${code}\nendstream`);
    };
    if (save === 0) {
      add(1, "<< /Type /Catalog /Pages 2 0 R >>");
      add(3, `<< /Type /Page /Parent 2 0 R ${look} /Contents 5 0 R >>`);
      add(4, `<< /Type /Page /Parent 2 0 R ${look} /Contents 6 0 R >>`);
      show(5, "Invented page 1");
      add(7, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    }
    const order = `[${save % 2 ? "4 0 R 3 0 R" : "3 0 R 4 0 R"}]`;
    const kids = ownOrder === undefined ? order : `8 ${ownOrder} R`;
    add(2, `<< /Type /Pages /Count 2 /Kids ${kids} >>`);
    if (ownOrder !== undefined) add(8, order, ownOrder);
    show(6, `Invented page 2, save ${save + 1}`);

    const keys = `/Size 20 /Root 1 0 R ${previous}${extra(save)}`;
    const stream = (rows: typeof places) => {
      const at = text.length;
      const own: typeof places = [...rows, [10 + save, at, 0]];
      const data = Buffer.alloc(own.length * 7);
      own.forEach(([, place, generation], i) => {
        data.writeUInt8(1, i * 7);
        data.writeUInt32BE(place, i * 7 + 1);
        data.writeUInt16BE(generation, i * 7 + 5);
      });
      add(
        10 + save,
        `<< /Type /XRef /W [ 1 4 2 ]\n/Index [ ${own.map(([n]) => `${n} 1`).join(" ")} ] /Length ${data.length} ${keys} >>\nstream\n${data.toString("latin1")}\nendstream`,
      );
      return at;
    };
    let start = 0;
    if (kind === "stream") start = stream([...places]);
    else {
      const hidden = kind === "both" ? stream(places.splice(-1)) : undefined;
      start = text.length;
      const rows = places
        .filter(([n]) => n < 10)
        .map(
          ([n, at, generation]) =>
            `${n} 1\n${String(at).padStart(10, "0")} ${String(generation).padStart(5, "0")} n \n`,
        );
      const also = hidden ? ` /XRefStm ${hidden}` : "";
      text += `xref\n0 1\n0000000000 65535 f \n${rows.join("")}trailer\n<< ${keys}${also} >>\n`;
    }
    text += `startxref\n${start}\n%%EOF\n`;
    previous = `/Prev ${start} `;
  });
  return new Uint8Array(Buffer.from(text, "latin1"));
}

/** What each page shows, found without pdf-lib: by the file's own indexes only,
 * from the newest back to the first. */
function pagesByIndex(bytes: Uint8Array) {
  const text = latin1(bytes);
  const objects = new Map<string, string>();
  const read = (start: number) => {
    const { index, rows } = indexed(bytes, start);
    for (const [n, at] of rows) {
      const object = text.slice(at, text.indexOf("\nendobj", at));
      if (!objects.has(String(n))) objects.set(String(n), object);
    }
    for (const [, older] of [
      ...index.matchAll(/\/XRefStm (\d+)/g),
      ...index.matchAll(/\/Prev (\d+)/g),
    ]) {
      read(Number(older));
    }
  };
  read(lastIndex(text));
  const list = objects.get("2") ?? "";
  const order = /\/Kids (\d+) \d+ R/.exec(list)?.[1];
  const kids = /\[(.*?)\]/.exec(objects.get(order ?? "2") ?? "")?.[1] ?? "";
  return Array.from(kids.matchAll(/(\d+) 0 R/g), ([, n = ""]) => {
    const shown = /\/Contents (\d+)/.exec(objects.get(n) ?? "")?.[1] ?? "";
    return /\((.*)\) Tj/.exec(objects.get(shown) ?? "")?.[1];
  });
}

afterEach(() => vi.useRealTimers());

describe("finishSignedPdf", () => {
  it.each([
    ["table", false],
    ["stream", true],
  ])(
    "keeps the original byte for byte, its index a %s, and adds an upright page",
    async (_, useObjectStreams) => {
      const original = await makeOriginal(useObjectStreams);
      const finished = await finish({}, original);
      expect(latin1(finished).startsWith(latin1(original))).toBe(true);

      // Of the original's objects, only the list of pages has a newer version.
      const before = await readPdf(original);
      const { numbers, index } = indexed(finished);
      const last = before.context.largestObjectNumber;
      const tree = before.catalog.get(PDFName.of("Pages")) as PDFRef;
      expect(numbers.filter((n) => n <= last)).toEqual([tree.objectNumber]);
      expect(index.startsWith("xref\n")).toBe(!useObjectStreams);
      const { Root, Info } = before.context.trailerInfo;
      const size = Math.max(...numbers) + 1;
      expect(index).toContain(`/Size ${size}\n/Root ${Root}\n/Info ${Info}\n`);
      const previous = /(?<=\/Prev )\d+/.exec(index)?.[0];
      expect(latin1(original)).toContain(`startxref\n${previous}\n`);
      const after = await readPdf(finished);
      for (const [
        { objectNumber: n },
      ] of after.context.enumerateIndirectObjects()) {
        if (n > last) expect(numbers).toContain(n);
      }

      expect(after.getPageCount()).toBe(3);
      expect(
        after
          .getPages()
          .slice(0, 2)
          .map((p) => p.ref),
      ).toEqual(before.getPages().map((p) => p.ref));
      const added = after.getPage(2);
      expect(added.getRotation().angle).toBe(0);
      expect(added.getCropBox()).toEqual({
        x: 0,
        y: 0,
        width: 612,
        height: 792,
      });
    },
  );

  it.each<[string, Index[]]>([
    ["a table", ["table"]],
    ["a stream", ["stream"]],
    ["a table and a stream in one save", ["both"]],
    ["three saves with tables", ["table", "table", "table"]],
    ["three saves with streams", ["stream", "stream", "stream"]],
    ["a save with both, then one with a table", ["both", "table"]],
    ["a save with a table, then one with a stream", ["table", "stream"]],
    ["a save with a stream, then one with a table", ["stream", "table"]],
  ])(
    "keeps every byte and page of a PDF written by hand with %s",
    async (_, saves) => {
      const original = byHand(saves);
      const second = `Invented page 2, save ${saves.length}`;
      const pages = ["Invented page 1", second];
      if (saves.length === 2) pages.reverse();
      expect(pagesByIndex(original)).toEqual(pages);

      const finished = await finish({}, original);
      const start = Buffer.from(finished.subarray(0, original.length));
      expect(start.equals(original)).toBe(true);
      expect(finished.length).toBeGreaterThan(original.length);
      expect(pagesByIndex(finished)).toEqual([...pages, undefined]);
      expect((await readRows(finished, 2))[0]?.[1]).toBe(facts.title);
    },
  );

  it.each<[string, Index, number]>([
    ["with a table", "table", 0],
    ["of generation 3, with a table", "table", 3],
    ["of generation 3, with a stream", "stream", 3],
  ])(
    "adds a page when the order of the pages is an object of its own, %s",
    async (_, index, generation) => {
      const original = byHand([index], undefined, generation);
      const finished = await finish({}, original);
      expect(latin1(finished).startsWith(latin1(original))).toBe(true);
      const pages = ["Invented page 1", "Invented page 2, save 1"];
      expect(pagesByIndex(finished)).toEqual([...pages, undefined]);
      const changed = indexed(finished).rows.filter(([n = 0]) => n < 10);
      expect(changed.map(([n, , g]) => [n, g])).toEqual([
        [2, 0],
        [8, generation],
      ]);
    },
  );

  it.each<Index>(["table", "stream"])(
    "keeps the first half of the original's own ID, its index a %s",
    async (index) => {
      const [first, second] = ["AB".repeat(16), "CD".repeat(16)];
      const own = `/ID [<${first}> <${second}>] `;
      const finished = await finish(
        {},
        byHand([index], () => own),
      );
      const ids = /\/ID \[ <(\w+)> <(\w+)> \]/.exec(indexed(finished).index);
      expect(ids?.[1]).toBe(first);
      expect(ids?.[2]).toMatch(/^[0-9a-f]{32}$/);
    },
  );

  it.each<[string, Index[]]>([
    ["table", ["table", "table"]],
    ["stream", ["stream", "stream"]],
  ])(
    "refuses an original that only its older index, a %s, calls encrypted",
    async (_, saves) => {
      const older = byHand(saves, (save) => (save ? "" : "/Encrypt 9 0 R "));
      await expect(finish({}, older)).rejects.toThrow(/encrypted/);
    },
  );

  it("never uses a number again that the original has given up", async () => {
    const original = await changed((s) =>
      s
        .replace("\nxref", "\n% Invented note\nxref")
        .replace(/\/Size \d+/, "/Size 50"),
    );
    const { numbers } = indexed(await finish({}, original));
    expect(numbers.filter((n) => n < 50)).toHaveLength(1);
  });

  it("stops when the file is not the expected one", async () => {
    await expect(finish({ sha256: "0".repeat(64) })).rejects.toThrow(
      "The original PDF is not the expected file",
    );
  });

  it.each([0, 2, 1.5, Number.NaN, null])(
    "never draws layout %j as another one",
    async (version) => {
      await expect(finish({}, undefined, version as number)).rejects.toThrow(
        "Unknown version of the signature page",
      );
    },
  );

  it("never draws a layout for a record that names none", async () => {
    await expect(
      finishSignedPdf(await makeOriginal(), undefined, facts),
    ).rejects.toThrow("Unknown version of the signature page");
  });

  it.each([RECORD_ID_STAND_IN, "", "sample 1", "a".repeat(65)])(
    "refuses %j, which is no real record ID",
    async (recordId) => {
      const error = await finish({ recordId }).catch((e) => e);
      expect(error).toBeInstanceOf(SignedPdfError);
      expect(error.message).toBe("Not a real record ID");
    },
  );

  it.each([SIGNED_AT_STAND_IN, 0, Number.NaN, Date.UTC(2101, 0, 1)] as const)(
    "refuses %j, which is no real time of signing",
    async (signedAt) => {
      const error = await finish({ signedAt }).catch((e) => e);
      expect(error).toBeInstanceOf(SignedPdfError);
      expect(error.message).toBe("Not a real time of signing");
    },
  );

  it("prints the texts that were checked before signing, all of them and no more", async () => {
    const original = await makeOriginal();
    // A reason must never reach the page.
    const reason = { reason: "Invented reason" };
    const statement = "I received this.\nI know who to ask about it.";
    const finished = await finish({ ...reason, statement }, original);
    expect(await readRows(finished, 2)).toEqual([
      ["Document", "Sample paper"],
      ["Edition", "1.0"],
      ["Date on the document", "January 2, 2026"],
      ["SHA-256 of the document's file", sha256(original)],
      ["Received or agreed", "Agreed"],
      ["Statement", "I received this.", "I know who to ask about it."],
      ["Consent to sign electronically", "Sample wording."],
      ["Version of the consent", "sample-1"],
      ["Signed electronically by", "Robin Sample"],
      ["Name on the account", "Robin A. Sample"],
      ["Email of the account", "robin@example.com"],
      [
        "The file was released to this session",
        "January 15, 2026, 6:00:00 PM UTC",
        "January 15, 2026, 12:00:00 PM CST (Central)",
      ],
      [
        "The password was checked",
        "January 15, 2026, 6:01:00 PM UTC",
        "January 15, 2026, 12:01:00 PM CST (Central)",
      ],
      [
        "Signed",
        "January 15, 2026, 6:02:00 PM UTC",
        "January 15, 2026, 12:02:00 PM CST (Central)",
      ],
      ["Replaces the older record", "k57sample0000000000000000000000b"],
      [
        "The older record was signed",
        "July 4, 2025, 12:00:00 PM UTC",
        "July 4, 2025, 7:00:00 AM CDT (Central)",
      ],
    ]);
  });

  it.each<[string, Partial<SignatureFacts>]>([
    ["Version of the consent", { consentVersion: "" }],
    ["Email of the account", { accountEmail: "" }],
    ["Statement", { statement: " " }],
  ])("refuses an empty %s", async (label, empty) => {
    await expect(finish(empty)).rejects.toThrow(`${label}: empty`);
  });

  it("shows the record ID in small type on the page", async () => {
    const page = (await readPdf(await finish())).getPage(2);
    const small = drawnText(page).filter(({ size }) => size === 7);
    expect(small.map(({ text }) => text)).toEqual([
      `Record ID: ${facts.recordId}`,
    ]);
  });

  it("names the field when a name can't be printed", async () => {
    await expect(finish({ typedName: "Robin 漢" })).rejects.toThrow(
      /^Signed electronically by: has a character/,
    );
  });

  it("gives the same bytes again on another day", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 1, 1) });
    const original = await makeOriginal();
    const first = await finish({}, original);
    vi.setSystemTime(Date.UTC(2031, 5, 6));
    const second = await finish({}, original);

    expect(Buffer.from(second).equals(first)).toBe(true);
  });

  it.each<[string, (whole: string) => string, RegExp]>([
    [
      "encrypted",
      (s) =>
        s.replace(
          "trailer\n<<",
          "trailer\n<< /Encrypt << /Filter /Standard >>",
        ),
      /encrypted/,
    ],
    [
      "encrypted, but not by its last index",
      (s) =>
        s.replace("trailer\n", "trailer\n<< /Encr#79pt 9 0 R >>\ntrailer\n"),
      /encrypted/,
    ],
    ["not a PDF", () => "Invented text", /damaged/],
    ["cut short", (s) => s.slice(0, s.lastIndexOf("startxref")), /damaged/],
    ["missing a page", (s) => s.replace("/Count 2", "/Count 3"), /damaged/],
    ["counting too many pages in a part of it", partCounts(2), /damaged/],
    ["counting too few pages in a part of it", partCounts(0), /damaged/],
    [
      "itself only a part of a list of pages",
      (s) => s.replace("/Count 2", "/Count 2 /Parent 1 0 R"),
      /damaged/,
    ],
    [
      "using a number too high for some readers",
      (s) => s.replace(/\/Size \d+/, "/Size 9000000"),
      /damaged/,
    ],
    [
      "holding an object with such a number",
      (s) => s.replace("\nxref", "\n8388607 0 obj\nnull\nendobj\nxref"),
      /damaged/,
    ],
    [
      "spelling a name in its list of pages with a small letter in a code",
      (s) => s.replace("/Rotate 90", "/Rotate 90 /Sample#2b 1"),
      /damaged/,
    ],
    [
      "without pages",
      (s) => s.replace(/\/Kids \[.*?\]\n\/Count 2/, "/Kids [] /Count 0"),
      /damaged/,
    ],
    [
      "missing what a page shows",
      (s) => s.replace(/\/Contents \[ (\d+)/, "/Contents [ 9$1"),
      /damaged/,
    ],
    [
      "missing all that a page shows",
      (s) => s.replace(/\/Contents \[ \d+ 0 R \]/, "/Contents 1 0 R"),
      /damaged/,
    ],
    [
      "holding an object that can't be read",
      (s) => s.replace("/Type /Font\n", "/Type (Font\n"),
      /damaged/,
    ],
  ])("refuses an original that is %s", async (_, damage, message) => {
    const original = await changed(damage);
    await expect(finish({}, original)).rejects.toThrow(message);
  });
});
