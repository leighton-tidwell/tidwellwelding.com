import {
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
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
    { label: "SHA-256 of the original", text: sha256 },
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

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** pdf-lib skips pages it can't make sense of, and a file cut short can still
 * load. Either would give a copy with something missing. */
function isWhole(pdf: PDFDocument, bytes: Uint8Array): boolean {
  try {
    const pages = pdf.getPages();
    return (
      new TextDecoder("latin1").decode(bytes.slice(-1024)).includes("%%EOF") &&
      pages.length > 0 &&
      pages.length === pdf.catalog.Pages().Count().asNumber() &&
      pages.every(({ node }) => {
        const contents = node.Contents();
        return contents instanceof PDFArray
          ? contents
              .asArray()
              .every((part) => pdf.context.lookup(part) instanceof PDFStream)
          : contents !== undefined || !node.has(PDFName.Contents);
      })
    );
  } catch {
    return false;
  }
}

async function readOriginal(bytes: Uint8Array): Promise<PDFDocument> {
  const unreadable = new SignedPdfError(
    "The original PDF is damaged or can't be read",
  );
  const pdf = await PDFDocument.load(bytes, {
    ignoreEncryption: true, // Refused below, with our own message.
    throwOnInvalidObject: true,
    updateMetadata: false, // It would write today's date.
  }).catch(() => {
    throw unreadable;
  });
  if (pdf.context.trailerInfo.Encrypt) {
    throw new SignedPdfError("The original PDF is encrypted");
  }
  if (!isWhole(pdf, bytes)) throw unreadable;
  return pdf;
}

/**
 * The finished PDF: every page of the original, then the signature pages. The
 * same input always gives the same bytes, so a second try can be compared with
 * the first: no clock, nothing random. Throws a SignedPdfError, and returns
 * nothing, when the original isn't the expected file or can't be copied whole.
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
  const pdf = await readOriginal(bytes);
  await addSignaturePages(pdf, facts.recordId, signatureLines(facts, sha256));

  pdf.setModificationDate(new Date(facts.signedAt));
  // The first half names the document for good, the second this version of it.
  const id = PDFHexString.of(
    (
      await sha256Hex(new TextEncoder().encode(`${sha256} ${facts.recordId}`))
    ).slice(0, 32),
  );
  const { ID } = pdf.context.trailerInfo;
  const first = ID instanceof PDFArray ? ID.get(0) : id;
  pdf.context.trailerInfo.ID = pdf.context.obj([first, id]);
  return pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
}
