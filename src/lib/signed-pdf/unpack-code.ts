import { inflateSync } from "node:zlib";
import { PDFArray, PDFName, type PDFRawStream } from "pdf-lib";
import { SignedPdfError } from "./signature-page";

export const FILTER = PDFName.of("Filter");
export const PLAIN_PACKING = PDFName.of("FlateDecode");
export const TOO_MUCH_CODE = "A file has too much drawing code";

/** What a part of a page says, one letter for each byte. Only a part that every
 * reader unpacks in the same way is taken. It never unpacks more than `most` bytes. */
export function unpackCode(part: PDFRawStream, most: number): string {
  const { dict } = part;
  const filter = dict.lookup(FILTER);
  const isAlone = filter instanceof PDFArray && filter.size() === 1;
  const packing = isAlone ? filter.lookup(0) : filter;
  const keys = dict.keys(); // `has` doesn't see a key that is null.
  if (
    keys.includes(PDFName.of("DecodeParms")) ||
    (keys.includes(FILTER) && packing !== PLAIN_PACKING)
  ) {
    throw new SignedPdfError("A page has a part that is packed in another way");
  }
  const contents = Buffer.from(part.getContents());
  if (!packing) return contents.toString("latin1");
  try {
    const code = inflateSync(contents, { maxOutputLength: most });
    return code.toString("latin1");
  } catch (error) {
    const isTooLong =
      error instanceof RangeError &&
      "code" in error &&
      error.code === "ERR_BUFFER_TOO_LARGE";
    throw new SignedPdfError(
      isTooLong ? TOO_MUCH_CODE : "A page has a part that can't be read",
    );
  }
}
