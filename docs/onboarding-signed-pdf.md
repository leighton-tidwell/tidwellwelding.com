# The signed PDF

How a paper becomes the PDF somebody signs. The code is in `src/lib/signed-pdf/`. Nothing calls it yet, and signing is off.

1. `cleanOriginal` (`clean-original.ts`) makes a new PDF with the original's pages.
2. The owner reads and approves that cleaned file.
3. `finishSignedPdf` (`finish-signed-pdf.ts`) adds the signature pages after the approved bytes. It is meant only for files that `cleanOriginal` made.

**The owner approves the cleaned file, never the original.** Its SHA-256 is the one to save with the approval, and the one `finishSignedPdf` checks before it adds anything. The signature page prints it as "SHA-256 of the original": there, and in `finish-signed-pdf.ts`, "the original" means the cleaned file.

## What the cleaned file holds

- Every page, in the same order, with its text, fonts, pictures and links. A link to a place that the paper lists by name becomes a link to that page. The language of the paper stays.
- The title, bookmarks, page labels, marks for screen readers and frames around links are left out.
- The page sizes for a print shop (TrimBox, BleedBox and ArtBox) are left out too. The page itself keeps its size.
- The same original always gives the same bytes.

## What it doesn't check

`cleanOriginal` doesn't judge what a page draws. Only fixed files that were checked beforehand may be used. Open the cleaned file in Chrome, Firefox and Preview before approving it.

## What is refused

`cleanOriginal` refuses a file outside its limits with one error, "This PDF can't be used for signing". The limits:

- 4 MB, for the original and for the cleaned file.
- 150 pages.
- No password, no limits on printing or copying, no form fields, comments, scripts, layers or attached files, and pages of a plain size, 1 to 14,400 points (200 inches) a side. Links are the only thing on a page that may react to a click, and only to a page of the paper, a web address, an email address or a phone number of at most 2,000 characters.

Some less usual papers are refused too, such as one with a link to a place whose name is written as a text.

Saving the paper as a new PDF from the program it was written in, without those parts, usually helps.

## Changing it

- `pdf-reader.ts` reads the original. pdf-lib only gets the new file.
- A key in a page, in a link or in the paper's catalog refuses the file unless it is on one of the two lists for that kind, kept or left out, at the top of `clean-original.ts`. Add a key only when it is known what it does.
- The tests build their own small PDFs. A real paper never goes into the repo.
