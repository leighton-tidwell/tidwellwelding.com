# The daily check of signed files

Every day at 10:00 UTC, an hour after the cleanup of uploads, `start` in
`convex/signedFileCheck.ts` checks that every file signing depends on is still in
storage and is still the one its row means. It counts, and keeps which signed copies are
wrong. It changes, moves and removes no file, and no row but its own. The page "Documents
for signing" names those copies, see [Which copies](#which-copies). The other numbers are
on no screen yet, and nothing waits for the check.

## What it compares

| Part         | Every row of                                      | Compared with storage                                          |
| ------------ | ------------------------------------------------- | -------------------------------------------------------------- |
| `documents`  | `onboardingVersions` that is a document, no video | The version's size and SHA-256                                 |
| `signatures` | `signRecords`                                     | The version's size, and the SHA-256 the signature itself keeps |
| `copies`     | `signFiles`                                       | The copy's size and SHA-256                                    |

- **Missing:** storage has no file under that ID, or the signature's version is gone.
- **Changed:** the file is there, but its size or SHA-256 isn't the row's, or the row
  has none.
- **Marked:** only for a copy. Storage has it as its row says, but the last opening found
  its file gone or another one (`wrongFileAt`, see `docs/onboarding-papers.md`). A copy that
  is missing or changed counts as that, not also as marked.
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
the numbers. `wrongCopies` has the first 100 wrong copies (`WRONG_COPIES`): the ID of each
one's `signFiles` row, and `missing`, `changed` or `marked`. The row holds no name, no title
and no file's ID or name. Nothing removes old rows.

It looks at 100 rows at a time (`PAGE`), each time in a mutation of its own, which
plans the next one with the place to go on from. `finishedAt` is set only after the
last row of the last part. A check without it is still going, stopped halfway or was
taken over, so its numbers aren't the whole. With no signatures at all, a check still
finishes.

Two checks never run side by side: only the newest goes on. So one that stopped doesn't
hold up the next day's, which starts from the beginning. A finished check is closed: a step
that comes again counts nothing.

## Which copies

`signedCopyOpens.foundWrong({ token })` is for who has `signedpapers.read` and isn't locked.
Anybody else is refused. It opens no copy. It gives `null` while no check has finished, and
otherwise what the last finished one found:

| Field       | What it is                                                                |
| ----------- | ------------------------------------------------------------------------- |
| `checkedAt` | When that check finished                                                  |
| `rows`      | For each wrong copy `person`, `paper`, `taskId`, `signedAt` and `problem` |
| `more`      | Whether the check counted more wrong copies than there are rows           |

`problem` is `missing`, `changed` or `marked`. There is no file's ID and no SHA-256 in it. It
says what was wrong at `checkedAt`. A `missing` or `changed` copy whose file is right again
goes from the list with the next check, unless an opening had marked it. A marked one goes
with the first check after an opening found the right file.

A check from before `wrongCopies` was saved names none: `rows` is empty, and `more` is
`true` if it counted any. The screen shows nothing without rows, so the list starts with the
first check after that. The screen is described in `docs/onboarding-papers-screen.md`.
