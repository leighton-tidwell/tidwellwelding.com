# The daily check of signed files

Every day at 10:00 UTC, an hour after the cleanup of uploads, `start` in
`convex/signedFileCheck.ts` checks that every file signing depends on is still in
storage and is still the one its row means. It only counts. It changes, moves and
removes no file, and no row but its own. No screen shows the result yet, and nothing
waits for it yet.

## What it compares

| Part         | Every row of                                      | Compared with storage                                          |
| ------------ | ------------------------------------------------- | -------------------------------------------------------------- |
| `documents`  | `onboardingVersions` that is a document, no video | The version's size and SHA-256                                 |
| `signatures` | `signRecords`                                     | The version's size, and the SHA-256 the signature itself keeps |
| `copies`     | `signFiles`                                       | The copy's size and SHA-256                                    |

- **Missing:** storage has no file under that ID, or the signature's version is gone.
- **Changed:** the file is there, but its size or SHA-256 isn't the row's, or the row
  has none.
- **Late copies:** signatures without a finished copy an hour after signing
  (`isCopyLate` in `convex/signedCopies.ts`).

One broken document counts once under `documents` and once more for each signature on it.

It compares with the size and SHA-256 that storage noted when the file arrived. It
doesn't read the files again, and it doesn't look for files that no row names. A
paper that is loaded or uploaded but not published (`signDrafts`) isn't checked either.
`storedState` in `convex/lib/storedFile.ts` does the comparing for one file.

A SHA-256 counts only as 64 hex characters or, from storage, as the base64 of its 32
bytes. `sameSha256` takes both; anything else is changed. Convex's docs say hex, but the
backend of the local stack gives base64.

## The result

Each check has one row in `signedFileChecks`: when it started, when it finished, and
the numbers. It holds no name, no ID and no file's name. Nothing removes old rows.

It looks at 100 rows at a time (`PAGE`), each time in a mutation of its own, which
plans the next one with the place to go on from. `finishedAt` is set only after the
last row of the last part. A check without it is still going, stopped halfway or was
taken over, so its numbers aren't the whole. With no signatures at all, a check still
finishes.

Two checks never run side by side: only the newest goes on. So one that stopped doesn't
hold up the next day's, which starts from the beginning. A finished check is closed: a step
that comes again counts nothing.
