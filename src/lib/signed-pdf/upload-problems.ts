import { MAX_ORIGINAL_BYTES } from "./limits";

/** Why an uploaded PDF is refused, in the order that it is told. The words for them
 * are on the page that shows them. */
export const UPLOAD_PROBLEMS = [
  "picture",
  "notPdf",
  "password",
  "size",
  "pages",
  "form",
  "hidden",
  "seeThrough",
  "font",
  /** More drawing code than fits with the signature pages. */
  "detailed",
  "unreadable",
] as const;
export type UploadProblem = (typeof UPLOAD_PROBLEMS)[number];

export type FoundProblem = {
  code: UploadProblem;
  /** Where the first one is, if that is known. */
  page?: number;
  /** For "size", in KB, and for "pages": what the file has, and the most it may. */
  found?: number;
  most?: number;
};

export const inOrder = (found: FoundProblem[]): FoundProblem[] =>
  UPLOAD_PROBLEMS.flatMap(
    (code) => found.find((one) => one.code === code) ?? [],
  );

/** Whether a PDF seems to have a picture in it, without reading it as one. Only to
 * tell why a file is refused: a picture is never packed together with other parts,
 * so its mark is there to see in any file, also in one that is too big to read. */
export const seemsToHavePicture = (file: Uint8Array): boolean =>
  /\/Subtype[\0\t\n\f\r ]*\/Image(?![A-Za-z])/.test(
    new TextDecoder().decode(file.subarray(0, MAX_ORIGINAL_BYTES)),
  );

/** What is wrong with a file that is over the limit. Nothing reads it further, so
 * the page can ask this too, before it sends one. */
export const tooBig = (file: Uint8Array, most: number): FoundProblem[] => [
  ...(seemsToHavePicture(file) ? [{ code: "picture" as const }] : []),
  { code: "size", found: Math.ceil(file.length / 1024), most: most / 1024 },
];

/** A PDF says what it is somewhere in this many bytes. */
const START = 1024;
/** What is wrong with a file that is refused without reading it: too big, or no
 * PDF. Empty for all others. */
export function refusedUnread(file: Uint8Array, most: number): FoundProblem[] {
  if (file.length > most) return tooBig(file, most);
  const start = new TextDecoder().decode(file.subarray(0, START));
  return start.includes("%PDF-") ? [] : [{ code: "notPdf" }];
}
