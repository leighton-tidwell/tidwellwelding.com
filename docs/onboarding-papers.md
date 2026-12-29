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
a document must refuse one over 15 MiB, or nobody can open it.

## Where the files are

Documents to sign are in Convex file storage. `file.key` on their
`onboardingVersions` row is the file's storage ID, exactly as Convex writes it. The
key of a video is its place in the Resources bucket instead.

`signFiles` is for the finished file of each signature: which `signRecords` row,
the storage ID, the SHA-256, the size and when it was made. Rows are only ever
added, and nothing adds one yet.

`filesInUse` (`convex/uploads.ts`) looks a file up in both tables, so neither the
daily cleanup nor a refused quote request can delete one that a row names. Save the
row within a day of storing the file: until then the file looks abandoned.
