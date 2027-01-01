# Opening and signing a paper

`papers.open` and `papers.sign` (`convex/papers.ts`) give a person the document they
have to sign, and sign it. `papers.openSigned` gives the finished copy afterwards. The
page in [Reading and signing a paper](onboarding-read-and-sign.md) calls all three, and
the page of a published document in the console calls the last one
([The pages for documents to sign](onboarding-papers-screen.md)). No document is published yet, so
nobody has one to open or sign. All three work for a person who is locked.

| Part                                                              | Where                                                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------------ |
| Opening and signing, step by step                                 | `convex/papers.ts`                                                 |
| What must be true, and the saving                                 | `convex/lib/signing.ts`                                            |
| The mutation that saves a signature                               | `recordSignature` in `convex/signing.ts`                           |
| The job that makes the lasting copy                               | `convex/signedCopies.ts` and `convex/signedCopyPdf.ts`             |
| Opening the lasting copy, listing problems and starting one again | `convex/signedCopyOpens.ts`                                        |
| The page's texts, its limits, the PDF                             | `src/lib/signed-pdf/` ([The signed PDF](onboarding-signed-pdf.md)) |

## Opening: what it takes and gives

It takes the session token and the assignment's ID. It gives the title, received
or agreed, the statement, the edition's label and date, how many pages, the file's
SHA-256, when the server released it (`releasedAt`, the same time as in the `signOpens`
row), and `file`: the PDF itself, as bytes. It never gives a link or says where the file
is stored, so a screen has to show the bytes it gets.

## Opening: what it checks

1. `find` checks that the assignment is the caller's own, open and one to sign,
   that the document fits their work type, and that its version has a
   `signVersions` row and its file's size and SHA-256, that its file wasn't
   withdrawn, and that it was approved with the current consent wording
   (`requirePaper` in `convex/lib/signing.ts`). It also checks that the person may
   have one:
   [Giving, signing and closing a document to sign](onboarding-give-paper.md). It
   then counts the opening, and refuses a file over 15 MiB (`MAX_BYTES`), because
   Convex can't answer with more than 16. Last, it compares the size of the file in
   storage with the one saved for the version. Nothing has read the file by then.
2. `open` reads the file from storage and works out its size and SHA-256.
3. `release` runs `requirePaper` again. If the size and SHA-256 that `open` worked
   out are the ones saved for the version, it adds a `signOpens` row: who, which
   assignment, which version, which session and when.

Only after that does the file leave the server. A `signOpens` row says that the
server released the file, not that it arrived or that anybody read it.

Somebody else's assignment is refused just like one that was never there. A file
that is missing or isn't the one saved is refused with "The document's file has
changed. Tell the office." A withdrawn file is refused with "This document was
withdrawn, so it can't be opened or signed. Tell the office."

One person can open documents 30 times in a fixed 15-minute window (`OPENS`) and
100 times in a fixed 24-hour window (`DAILY_OPENS`), all documents and all their
sessions together. A refusal in step 1 counts for neither, one in step 2 or 3 for
both. Nobody can open a document over 15 MiB. One over 4 MiB can be opened but not
signed, and none is loaded, so none can be published. A real paper can only be on the
list with at most 128 KiB and 10 pages; a test paper may have 4 MiB and 150 pages.

## The consent wording it was approved with

The `signVersions` row has the version and the SHA-256 of the consent wording in the
sample that was approved (`docs/onboarding-publish-paper.md`). When either isn't that
of the current wording in `convex/lib/consent.ts`, the document can't be given, opened
or signed. Opening and signing answer "This document has to be approved again before
it can be opened or signed. Tell the office." Giving says that it can't be given right
now. There is no way yet to approve a published document again.

What was signed before stays. Signing again still gives the time of the first
signature, and the signed copy opens as before.

## Signing: what it takes and gives

`papers.sign` takes the session token, the assignment's ID and the typed name, and
says what the person was shown: the file's SHA-256, the consent's version and
SHA-256, received or agreed, and the statement's SHA-256. It gives only `signedAt`,
the time of the signature. Signing again gives the time of the first one. It doesn't say
which of the two it was.

