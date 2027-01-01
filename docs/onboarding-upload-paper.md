# Uploading a paper

`paperUpload.upload` (`convex/paperUpload.ts`) takes a PDF and its words from a browser.
The server cleans and checks the file itself and saves it as a draft, or says what is
wrong with it. Then it can be looked at (`docs/onboarding-look-at-paper.md`) and
published (`docs/onboarding-publish-paper.md`). No page calls it yet. Only the two accounts that run signing may use anything on this page
(`requireRunsSigning`). That is asked at the start and again when the draft is saved.

| Call          | What it does                                                               |
| ------------- | -------------------------------------------------------------------------- |
| `limits`      | Gives the most bytes and pages, and whether pictures are allowed           |
| `upload`      | Checks a PDF and saves it with its words, or in the place of another draft |
| `cancel`      | Stops an upload, so that nothing is saved even if the check goes on        |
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
3. `save` checks the account, the turn, the words and the title again. It refuses a file
   that was withdrawn, or that a draft or a document has already, also an archived one.
   Then it saves the draft. If it doesn't, the cleaned file is deleted again. After a
   crash the daily cleanup does that.

The file as it was sent is never stored. The draft keeps its SHA-256, and also who
uploaded it, who changed its words last, when, the version of the rules (`RULES_VERSION`)
and a SHA-256 over the words.

## What a file may be

The limits are in `UPLOAD_LIMITS` (`src/lib/signed-pdf/limits.ts`), one set for each
kind of document. For one to sign: 128 KiB, for the file that is sent and for the cleaned
one, and 10 pages. A file over the size isn't read any further. `work` is what reading a
file may cost, so a small file can't unpack to very much. It is a quarter of what
`cleanOriginal` takes without limits of its own.

`cleanUpload` (`src/lib/signed-pdf/upload-rules.ts`) refuses all that `cleanOriginal`
refuses ([The signed PDF](onboarding-signed-pdf.md#what-is-refused)). It also refuses what can look
different in another viewer:

- A font that isn't in the file as a whole TrueType font. Other formats (CFF, Type 1)
  are refused, and so is a file with a second way to draw its letters, such as colors or
  pictures (`font-file.ts`).
- A font in which a letter that is used isn't there, or can be read in two ways: all
  tables that give a letter its drawing have to agree (`font-rules.ts`). A font with one
  byte a letter has the letters of Windows or of a Mac, or only symbols, without letters
  that the PDF names again (`/Differences`). One with two bytes uses the number of the
  drawing itself.
- A font with letters drawn in the PDF, unless each letter gives its size first and then
  only fills lines inside that size.
- Drawing code with a command that doesn't exist, with other values than the command
  takes, or in a place where it may not be (`drawing-code.ts`).
- A font, form, color, pattern, shading or state that the code uses and its own lists
  don't have. A form doesn't get the lists of its page.
- A pattern that takes its color from the page around it.
- Anything see-through, a soft mask, a way of mixing colors other than the normal one,
  and overprint.

Ordinary PDFs from Word and Google Docs have such fonts. One from Pages does too, unless
its font is in the CFF format: then choose another font. Design programs and LaTeX often
write other formats. The programs inside a font that fit its letters to a small screen
aren't judged.

That is checked on the cleaned file, the one people read and sign. Only when a file is
refused does it look at the file as it was sent, to name every reason it finds. The
codes are in `src/lib/signed-pdf/upload-problems.ts`, in the order to tell them. A page
number is there only when it is sure.

Change what a file may be, or how it is cleaned? Then `RULES_VERSION` goes up by one.

## How many in an hour

The site checks at most 5 files in any 60 minutes, for all accounts together
(`MOST_IN_AN_HOUR`). Each check fills memory that the server only gives back later. The
next one gets the answer `limited`, and the page says: "Too many uploads. Try again in an
hour."

`start` counts in the same transaction that lets an upload begin, so two at once can't
both take the last place. From there on each one counts, also one that is refused,
canceled or fails. What is refused before that doesn't: wrong words, a title that is
taken, a turn that is taken, a file that is too big or no PDF.

## Titles

No two documents have the same title, whatever the capitals. Archived and withdrawn ones
count, and so do other drafts.

## Changing a draft and throwing it away

Another PDF for a draft is an upload with `changes`: the old draft and its file go in the
same transaction that saves the new one. If the new one is refused, the old one stays.

Throwing one away deletes its file too, unless something else uses it (`filesInUse` in
`convex/uploads.ts`), and adds a `paper.thrownAway` line with its SHA-256 to the audit
log. An old file that is replaced gets that line too. A draft that is published, or that
wasn't uploaded, can't be changed or thrown away.

`signUploads` has one row for each account: the number of its last upload, whether it is
being checked, canceled or saved, and when its checks of the last hour began.

## Going back to older code

Once there is a draft, the live site never goes back to code from before drafts were
kept: that code's daily cleanup would delete the file. Nobody deploys older code by hand.
Convex can refuse older code too, when a stored row has a field that code doesn't know, or
lacks one it needs. The code that is live then stays up. Fix the problem with a new change
instead.
