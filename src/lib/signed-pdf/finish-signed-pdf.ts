import {
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  type PDFObject,
  PDFPageLeaf,
  PDFPageTree,
  type PDFRef,
  PDFStream,
} from "pdf-lib";
import { checkDrawings } from "./count-drawings";
import {
  isPageTime,
  isRecordId,
  LAYOUT_VERSION,
  pageRows,
  pageTexts,
  type SignatureFacts,
} from "./page-texts";
import { addSignaturePages, SignedPdfError } from "./signature-page";

export async function sha256Hex(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** How many pages this part of the page tree holds. Not a number unless each
 * part counts its own right: adding a page after the last goes by those counts. */
function countPages(tree: PDFPageTree): number {
  let count = 0;
  for (const kid of tree.Kids().asArray()) {
    const node = tree.context.lookup(kid);
    if (node instanceof PDFPageLeaf) count += 1;
    if (node instanceof PDFPageTree) count += countPages(node);
  }
  return count === tree.Count().asNumber() ? count : Number.NaN;
}

/** Whether every page of the list is there, and the contents each one names.
 * Fonts and pictures aren't looked at. */
function isWhole(pdf: PDFDocument): boolean {
  const tree = pdf.catalog.Pages();
  return (
    countPages(tree) > 0 &&
    !tree.Parent() &&
    // The tree is the one part written anew, so each name in it has to come out
    // as it was. One spelled with a small letter in a code (#2b) has this now.
    !String(tree).includes("#23") &&
    pdf.getPages().every(({ node }) => {
      const contents = node.Contents();
      return contents instanceof PDFArray
        ? contents
            .asArray()
            .every((part) => pdf.context.lookup(part) instanceof PDFStream)
        : contents instanceof PDFStream || !node.has(PDFName.Contents);
    })
  );
}

/** The original, and what adding to it takes: where its last index of objects
 * starts, if that is a table or a stream, and the highest number in use. */
async function readOriginal(bytes: Uint8Array) {
  const text = new TextDecoder("latin1").decode(bytes); // A character a byte.
  // A name may spell any of its letters as a code.
  const names = text.replace(/#([0-9a-f]{2})/gi, (_, hex) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  if (/\/Encrypt\b/.test(names)) {
    throw new SignedPdfError("The original PDF is encrypted");
  }
  try {
    const at = /[\s\S]*startxref\s+(\d+)\s+%%EOF/.exec(text.slice(-1024))?.[1];
    const [, table, size] =
      /^\s*(?:(xref)|\d+\s+\d+\s+obj)\b[\s\S]*?\/Size\s+(\d+)/.exec(
        text.slice(Number(at)),
      ) ?? [];
    const pdf = await PDFDocument.load(bytes, {
      ignoreEncryption: true, // Refused above, with our own message.
      throwOnInvalidObject: true,
      updateMetadata: false, // It would write today's date.
    });
    // Also counts a number that the original has given up.
    const last = Math.max(pdf.context.largestObjectNumber, Number(size) - 1);
    // Some readers take no number above about 8 million.
    if (last < 8_000_000 && isWhole(pdf)) {
      pdf.context.largestObjectNumber = last;
      return { pdf, last, isTable: table !== undefined, Prev: Number(at) };
    }
  } catch {}
  throw new SignedPdfError("The original PDF is damaged or can't be read");
}

/**
 * The finished PDF: the original byte for byte, then the signature pages, added
 * the way PDF itself lets a file grow. "The original" here is the approved file
 * that cleanOriginal made, and this is meant only for those. The same input
 * always gives the same bytes, so a second try can be compared with the first:
 * no clock, nothing random. `layoutVersion` is the one the signature was saved
 * with: the page is drawn that way or not at all. Throws a SignedPdfError when
 * the original isn't the one the facts name, is encrypted, has too many separate
 * drawings, or fails the checks above, when this can't draw that layout, when the
 * record's ID or the time it was signed isn't a real one, and when a text can't be
 * printed (see whyNotPrintable).
 */
export async function finishSignedPdf(
  original: Uint8Array,
  layoutVersion: number | undefined,
  facts: SignatureFacts,
): Promise<Uint8Array<ArrayBuffer>> {
  if (layoutVersion !== LAYOUT_VERSION) {
    throw new SignedPdfError("Unknown version of the signature page");
  }
  // The stand-ins are for checking texts before there is a record.
  if (!isRecordId(facts.recordId)) {
    throw new SignedPdfError("Not a real record ID");
  }
  if (typeof facts.signedAt !== "number" || !isPageTime(facts.signedAt)) {
    throw new SignedPdfError("Not a real time of signing");
  }
  // Our own copy, so what is checked is what is used.
  const bytes = new Uint8Array(original);
  const sha256 = await sha256Hex(bytes);
  if (sha256 !== facts.sha256) {
    throw new SignedPdfError("The original PDF is not the expected file");
  }
  const { pdf, last, isTable, Prev } = await readOriginal(bytes);
  checkDrawings(pdf);
  const { recordId, lines } = pageRows(pageTexts(facts));
  await addSignaturePages(pdf, recordId, lines);
  await pdf.flush();

  const { context, catalog } = pdf;
  const { Root, Info, ID } = context.trailerInfo;
  // The first half names the document for good, the second this version of it.
  const id = PDFHexString.of(
    (await sha256Hex(new TextEncoder().encode(`${sha256} ${recordId}`))).slice(
      0,
      32,
    ),
  );
  let added = "\n"; // A character a byte.
  const index: { n: number; at: number; generation: number }[] = [];
  const add = (ref: PDFRef, object: PDFObject) => {
    const { objectNumber: n, generationNumber: generation } = ref;
    index.push({ n, at: bytes.length + added.length, generation });
    const body = new Uint8Array(object.sizeInBytes());
    object.copyBytesInto(body, 0);
    const text = Array.from(body, (b) => String.fromCharCode(b)).join("");
    added += `${n} ${generation} obj\n${text}\nendobj\n`;
  };

  // The page tree lists the new pages, maybe in a list with its own number.
  const kids = catalog.Pages().get(PDFName.of("Kids"));
  const tree = [catalog.get(PDFName.of("Pages")), kids];
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (ref.objectNumber > last || tree.includes(ref)) add(ref, object);
  }
  const start = bytes.length + added.length;
  const ids = [ID instanceof PDFArray ? ID.get(0) : id, id];
  // Not every reader follows an index of one kind to one of the other kind.
  if (isTable) {
    const Size = context.largestObjectNumber + 1;
    const row = (value: number, width: number) =>
      String(value).padStart(width, "0");
    added += `xref\n${index
      .map(
        ({ n, at, generation }) =>
          `${n} 1\n${row(at, 10)} ${row(generation, 5)} n \n`,
      )
      .join("")}trailer\n${context.obj({ Size, Root, Info, ID: ids, Prev })}\n`;
  } else {
    const ref = context.nextRef();
    const rows = [...index, { n: ref.objectNumber, at: start, generation: 0 }];
    const data = rows.flatMap(({ at, generation: g }) => [
      1,
      at >> 24,
      at >> 16,
      at >> 8,
      at,
      g >> 8,
      g,
    ]);
    const dict = {
      Type: "XRef",
      W: [1, 4, 2],
      Index: rows.flatMap(({ n }) => [n, 1]),
      Size: ref.objectNumber + 1,
      Root,
      Info,
      ID: ids,
      Prev,
    };
    add(ref, context.stream(Uint8Array.from(data), dict));
  }
  added += `startxref\n${start}\n%%EOF\n`;
  const finished = new Uint8Array(bytes.length + added.length);
  finished.set(bytes);
  finished.set(
    Uint8Array.from(added, (char) => char.charCodeAt(0)),
    bytes.length,
  );
  return finished;
}