## Signing: what it checks

1. `prepare` checks the session, then looks for the person's own earlier signature.
   If there is none, `prepareSignature` (`convex/lib/signing.ts`) checks everything
   that needs neither the file nor the pages: the same checks as when it is saved.
   Then it counts the try. Last, it compares the size of the file in storage with
   the one saved for the version. Nothing has read the file by then. Who may have a
   document to sign is in
   [Giving, signing and closing a document to sign](onboarding-give-paper.md).
2. `sign` reads the file from storage and works out its size and SHA-256. They have
   to be the ones saved for the version.
3. `sign` checks that every text fits the signature page (`requireOnPages`).
4. `signing.recordSignature` checks all of it again in the mutation that saves. It
   alone decides. If anything changed since step 1, or any part of the saving fails,
   nothing is saved.

One person can try 20 times in a fixed 15-minute window, in all their sessions
together (`SIGNS`). A refusal in step 1 doesn't count, and neither does signing
again. A refusal in a later step does.

A document over 4 MiB (`MAX_ORIGINAL_BYTES`) is refused in steps 1 and 4. That is the
most `cleanOriginal` gives, for a test paper too, and leaves room for the signature
pages in a copy that can be at most 15 MiB.

Most refusals say what the person can do. When a text other than the typed name doesn't
fit the page, it names that text and says to tell the office. That is also what
somebody gets whose account has a name over 100 characters or an email over 200, from
before those limits. Every error that isn't one of our own sentences becomes
"Something went wrong. Open this document again to see whether it was signed.",
because it can come after the signature was saved. `papers.sign` then logs the step and
the kind of error, never the error's own words. Convex keeps its own log of an error
inside `prepare` or `recordSignature`, and that one has the message.

## Where the files are

Documents to sign are in Convex file storage. `file.key` on their
`onboardingVersions` row is the file's storage ID, exactly as Convex writes it. The
key of a video is its place in the Resources bucket instead.

`signFiles` is for the finished file of each signature: which `signRecords` row,
the storage ID, the SHA-256, the size and when it was made. Rows are only ever
added, at most one for each signature, and only the job below adds them.

A document to sign gets in by loading it at the command line, or by uploading it
([Uploading a paper](onboarding-upload-paper.md)). An uploaded one can't be looked at or
published yet. What follows here is about a loaded one.

`signDrafts` is for a paper that was loaded, published since or not: the storage ID, the
SHA-256, the size, the pages, the designated owner (the owner account whose id is in
`ADMIN_OWNER_ID`), when, the paper's words and the day of the owner's yes. The words
are the title, the edition and its date, the act (received or agreed), the statement
and the audience. `signLoads` is for each try at loading one: when, the name typed at
the command line, the SHA-256, accepted or refused, and one fixed reason. Who may look
at a loaded paper before it is published is in `docs/onboarding-look-at-paper.md`, and
publishing it in `docs/onboarding-publish-paper.md`. No function gives a storage ID to a
browser. Which papers may be loaded is in `convex/lib/signPapers.ts`, by the SHA-256 of
the file and one over the words: one list for the live site, and one of test papers for
a local backend.

`paperLoading.loadPaper` is the only code that adds to `signLoads`. Only it and
`paperUpload.save` add to `signDrafts`. `loadPaper` is an internal mutation: the command
line can run it, a browser can't, and only the local seed calls it from code.
`docs/onboarding-load-paper.md` says how to run it. It takes the cleaned file, its SHA-256, the words, the day of the yes, the name of who is at the
command line and, for a lost file only, `storeLostFileAgain`.

- It checks the site, the form of the name (not who it is), the owner account in
  `ADMIN_OWNER_ID`, both lists, and the file's size and SHA-256. After storing the file
  it reads it back, compares it again and counts the pages. If that fails, it deletes
  the file it just stored.
