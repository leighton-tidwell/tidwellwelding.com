# Uploading a paper

`paperUpload.upload` (`convex/paperUpload.ts`) takes a PDF and its words from a browser.
The server cleans and checks the file itself and saves it as a draft, or says what is
wrong with it. Then it can be looked at (`docs/onboarding-look-at-paper.md`) and
published (`docs/onboarding-publish-paper.md`).

The page for it is "Add a document" (`docs/onboarding-papers-screen.md#adding-a-document`).
`changeWords`, `throwAway` and an upload with `changes` are for
[a document that waits](onboarding-papers-screen.md#changing-and-throwing-away). Only the two
accounts that run signing may use any of these calls (`requireRunsSigning`). For an upload
that is asked at the start and again when the draft is saved.

| Call          | What it does                                                               |
| ------------- | -------------------------------------------------------------------------- |
| `limits`      | Gives the most bytes and pages, and whether pictures are allowed           |
| `upload`      | Checks a PDF and saves it with its words, or in the place of another draft |
| `cancel`      | Stops an upload, so that nothing is saved. One that is saved already stays |
| `changeWords` | Gives a draft other words, with the same file                              |
| `throwAway`   | Deletes a draft that was never published                                   |

What a page can act on is an answer with a fixed code and its values, such as the page
number. The server sends no sentences for it.

## Step by step

1. `start` checks the account, the site, the words and the title, counts the check and
   takes the turn for work that fills a lot of memory
   ([One turn for papers](onboarding-paper-turn.md)). A signed copy that waits goes
   first. While the turn is taken the answer is `notChecked`, and nothing is counted.
2. `paperCleaning.clean` runs `cleanUpload`. It stores the cleaned file, reads it back
   and compares its size and SHA-256.
3. `save` checks the account, the turn, the words and the title again, and with `changes`
   whether that draft is still as the page had it. It refuses a file
   that was withdrawn, or that a draft or a document has already, also an archived one.
   It compares the cleaned file, and also the file as it was sent: after a change of the
   rules the same file can be cleaned into another one. Then it saves the draft. If it
   doesn't, the cleaned file is deleted again. After a crash the daily cleanup does that.

The file as it was sent is never stored. The draft keeps its SHA-256, and also who
uploaded it, who changed its words last, when, the version of the rules (`RULES_VERSION`)
and a SHA-256 over the words.

## What a file may be

In short, for whoever sends one:

- A PDF of at most 128 KB and 10 pages, without a password.
- No pictures, so no scan and no photo. A logo has to be drawn with lines and shapes.
- No form fields, comments, layers or attached files. Links are fine.
- Its fonts are inside the file, and nothing in it is see-through.

If a file is refused, saving it again as a new PDF from the program it was written in,
without what is refused, usually helps. The rest of this part is for whoever changes the
rules.

The limits are in `UPLOAD_LIMITS` (`src/lib/signed-pdf/limits.ts`), one set for each
kind of document. For one to sign: 128 KiB, for the file that is sent and for the cleaned
one, and 10 pages. A file over the size isn't read any further. `work` is what reading a
file may cost, so a small file can't unpack to very much. It is a quarter of what
`cleanOriginal` takes without limits of its own.

`cleanUpload` (`src/lib/signed-pdf/upload-rules.ts`) refuses all that `cleanOriginal`
refuses ([The signed PDF](onboarding-signed-pdf.md#what-is-refused)). Of the rest, a file
may only have this:

- **Fonts** that are in the file as a whole TrueType font with one way to draw its letters
  (`font-file.ts`). Other formats (CFF, Type 1) are refused, and so are letters in colors
  or as pictures. A list of letters is as long as it says.
- **Letters** with one drawing each: all places in all tables that have a letter give it
  the same one (`font-rules.ts`). A font with one byte a letter has the letters of Windows
  or of a Mac, or only symbols, without letters that the PDF names again
  (`/Differences`). One with two bytes uses the number of the drawing itself.
- **Letters that are filled**, not drawn as lines. Each outline in a letter has an area, or
  is a single point.
- **Shapes with a size** (`drawn-shapes.ts`): a shape that is filled, closed or cut out is at
  least 0.15 points thick (a box across its longer side, another shape across its longest
  way). A line has a length. A curve with a line along it turns by a right angle at most.
- **Whole pages**: a page that shows only a part of itself (`/CropBox`) is refused.
- **Letters drawn in the PDF**, if each one gives its size first and then only fills lines
  inside that size. They are filled with a plain color.
- **Drawing code** with commands that exist, the values that they take, and each in a
  place where it may be (`drawing-code.ts`). One command has at most 10,000 values. After
  a box (`re`), a new line starts with `m`. A comment ends with its line.
- **Names** from the code's own lists, for a font, form, color, pattern, shading or state.
  A form doesn't get the lists of its page.
- **States** (`gs`) with the settings in `IN_A_STATE` (`upload-rules.ts`), and no number
  below 0. Dashes are set in the drawing code (`d`).
- **Colors** that are set before something is painted, with numbers from 0 to 1, or the
  number of a color that is in its list (`upload-values.ts`). They are gray, RGB or CMYK,
  not named after an ink.
- **Sizes and places** from 1,000 times smaller to 1,000 times bigger than the page's own,
  and not flat. Nothing starts more than 20,000 points from the page's corner.
- **Forms and patterns** on a page. A form has no form or pattern inside, and is drawn
  while the color is plain and letters are filled, at no less than about half its size. A
  pattern has its own colors.
- **Shadings** that go from one place to another, along a line or in circles, without a
  background or a box of their own.
- **Plain paint**: nothing see-through, no groups, no soft mask, no way of mixing colors
  other than the normal one, and no overprint.

Ordinary PDFs printed from Word on a Mac and made by Google Docs have such fonts. Not
tried yet: Word's own "Save as PDF" in its default font, and Word on Windows. One from
Pages has them too, unless its font is in the CFF format: then choose another font. Design
programs and LaTeX often write other formats.

A TrueType font can hold programs that fit its letters to a small screen. The cleaning
writes zeros over them (the tables `fpgm`, `prep` and `cvt`, and the program of each letter),
so a letter is drawn from its lines alone. No size, width or place changes. A letter's
program has to end inside that letter. Documents that are already published keep their bytes.

That is checked on the cleaned file, the one people read and sign. Only when the cleaning
itself refuses a file does it look at the file as it was sent, to name the reasons it can
find. The codes are in `src/lib/signed-pdf/upload-problems.ts`, in the order to tell them. A page
number is there only when it is sure.

Change what a file may be, or how it is cleaned? Then `RULES_VERSION` goes up by one.

## How many in an hour

The site checks at most 5 files in any 60 minutes, for all accounts together
(`MOST_IN_AN_HOUR`). Each check fills memory that the server only gives back later. The
next one gets the answer `limited`.

`start` counts in the same transaction that lets an upload begin, so two at once can't
both take the last place. From there on each one counts, also one that is refused,
canceled or fails. What is refused before that doesn't: wrong words, a title that is
taken, a turn that is taken, a file that is too big or no PDF.

## Titles

An upload, and other words for a draft, can't have the title of another document to sign,
whatever the capitals. Archived and withdrawn ones count, and so do other drafts. Loading
a test paper at the command line doesn't check this.

## Changing a draft and throwing it away

Another PDF for a draft is an upload with `changes`: the old draft and its file go in the
same transaction that saves the new one. If the new one is refused, the old one stays.

Throwing one away deletes its file too, unless something else uses it (`filesInUse` in
`convex/uploads.ts`), and adds a `paper.thrownAway` line with its SHA-256 to the audit
log. An old file that is replaced gets that line too, unless the new one cleans to the
same file. A draft that is published, or that wasn't uploaded, can't be changed or thrown
away.

Two people can have the same draft open. So a page sends `wordsSha256`, the SHA-256 over the
words that it started from (`paperLook.loaded` gives it), with `changeWords`, `throwAway` and
an upload with `changes`. Each of them compares it in the same transaction that changes the
draft, and an upload also before it checks the file. When the words are others by then, the
answer is `changed` and the draft stays as it is. Without `wordsSha256` nothing is compared.

`signUploads` has one row for each account: the number of its last upload, whether it is
being checked, canceled or saved, and when its checks of the last hour began.

## Going back to older code

Once there is a draft, the live site never goes back to code from before drafts were
kept: that code's daily cleanup would delete the file. Nobody deploys older code by hand.
Convex can refuse older code too, when a stored row has a field that code doesn't know, or
lacks one it needs. The code that is live then stays up. Fix the problem with a new change
instead.
