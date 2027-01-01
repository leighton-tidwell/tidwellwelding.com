# Looking at a draft

A draft (`docs/onboarding-upload-paper.md`) can't be given to anybody before it is
published (`docs/onboarding-publish-paper.md`). `convex/paperLook.ts` shows the paper's
file, its words, and a sample of the copy a signer gets.
The screen for it is in `docs/onboarding-papers-screen.md`.

Both calls need the permission `onboarding.manage`. HR, owners and developers have it
by default. A draft is only for the two accounts that run signing (`mayRunSigning`). Who
has the permission may also look at a document that is published. The answer is the same
for a draft that isn't there and for one that isn't theirs to see.

## The calls

`paperLook.loaded({ token })` lists the drafts that can be looked at and aren't
published, the one saved last first. For an account that doesn't run signing it is empty.
Each has the SHA-256 of its file (`sha256`), one SHA-256 over its words (`wordsSha256`),
the pages, the words and when it was saved.

`paperLook.check({ token, sha256 })` gives the same about one paper, plus both files
and the sample's SHA-256: `file`, `sample` and `sampleSha256`. There is never a link
to a file or a storage ID. It also shows a paper that is published.

A draft is only there when the server cleaned and checked its file itself, and its words
are still the ones it was saved with (`convex/lib/paperDrafts.ts`). It must not be
withdrawn. On a local backend a test paper counts too (`docs/onboarding-load-paper.md`).
So does a document that was published before there were uploads. Anything else gets "This document can't be shown." If the stored file is gone or isn't
the file that was saved, the answer says to tell whoever looks after the site.

## The sample

`convex/paperSample.ts` makes the sample with the code that finishes a signed copy
(`docs/onboarding-signed-pdf.md`): the paper's own pages, then the signature pages. In
place of a person's name and email it says "SAMPLE. Nobody signed this.", and the
record ID at the top of each signature page is `SAMPLE-nobody-signed-this`.

Then `addSampleBand` (`src/lib/signed-pdf/sample-band.ts`) puts a band with the same
words above every page, the paper's own pages too. Each page gets taller at the top
that a reader sees, also when it is turned or cropped, so the band covers nothing. Only
the sample goes through it: the paper next to it is the stored file, byte for byte, and
a signed copy has no band.

A paper is refused here when its drawing code doesn't close exactly what it opened: a `Q`
without its `q`, or a `q` without its `Q`. It is refused too when that code has one of
these:

- a text or list that isn't closed right
- more than 32 lists inside each other
- a name without a value in a list between `<<` and `>>`, or a value without a name
- a `q` or `Q` inside a list
- a word or sign that isn't clear
- a name with a `#` that isn't followed by two hex digits, or is followed by `00`
- a name of more than 255 bytes, its slash included
- the byte 128 or 255 outside a text or comment
- an inline picture, one written into the drawing code itself (`BI`)

This goes for the pages and for the forms, patterns and drawn letters in the file. The
sample has nothing against a picture stored as its own part of the file, but the cleaning
takes no paper with one.

A paper is also refused when its parts are nested too deep: more than 28 `q` open at the
same time in one part, or more than 20 parts inside each other below the page. Forms,
patterns, soft masks and drawn letters all count, also mixed. Parts that draw each other
in a circle are refused too, and text inside a drawn letter counts as a circle. The count
is an estimate: it can be higher than what a page really draws. It stops at 200,000. Each
different name in a part's drawing code counts with all its letters and its slash. If `Do`,
`gs`, `scn`, `SCN` or `Tf` comes next, everything up to the end of that command counts too.
So does each entry and part. One that is used in several places can count more than once. A
file that needs more isn't taken.

A file can have at most 256,000 bytes of drawing code, unpacked. That includes the code of
the signature pages. A part counts each time it is read, as one byte more than it has. So
a form can count twice, and a drawn letter counts again for each font that has it.

A paper is also refused when a page mixes its colors in any way but plain gray, RGB or
CMYK (the `/CS` of the page's own `/Group`).
A page without a `/Group`, or with one that names no colors, is fine. A `/Group` or
`/CS` that points to nothing is refused.

A file with layers, form fields or notes isn't taken. Links are fine as the cleaning
writes them, without a frame or a drawing of their own.

A paper is also refused when a part with drawing code (a page, a form, a pattern or a
drawn letter) is packed in any way but the plain one: not packed, or `/FlateDecode`
alone and without `/DecodeParms`. In the sample the checked parts are packed again.
Pictures and font files stay as they are.

In the sample a page's own drawing is one closed block (a form named `/SamplePage-…`)
with the page's own fonts, colors and pictures. It draws nothing outside the page's old
box. The page itself draws only the band and then that block. The page keeps its links
and a copy of the paper's lists (fonts, colors, pictures and the rest). Only the paper's
own meaning of plain gray, RGB and CMYK is left out of that copy. The block still has it.

A file can have at most 32 separate drawings: parts of a page, forms, patterns and drawn
letters. One that is used many times counts once.

The cleaning lets none of these through, because it makes such a sample too
(`docs/onboarding-signed-pdf.md`, "What is refused"). Colors with a profile it writes as
plain ones.

A refused paper can't be published. The answer is then "We can't make a sample of this
document.", and to tell whoever looks after the site. What exactly is wrong with the file
is said and saved nowhere. A sample that needs too much time or memory has no sentence of
ours.
Save the original again with another program, one that packs the pages in the plain way
and exports in plain RGB, without layers, form fields or notes. Then upload it again
(`docs/onboarding-upload-paper.md`).

The times in it are fixed, so the same paper gives the same sample every time. It
changes only when the code, the layout, the band or the wording to agree to changes. It is made
again for each look and saved nowhere.

Both files together can be at most 15 MiB, because Convex sends no answer over 16 MiB.

## What is saved

Each look adds one row to `signLooks`, before the files leave the server: the account,
the session, the SHA-256 of the paper, of the sample and of the words, and when. The
permission, the session and the paper are checked again in that step. If one of them
has changed since the start, there is no row and no file.

A row says that the files were handed over. It can't say that they arrived or were
read. Rows are only ever added. Publishing needs one from the last 30 minutes.

One person can look 30 times in 15 minutes and 100 times in 24 hours, over all papers
and sessions. Both limits count when a look starts, so one that ends without a file
counts too. Being refused at the start doesn't count.

Only one paper is worked on at a time. While another look, publishing or a signed copy
has the turn, the answer is "Only one document can be prepared at a time. Try again in
a few minutes." (`docs/onboarding-paper-turn.md`).