- It checks that a signature page can print the words, and compares their SHA-256 with
  the list (`convex/lib/paperWords.ts`). The day of the yes can't be after today.
- A paper that is already there is accepted without storing it twice, if its draft
  and its file are still right, with the same words and the same day.
- If storage no longer has a draft's file, the try is refused. With
  `storeLostFileAgain: true` the file is stored again and the draft gets the new
  storage ID.
- A draft with another owner, size or page count is refused, and so is one whose stored
  file is a different file. `storeLostFileAgain` doesn't change that.
- It answers only `accepted` or `refused`. The reason is in `signLoads`. A run that
  ends with an error saves nothing.

`filesInUse` (`convex/uploads.ts`) also looks a file up in `onboardingVersions`,
`signFiles` and `signDrafts`, so neither the daily cleanup nor a refused quote
request can delete one that a row names. Save the row right after storing the file.
Without a row, a refused quote request that names the file can delete it in its first
hour, and the daily cleanup does once it is over a day old.

`makeTask` and `addVersion` (`convex/lib/onboardingCatalog.ts`) refuse every document. Only
`makePaperTask` there makes one, for `paperPublishing.publish`.

## Withdrawing a paper

`paperWithdrawing.withdrawPaper` blocks one file for good, by the SHA-256 of the
cleaned file. Like the loading job, it is an internal mutation that only the command
line can run. Nothing undoes it. `docs/onboarding-withdraw-paper.md` says how to run
it. It takes the SHA-256, the name of who is at the
command line, and the ID of a version with that file. The version is left out only for
a paper that was never published.

From then on the file is refused in every version that has it:

| What                            | Where                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------- |
| Loading it                      | `paperLoading.loadPaper`, with the reason `withdrawn`                                       |
| Looking at it                   | `paperLook.loaded` leaves it out, `paperLook.check` refuses                                 |
| Publishing it                   | `paperPublishing.publish`, at both checks                                                   |
| Bringing it back                | `onboarding.unretireTask`, after it was archived                                            |
| Setting it behind a starter key | `starterTasks.setTask` ([starter tasks](onboarding-starter-tasks.md))                       |
| Giving it                       | `paperGiving.give`: it gives nothing. A [default list](onboarding-default-list.md) skips it |
| Opening it to sign              | `papers.open`, also when the task was given before                                          |
| Signing it                      | `papers.sign`, at the first check and again when it saves                                   |

A signature from before stays, and its lasting copy is still made. An open task stays
open until one of the two accounts that run signing closes it.

It checks the site, the name, the SHA-256, and that the version is a document's and has
exactly this file. Without a version, the paper has to be on the list for this site or
have a draft. It needs no owner account.

