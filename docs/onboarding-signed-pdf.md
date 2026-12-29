# The signed PDF

How a paper becomes the PDF somebody signs. The code is in `src/lib/signed-pdf/`. Nothing calls `cleanOriginal` or `finishSignedPdf` yet, and signing is off. Filling in a W-9 (`tax/w9-form.ts`) uses the font and the check for printable text from the same folder.

1. `cleanOriginal` (`clean-original.ts`) makes a new PDF with the original's pages.
2. The owner reads and approves that cleaned file.
3. `finishSignedPdf` (`finish-signed-pdf.ts`) adds the signature pages after the approved bytes. It is meant only for files that `cleanOriginal` made.

**The owner approves the cleaned file, never the original.** Its SHA-256 is the one to save with the approval, and the one `finishSignedPdf` checks before it adds anything. The signature page prints it as "SHA-256 of the approved file". In `finish-signed-pdf.ts`, "the original" means the cleaned file.

## What the cleaned file holds

- Every page, in the same order, with its text, fonts, pictures and links. A link to a place that the paper lists by name becomes a link to that page. The language of the paper stays.
- The title, bookmarks, page labels, marks for screen readers and frames around links are left out.
- The page sizes for a print shop (TrimBox, BleedBox and ArtBox) are left out too. The page itself keeps its size.
- The same original always gives the same bytes.

## What it doesn't check

`cleanOriginal` doesn't judge what a page draws. Only fixed files that were checked beforehand may be used. Open the cleaned file in Chrome, Firefox and Preview before approving it. Compare every page with the original paper in all three. Compare every amount and date digit by digit in all three.

## What is refused

`cleanOriginal` refuses a file outside its limits with one error, "This PDF can't be used for signing". The limits:

- 4 MB, for the original and for the cleaned file.
- 150 pages.
- No password, no limits on printing or copying, no form fields, comments, scripts, layers or attached files, and pages of a plain size, 1 to 14,400 points (200 inches) a side. Links are the only thing on a page that may react to a click, and only to a page of the paper, a web address, an email address or a phone number. An address or number may have at most 20 blanks before its `https://`, `mailto:` or `tel:` and at most 2,000 characters after it.
- 64 KB for one text in the file, such as the words that describe a link.
- Fonts, pictures, colors, patterns and masks need the settings that `drawn-values.ts` lists, each of the kind listed there. Several of them also need to fit together, such as a width for each letter of a font, a range for each color of a picture, or a table that holds all of its colors. A picture may have at most 70 million dots.

Some less usual papers are refused too, such as one with a link to a place whose name is written as a text, one whose page is stored in several parts that don't start or end with a blank, or one whose page is packed another way than with FlateDecode alone, such as with LZWDecode or ASCII85Decode.

A link ends where its page ends. That is the whole page (MediaBox), also when only a part of it is shown (CropBox). When a link lists its parts, such as one for each line of text, each part ends where the link's box ends. A part without an area there is left out of the cleaned file, and so is a link that has no area on the page, or whose parts are all left out. A link with a drawing of its own is refused, unless the drawing is empty, the way Apple's PDFKit writes it.

Saving a refused paper as a new PDF from the program it was written in, without what is refused, usually helps.

## Changing it

- `pdf-reader.ts` reads the original. pdf-lib only gets the new file.
- A key in a page, in a link or in the paper's catalog refuses the file unless it is on one of the two lists for that kind, kept or left out, at the top of `clean-original.ts`. Add a key only when it is known what it does.
- `drawn-values.ts` has a table of the settings that decide how something is drawn, with what each may be, one of the settings that have to be there, and one of what a certain kind takes less of. A key in none of them is copied as it is, unless `clean-original.ts` leaves it out or refuses it. A new line gets its good and bad values in `drawn-values.test.ts`.
- `fits-together.ts` checks the settings that depend on each other: how many numbers a color has, how many a function takes and gives, and what a picture, a mask, a shading or a font needs with them. A few more are in `together` in `clean-original.ts`. A new rule gets a file that is taken and nearly the same one that isn't, in `clean-original.test.ts`.
- The tests build their own small PDFs. A real paper never goes into the repo.
