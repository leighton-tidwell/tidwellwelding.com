# The signed PDF

How a paper becomes the PDF somebody signs. The code is in `src/lib/signed-pdf/`. The job that makes the lasting copy of a signature calls `finishSignedPdf` ([how it works](onboarding-papers.md#the-lasting-copy)), and so does the sample of a loaded paper ([looking at a paper](onboarding-look-at-paper.md)). An uploaded paper goes through `cleanUpload` (`upload-rules.ts`), which calls `cleanOriginal` and then refuses more ([uploading a paper](onboarding-upload-paper.md)). Filling in a W-9 (`tax/w9-form.ts`) uses the font and the check for printable text from the same folder.

1. `cleanOriginal` (`clean-original.ts`) makes a new PDF with the original's pages.
2. The owner reads and approves that cleaned file. Once it is loaded, whoever publishes it looks at it again, with a sample of the signed copy ([publishing](onboarding-publish-paper.md)).
3. `finishSignedPdf` (`finish-signed-pdf.ts`) adds the signature pages after the approved bytes. It is meant only for files that `cleanOriginal` made. It prints the texts of `page-texts.ts`, the same ones that were checked before signing, and draws the page the way the record's layout version says. It refuses a version it doesn't know, and a record without a real ID and time.

**The owner approves the cleaned file, never the original.** Its SHA-256 is the one to save with the approval, and the one `finishSignedPdf` checks before it adds anything. The signature page prints it as "SHA-256 of the document's file". In `finish-signed-pdf.ts`, "the original" means the cleaned file.

## What the cleaned file holds

- Every page, in the same order, with its text, fonts, drawings and links. A link to a place that the paper lists by name becomes a link to that page. The language of the paper stays.
- The title, bookmarks, page labels, marks for screen readers and frames around links are left out.
- The page sizes for a print shop (TrimBox, BleedBox and ArtBox) are left out too. The page itself keeps its size.
- The same original always gives the same bytes.

## What it doesn't check

`cleanOriginal` doesn't judge what a page draws. So a paper for the list is only a fixed file that was checked beforehand, and an uploaded one has to pass more rules ([uploading a paper](onboarding-upload-paper.md)). Open the cleaned file in Chrome, Firefox and Preview before approving it. Compare every page with the original paper in all three. Compare every amount and date digit by digit in all three.

## What is refused

`cleanOriginal` refuses a file outside its limits with one error, "This PDF can't be used for signing". The limits for every paper, test papers too:

- 4 MiB, for the original and for the cleaned file, and 150 pages. A real paper gets less, see below.
- No pictures, also when no page shows one that it lists. That includes a mask that is a picture. A picture that only a setting names that is left out, such as a page's small preview, is left out with it. A logo has to be drawn with lines and shapes.
- 32 separate drawings: the parts that the pages are made of, forms, patterns and drawn letters. One that is used many times counts once. `finishSignedPdf` counts them too, before it draws anything (`count-drawings.ts`).
- 256,000 bytes of drawing code, unpacked, together with the signature pages. A form, a pattern or a drawn letter counts again each time it is looked at. `cleanOriginal` makes the [sample](onboarding-look-at-paper.md) twice, with the texts that take the most code on signature pages and with the statement that takes the most pages, and throws both away. So the count is the sample's own, and a paper whose sample can't be made is refused here already, such as one with a page packed with `/DecodeParms`. The consent wording in `convex/lib/consent.ts` is one of those texts, so its length is part of the count: before a longer wording goes live, clean every paper on the list again to see that it still fits.
- No password, no limits on printing or copying, no form fields, comments, scripts, layers or attached files, and pages of a plain size, 1 to 14,400 points (200 inches) a side. Links are the only thing on a page that may react to a click, and only to a page of the paper, a web address, an email address or a phone number. An address or number may have at most 20 blanks before its `https://`, `mailto:` or `tel:` and at most 2,000 characters after it.
- 64 KB for one text in the file, such as the words that describe a link, and 64 KB for all texts together that are written in pairs of digits, such as `<4A4B>`. The words that a page draws don't count for either.
- Fonts, colors, patterns and masks need the settings that `drawn-values.ts` lists, each of the kind listed there. Several of them also need to fit together, such as a width for each letter of a font, a color table that holds every color it says it has, or a color profile that is for as many colors as the paper says. Each pair of numbers in the `/Domain` or `/Range` of a shading, or of a function that makes a color, goes from a lower number to a higher one. In the `/Range` of a color profile or of a function of type 2 or 3, and in the `/Domain` of a function of type 2, each pair is 0 and 1. A function of type 0 (a table of numbers) takes one number, with 1, 2, 4, 8 or 16 bits for each number in the table. Only a font of the kind `/Type3` may have small drawings for its letters (`/CharProcs`).

A real paper has two more limits: its cleaned file has at most 128 KiB and 10 pages. `cleanOriginal` doesn't know which papers are real, so the list does it (`areSoundLists` in `convex/lib/signPapers.ts`). With one real paper over a limit, neither list can be used. A test paper may have the full 4 MiB and 150 pages.

Some less usual papers are refused too, such as one with a link to a place whose name is written as a text, one whose page is stored in several parts that don't start or end with a blank, one with a function of type 4 (a small program in the file), one with colors that say what white is (CalGray, CalRGB or Lab), one with a shading of type 1 (colors on a surface), one with a color made from two or more named inks, one with a color whose only ink is `/None`, or one whose page, color table or color profile is packed another way than with FlateDecode alone, such as with LZWDecode, ASCIIHexDecode or ASCII85Decode.

Chrome can write a function of type 4 when it prints a page with a repeating pattern of colors, a color gradient that turns around a point (conic), a gradient inside text or on something tilted in 3D, or a mask, such as one that fades something out. Then make the paper again without that effect.

An email printed on an iPhone can hold a color profile with another `/Range`. Then print it from a computer. A paper with CalGray, CalRGB or Lab colors needs to be made again with plain gray, RGB or CMYK colors.

Colors with a profile (ICCBased) are written as the plain colors with as many numbers, and the profile is left out. Viewers use a profile each in their own way. Colors that a paper puts in place of the plain ones (`/DefaultGray`, `/DefaultRGB`, `/DefaultCMYK`) may only be plain or have a profile, and are left out too.

A link ends where its page ends. That is the whole page (MediaBox), also when only a part of it is shown (CropBox). A link that has no area on the page is left out of the cleaned file.

When a link lists its parts, such as one for each line of text, each part ends where the link's box ends. A part without an area there is left out, and so is a link whose parts are all left out. If a part isn't a straight box, such as one along a slanted line of text, and only some of it is in the link's box, the link's whole box can be clicked instead. A slanted part near a corner of the link's box counts as partly inside, also when none of it is in the box.

A link with a drawing of its own is refused, unless the drawing is empty, the way Apple's PDFKit writes it. A frame around a link can become a drawing of its own when another program saves the paper again. Then use the file from the program it was written in.

Saving a refused paper as a new PDF from the program it was written in, without what is refused, usually helps.

## Changing it

- `pdf-reader.ts` reads the original. pdf-lib only gets the new file.
- A key in a page, in a link or in the paper's catalog refuses the file unless it is on one of the two lists for that kind, kept or left out, at the top of `clean-original.ts`. Add a key only when it is known what it does.
- `drawn-values.ts` has a table of the settings that decide how something is drawn, with what each may be, one of the settings that have to be there, and one of what a certain kind takes less of. A key in none of them is copied as it is, unless `clean-original.ts` leaves it out or refuses it. A new line gets its good and bad values in `drawn-values.test.ts`.
- `fits-together.ts` checks settings that depend on each other: how many numbers a color has, how many a function takes and gives, what a picture, a mask, a group or a shading needs with them, that the pairs in the `/Domain` and `/Range` of a function or a shading go up, and how many widths a font needs. A few more are in `together` in `clean-original.ts`. What these say about pictures does nothing as long as every picture is refused. A new rule gets a file that is taken and nearly the same one that isn't, in `clean-original.test.ts`.
- Some lists hold names that the paper chose, such as the names of inks, or of notes about a piece of a page. Such a name isn't looked up in the tables of `drawn-values.ts`, also when it is spelled like a setting. What a note itself says isn't looked up either, because nothing is drawn with it, but a dictionary inside a note is. What `clean-original.ts` refuses is still refused in all of them, but an ink can be named `/CharProcs` when what stands there isn't a dictionary.
- The tests build their own small PDFs. A real paper never goes into the repo.