| Table               | What it holds                                                                                                                                                                                             |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signWithdrawals`   | One row for each withdrawn file: the SHA-256, the version if there was one, the designated owner if there was an active one, and when                                                                     |
| `signWithdrawTries` | One row for each try: when, that it came from the command line, the name typed there, the SHA-256, the version, accepted or refused, one fixed reason and, when accepted, the two numbers from the answer |

The first withdrawal also adds a `paper.withdrawn` line to the audit log. An accepted
answer has two numbers, counted in the same transaction over every version with that
file: the open tasks and the saved signatures. Withdrawing it again changes nothing
and gives the numbers of that moment.

## The lasting copy

Each signature is meant to get one PDF: the document exactly as it was, with the
signature pages after it. Nobody has signed one yet, so there is none.

`papers.sign` calls `signing.recordSignature`, which saves the signature. In the
same mutation `queueCopy` (`convex/signedCopies.ts`) adds a `signCopyJobs` row and
plans the first try, so either all of it is saved or nothing. A signature that was
already there gets no second job. The record itself never changes.

One try:

1. `start` takes the turn (`docs/onboarding-paper-turn.md`), counts the try and plans
   the next one. While the turn is taken or another copy goes first, the job waits, and
   that is no try. It starts no try when the copy is there, when another try began
   since or when no try is left.
2. `make` (`convex/signedCopyPdf.ts`, in Node) gets only the job's ID and the turn's
   number. `load` gives it the record and the rows the record names, never the
   account or today's wording.
3. It checks the file's size against the version and its SHA-256 against both the
   version and the record, and that the page's texts still have the fingerprint saved
   in the record (`textsSha256`).
4. It makes the PDF (`finishSignedPdf`), refuses one over 15 MiB, stores it, reads it
   back and compares it.
5. `keep` adds the `signFiles` row and marks the job done, if the try still has its
   turn. If not, the file has no row, so the daily cleanup deletes it, and the log says
   that it was dropped. Nothing here deletes a file.

Tries come at once and then 1, 5 and 15 minutes after the try before
(`RETRY_AFTER`). After that, `sweep` runs every hour (`convex/crons.ts`). It starts at
most 25 jobs without a copy (`SWEEP_ROWS`): first those never tried, then those
whose last try is longest ago. It leaves out a job whose last try began less than 30
minutes ago (`SWEEP_AFTER`), one that waits for the turn and one without tries left. A
job that waits starts when the turn is free. In case nobody started it, the sweep also
starts the first one that waits if the turn is free.

A job gets 28 tries (`MAX_TRIES`): the first, the 3 quick ones and 24 by the sweep,
about a day in all. Waiting for the turn is no try. After the last one the copy has
stopped: nothing tries it again by itself, and it keeps nobody else waiting. It has
stopped once that last try says why it failed, or 30 minutes after it began if it said
nothing. A run that was cut off can then still have its turn for up to 2 minutes, because
the turn's own 30 minutes count from when the run began its work. `isCopyStopped` is the
one place that says a copy has stopped. It is worked out from the job's row, never saved.
The signature stays as it is.

`signedCopyOpens.startAgain` gives a stopped copy 3 more tries (`TRIES_AGAIN`), the first
one at once and the others by the sweep. Then it stops again if there is still no copy.
While the cause stays, these fail too, so look at the `problem` first. It is in the job's
row and in the log, not in the list.

The job goes on for a locked person, and after the person was deactivated or the
document withdrawn.

The job's row holds no name, no typed text and no storage ID. `problem` says why the
last try made no copy. A try that lost its turn says nothing there. A job without a
copy and without a `problem` hasn't been tried, is being tried, was started again and
waits for its next try, or its last try ended without an answer. The log gets the job's ID and the same `problem`, never an error's
own words. It also gets the job's ID when a copy has stopped, 30 minutes after its last
try began, and when a finished file is dropped, with `turn over` or `not needed`.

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
place that says so. If it still isn't there after 24 hours, the person who looks after the
site gets an email (`docs/onboarding-late-copy-email.md`).

## Opening the lasting copy

`papers.openSigned` takes the session token and the assignment's ID. It gives
`{ state: "making" }` while there is no copy yet, also when the job has stopped, or
`{ state: "ready", fileName, file }` with the PDF itself, as bytes. It never gives a link, where the file is stored or the
record's ID.

The person who signed can open their own copy, without any permission. Anybody with
`signedpapers.read` can open everybody's, whatever role the signer has. HR, owners and
developers have that permission by role, and it can be given to or denied for one
person. `onboarding.manage` alone opens nothing. Only tasks to sign have such a copy,
never a W-9. It still works after the document was archived or the signer's account was
turned off. Being locked stops nobody from opening their own copy, but it does stop them
from opening somebody else's. A deactivated person can open nothing.

1. `locate` checks that (`requireSignedCopy` in `convex/lib/signing.ts`) and counts the
   opening. Then it compares the size and SHA-256 that storage has for the file with the
   `signFiles` row (`convex/lib/storedFile.ts`).
2. `openSigned` reads the file and works out its size and SHA-256 itself.
3. `releaseCopy` checks again who is asking, and compares what was read with the row. If
   it is the file that was made, it adds one line to the audit log: who opened it, whose
   copy it is, the ID of the signature's record and the SHA-256 of the file. No title, no
   file name and no storage ID. The line is an `onboarding.ownSignedCopyOpened` for the
   person who signed, and an `onboarding.signedCopyOpened` for anybody else.

Only after that does the file leave the server. Without the line there is no file. The
line says that the server released the file, not that it arrived.

Somebody else's copy, a document nobody signed and an ID that isn't one all get "There is
no signed copy for you to open." One person can ask 30 times in a fixed 15-minute window
(`COPY_OPENS`) and 100 times in a fixed 24-hour window (`DAILY_COPY_OPENS`), all copies
and all their sessions together. One that is still being made counts for both, a refusal
in step 1 for neither.

`fileName` is made from the document's title and the day of the signature in the shop's
time zone, `Example-paper-signed-2027-03-14.pdf` for example. It has only plain letters,
digits and hyphens, and at most 60 characters of the title. A title without any becomes
`document`.

A file that is gone or isn't the one that was made is refused with "The signed copy's
file is missing or has changed. Tell the office." The job's row then gets `wrongFileAt`,
the time an opening first found that. The next opening that finds the right file takes it
off again. Nothing makes such a copy again.

## Copies that need a look

`signedCopyOpens.list` is for anybody with `onboarding.manage` who isn't locked. It opens
no copy. It gives the ones that need somebody to look, only of tasks to sign: the person,
the document's title, when it was signed, how many of its 28 tries are used (starting it
again sets this back to 25), and which of two problems it is. For a late copy it also
gives the job's ID, whether it has stopped (`stopped`) and whether it can be started again
now (`canStart`).

| `problem`    | What it means                                                 |
| ------------ | ------------------------------------------------------------- |
| `wrong file` | An opening found the file gone or another one (`wrongFileAt`) |
| `late`       | There is no copy an hour after signing (`isCopyLate`)         |

Wrong files come first, then late copies, each with the longest first. It gives at most
100 (`LIST_ROWS`) and says in `more` whether there are others. A file that went wrong is
only on this list once somebody tried to open it. The daily check finds the others
(`docs/onboarding-signed-file-check.md`). A late copy that hasn't stopped needs
nobody: the job goes on trying by itself.

`signedCopyOpens.startAgain` starts a stopped copy again, for the same people. It takes
the job's ID from the list and answers `{ started: true }`. It does so once a day for each
copy (`STARTS_AGAIN`), whoever asks: the next time is 24 hours after the last one. For a
copy that was started less than 24 hours ago and for any other job, such as one that
still has tries or whose file went wrong, it changes nothing and answers
`{ started: false }`. Such a call doesn't count, and neither does reading the list. If the
turn is taken, the copy waits and is made later without another click. It adds one line to
the audit log, `onboarding.signedCopyStartedAgain`: who did it, whose signature it is and
the ID of its record. The list and its button are on the page "Documents for signing"
(`docs/onboarding-papers-screen.md`).

## Who opened a copy

The page of a signed document shows the newest 10 to who may know them
(`docs/onboarding-papers-screen.md`). For all documents at once,
`signedCopyOpens.openings` is an internal query to run by hand.
It takes nothing and changes nothing. On the local stack, with the stack's own URL and
admin key as in the Makefile:

```sh
npx convex run signedCopyOpens:openings
```

It gives the `onboarding.signedCopyOpened` lines of the audit log, newest first, at most
100, and says in `more` whether there are others:

```json
{
  "rows": [
    {
      "by": "Example Office",
      "whose": "Example Welder",
      "paper": "Example paper",
      "at": "2027-03-15 04:35"
    }
  ],
  "more": false
}
```

`at` is in the shop's time zone. Signers who opened their own copy aren't in it, and those
lines aren't read, so they can't push another one off. The names and the title are
today's, and there is no email, file name or ID. Somebody whose account has no name is
"Unnamed" with their role, and a document that is gone is "Unknown document".
`copyOpenings` reads the rows, for a screen too.
