# Opening a paper to sign

`papers.open` (`convex/papers.ts`) gives a person the document they have to sign.
No screen calls it yet, and nothing publishes a document yet, so nobody has one to
open. It works while signing is off, and for a person who is locked.

## What it takes and gives

It takes the session token and the assignment's ID. It gives the title, received
or agreed, the statement, the edition's label, how many pages, the file's SHA-256,
and `file`: the PDF itself, as bytes. It never gives a link or says where the file
is stored, so a screen has to show the bytes it gets.

## What it checks

1. `find` checks that the assignment is the caller's own, open and one to sign,
   that the document fits their work type, and that its version has a
   `signVersions` row and its file's size and SHA-256 (`requirePaper` in
   `convex/lib/signing.ts`). It then counts the opening, and refuses a file over
   15 MiB (`MAX_BYTES`), because Convex can't answer with more than 16.
2. `open` reads the file from storage and works out its size and SHA-256.
3. `release` checks all of step 1 again, except the count and the 15 MiB limit. If
   the size and SHA-256 are the ones saved for the version, it adds a `signOpens`
   row: who, which assignment, which version, which session and when.

Only after that does the file leave the server. A `signOpens` row says that the
server released the file, not that it arrived or that anybody read it.

Somebody else's assignment is refused just like one that was never there. A file
that is missing or isn't the one saved is refused with "The document's file has
changed. Tell the office."

One person can open documents 30 times in a fixed 15-minute window, in all their
sessions together (`OPENS`). A refusal in step 1 doesn't count. Whatever publishes
a document must refuse one over 4 MiB, the most `cleanOriginal` gives. Nobody can
open one over 15 MiB, and one just under that can be opened but gets no signed
copy, because the signature pages make it too big.

## Where the files are

Documents to sign are in Convex file storage. `file.key` on their
`onboardingVersions` row is the file's storage ID, exactly as Convex writes it. The
key of a video is its place in the Resources bucket instead.

`signFiles` is for the finished file of each signature: which `signRecords` row,
the storage ID, the SHA-256, the size and when it was made. Rows are only ever
added, at most one for each signature, and only the job below adds them.

`signDrafts` is for a paper that was loaded and isn't published: the storage ID, the
SHA-256, the size, the pages, the designated owner and when. `signLoads` is for each
try at loading one: when, the name typed at the command line, the SHA-256, accepted
or refused, and one fixed reason. No function gives a draft or its storage ID to a
browser. Which papers may be loaded is in `convex/lib/signPapers.ts`, by SHA-256: one
list for the live site, empty so far, and one of test papers for a local backend.

`paperLoading.loadPaper` is the only code that adds to these two tables. It is an
internal mutation: the command line can run it, a browser can't, and nothing in the
code calls it. `docs/onboarding-load-paper.md` says how to run it. It takes the
cleaned file, its SHA-256, the name of who is at the command line and, for a lost file
only, `storeLostFileAgain`.

- It compares the site, the name, the owner account in `ADMIN_OWNER_ID`, both lists,
  and the file's size and SHA-256. After storing the file it reads it back, compares
  it again and counts the pages. If that fails, it deletes the file it just stored.
- A paper that is already there is accepted without storing it twice, if its draft
  and its file are still right.
- If storage no longer has a draft's file, the try is refused. With
  `storeLostFileAgain: true` the file is stored again and the draft gets the new
  storage ID.
- It answers only `accepted` or `refused`. The reason is in `signLoads`. A run that
  ends with an error saves nothing.

`filesInUse` (`convex/uploads.ts`) looks a file up in `onboardingVersions`,
`signFiles` and `signDrafts`, so neither the daily cleanup nor a refused quote
request can delete one that a row names. Save the row right after storing the file:
until then neither of them keeps it.

`makeTask` and `addVersion` (`convex/lib/onboardingCatalog.ts`) refuse every document.

## The lasting copy

Each signature is meant to get one PDF: the document exactly as it was, with the
signature pages after it. Signing is off, so there is none yet.

`signing.recordSignature` saves the signature. In the same mutation `queueCopy`
(`convex/signedCopies.ts`) adds a `signCopyJobs` row and plans the first try, so
either all of it is saved or nothing. A signature that was already there gets no
second job. The record itself never changes.

One try:

1. `start` counts the try and plans the next one. It does nothing when the copy is
   there or when another try began since.
2. `make` (`convex/signedCopyPdf.ts`, in Node) gets only the job's ID. `load` gives
   it the record and the rows the record names, never the account, today's wording
   or the switch.
3. It checks the file's size against the version and its SHA-256 against both the
   version and the record, and that the page's texts still have the fingerprint saved
   in the record (`textsSha256`).
4. It makes the PDF (`finishSignedPdf`), refuses one over 15 MiB, stores it, reads it
   back and compares it.
5. `keep` adds the `signFiles` row and marks the job done. When two tries ran at
   once, the first one's row stays. The other file has no row, so the daily cleanup
   deletes it. Nothing here deletes a file.

Tries come at once and then 1, 5 and 15 minutes after the try before
(`RETRY_AFTER`). After that, `sweep` runs every hour (`convex/crons.ts`). It starts at
most 25 jobs without a copy (`SWEEP_ROWS`): first those never tried, then those
whose last try is longest ago. It leaves out a job whose last try began less than 30
minutes ago (`SWEEP_AFTER`). It never gives up on a job, but while the cause of a
`problem` stays, every try fails and there is no copy.

The job goes on when signing is off, for a locked person, and after the person was
deactivated or the document withdrawn.

The job's row holds no name, no typed text and no storage ID. `problem` says why a
try made no copy. It is the newest answer since the last try began, so when two tries
overlap it can come from the older one. A job without a copy and without a `problem`
hasn't been tried, is being tried, or its last try ended without an answer. The log
gets the job's ID and the same `problem`, never an error's own words.

| `problem`          | What it means                                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `rows missing`     | The record, its version, the version's `signVersions` row or the replaced record isn't there, or the version's file has no SHA-256 |
| `original missing` | The document's file isn't in storage                                                                                               |
| `original changed` | It isn't the file that was signed                                                                                                  |
| `texts changed`    | The page would not say what was signed, the record has no fingerprint, or it was signed with a page layout this code doesn't have  |
| `too big`          | The copy is over 15 MiB, so nobody could open it                                                                                   |
| `not stored`       | What was stored isn't what was made                                                                                                |
| `not made`         | Something else went wrong, such as an error while reading or storing a file                                                        |

A copy is late when it isn't there an hour after signing. `isCopyLate` is the one
place that says so. No screen shows that yet, and nobody can open a copy yet.
