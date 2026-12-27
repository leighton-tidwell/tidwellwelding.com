# The signed PDF

How a paper becomes the PDF somebody signs. The code is in `src/lib/signed-pdf/`. Nothing calls it yet, and signing is off.

1. `cleanOriginal` (`clean-original.ts`) makes a new PDF with the original's pages.
2. The owner reads and approves that cleaned file.
3. `finishSignedPdf` (`finish-signed-pdf.ts`) adds the signature pages after the approved bytes. It is meant only for files that `cleanOriginal` made.

**The owner approves the cleaned file, never the original.** Its SHA-256 is the one to save with the approval, and the one `finishSignedPdf` checks before it adds anything.

## What the cleaned file holds

- Every page, in the same order, with its text, fonts, pictures and links. A link to a named place in the paper becomes a link to that page. The language of the paper stays.
- The title, bookmarks, page labels and marks for screen readers are left out.
- The same original always gives the same bytes.

## What is refused

`cleanOriginal` gives one error, "This PDF can't be used for signing", for every file it can't take over whole. The limits:

- 4 MB, for the original and for the cleaned file.
- 150 pages.
- No password, form fields, comments, scripts or layers. Links are the only thing on a page that may react to a click, and only to a page of the paper, a web address, an email address or a phone number.

Saving the paper as a new PDF from the program it was written in, without those parts, usually helps.

## Changing it

- `pdf-reader.ts` reads the original. pdf-lib only gets the new file.
- A key in a page, in a link or in the paper's catalog that isn't on one of the lists at the top of `clean-original.ts` refuses the file. Add a key only when it is known what it does.
- The tests build their own small PDFs. A real paper never goes into the repo.
