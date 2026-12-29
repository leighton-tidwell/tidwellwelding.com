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
import {
  addSignaturePages,
  type SignatureLine,
  SignedPdfError,
  timeLine,
} from "./signature-page";

/** What the signature record holds. Times are in milliseconds. A correction's
 * reason has no place here: it must never reach the page. */
export type SignatureFacts = {
  document: string;
  revision: string;
  act: "received" | "agreed";
  statement: string;
  blanks: { label: string; answer: string }[];
  consent: string;
  consentVersion: string;
  typedName: string;
  /** Empty when the account has no name. */
  accountName: string;
  account: string;
  releasedAt: number;
  passwordCheckedAt: number;
  signedAt: number;
  recordId: string;
  replacesRecordId?: string;
};

function signatureLines(facts: SignatureFacts, sha256: string) {
  const lines: SignatureLine[] = [
    { label: "Document", text: facts.document },
    { label: "Revision", text: facts.revision },
    { label: "SHA-256 of the approved file", text: sha256 },
    {
      label: "Received or agreed",
      text: { received: "Received", agreed: "Agreed" }[facts.act],
    },
    { label: "Statement", text: facts.statement },
    ...facts.blanks.flatMap(({ label, answer }, i) => [
      { label: `Blank ${i + 1}`, text: label },
      { label: `Answer ${i + 1}`, text: answer },
    ]),
    { label: "Consent to sign electronically", text: facts.consent },
    { label: "Consent version", text: facts.consentVersion },
    { label: "Signed electronically by (typed name)", text: facts.typedName },
    { label: "Account name", text: facts.accountName.trim() || "no name" },
    { label: "Account", text: facts.account },
    timeLine("File released to this session", facts.releasedAt),
    timeLine("Password checked", facts.passwordCheckedAt),
    timeLine("Signed (server time)", facts.signedAt),
    { label: "Record ID", text: facts.recordId },
  ];
  if (facts.replacesRecordId !== undefined) {
    lines.push({ label: "Replaces record", text: facts.replacesRecordId });
  }
  return lines;
}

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
 * no clock, nothing random. Throws a SignedPdfError when the original isn't the
 * expected file, is encrypted, or fails the checks above, and when a fact can't
 * be printed (see whyNotPrintable).
 */
export async function finishSignedPdf(
  original: Uint8Array,
  expectedSha256: string,
  facts: SignatureFacts,
): Promise<Uint8Array> {
  // Our own copy, so what is checked is what is used.
  const bytes = new Uint8Array(original);
  const sha256 = await sha256Hex(bytes);
  if (sha256 !== expectedSha256) {
    throw new SignedPdfError("The original PDF is not the expected file");
  }
  const { pdf, last, isTable, Prev } = await readOriginal(bytes);
  await addSignaturePages(pdf, facts.recordId, signatureLines(facts, sha256));
  await pdf.flush();

  const { context, catalog } = pdf;
  const { Root, Info, ID } = context.trailerInfo;
  // The first half names the document for good, the second this version of it.
  const id = PDFHexString.of(
    (
      await sha256Hex(new TextEncoder().encode(`${sha256} ${facts.recordId}`))
    ).slice(0, 32),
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
