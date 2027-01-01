# Publishing a draft

Publishing turns a draft (`docs/onboarding-upload-paper.md`) into the document that can
be given to sign (`docs/onboarding-give-paper.md`). The code is in
`convex/paperPublishing.ts`, and the page that calls it is in
`docs/onboarding-publish-page.md`.

Only the two accounts that run signing can publish, and they need the permission
`onboarding.manage` too (`requireRunsSigning`). It doesn't matter which of them uploaded
the draft.

Several documents can be published beside each other. The same file can never be
published twice: an archived document counts, and so does one that was withdrawn
(`docs/onboarding-withdraw-paper.md`). From then on nothing depends on the draft.

## The call

`paperPublishing.publish` takes what `paperLook.check` gave
(`docs/onboarding-look-at-paper.md`), and no text of the paper:

| Argument           | What it is                                                                 |
| ------------------ | -------------------------------------------------------------------------- |
| `token`            | The session token                                                          |
| `sha256`           | The SHA-256 of the paper's file                                            |
| `sampleSha256`     | The SHA-256 of the sample                                                  |
| `wordsSha256`      | The SHA-256 over the paper's words                                         |
| `statementChecked` | The first box: the statement and the document were checked and may be used |
| `sampleChecked`    | The second box: every page of the sample was looked at                     |
| `password`         | The caller's own                                                           |

## What it answers

| `result`       | What it means                                                             |
| -------------- | ------------------------------------------------------------------------- |
| `published`    | It is published. With its `taskId`                                        |
| `already`      | This document is published already                                        |
| `draftWording` | The consent wording is still a draft                                      |
| `changed`      | The words, the sample or the consent wording changed since the look       |
| `lookAgain`    | This account didn't get both files in this session in the last 30 minutes |
| `wrong`        | The password is wrong                                                     |
| `limited`      | Too many wrong passwords. With `retryAt`, when the next try can be made   |

Anything else is an error with a sentence: no permission, a box that isn't ticked, a
paper that can't be shown, a stored file that is gone or changed, a sample that can't be
made, too many tries, and another document being prepared (`docs/onboarding-paper-turn.md`).
A sample can't be made when, for example, the paper's pages are packed in another way than
the plain one. The original then has to be saved again (`docs/onboarding-look-at-paper.md`).
Everything but `published` saves no document. When no answer comes, look at the list of
tasks before trying again.

`paperPublishing.canPublish({ token, sha256 })` gives the `state` of one file before
anybody types a password: `open`, `already` or `draftWording`. It needs
`onboarding.manage`. Without `sha256`, as a page that was open before asks it, the answer
is only about the consent wording.

## What it checks

1. `start` checks the account, that the draft is one the server checked, with the words it
   was saved with, that its file wasn't withdrawn or published, that the consent wording
   is checked (`checkedWording` in `convex/lib/consent.ts`), and the look: a row in
   `signLooks` with the same account, the same session and all three SHA-256, at most 30
   minutes old and not older than the last change of the draft. Then it counts the try
   and takes the turn.
2. `publish` makes the sample again, which reads the stored file and compares its
   size and SHA-256. The sample has to be the same as the one that was looked at.
3. `save` checks everything from step 1 again, without counting or taking a turn, and
   compares the size and SHA-256 that storage has for the file. The consent wording in
   the new sample has to be the checked one. The password comes last, so a refusal
   neither compares it nor uses up one of its tries.

One person can try 20 times in 15 minutes. Being refused in step 1 doesn't count.
Wrong passwords have the same limits as everywhere else.

## What it saves

All of it in one mutation, or nothing:

- the task, for contractors, and its version 1 with the same stored file
- a `signVersions` row: received or agreed, the statement, the edition, its date,
  the pages, and the version and SHA-256 of the consent wording in the sample
- a line in the audit log: who, the version, both SHA-256, the SHA-256 of the
  statement, the edition and its date, the act, the audience, and the version and
  SHA-256 of the consent wording

The words come from the draft. Nobody is given the document by publishing it.

## Afterwards

`paperLook.loaded` leaves the paper out, and `paperLook.check` still shows it. The
draft can't be changed or thrown away any more. The document takes no new version. It can
be archived like any task. Only an account that runs signing can bring it back, and
nobody after it was withdrawn (`docs/onboarding-withdraw-paper.md`). It can be given,
opened and signed only while the consent wording in its sample is the current one
(`docs/onboarding-papers.md`).

## Who published it, and who stopped it

`paperHistory.list({ token })` (`convex/paperHistory.ts`) gives a row for every document
to sign, archived ones too. It needs `onboarding.manage`. No screen calls it yet.

| Field       | What it is                                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| `taskId`    | The document                                                                                                   |
| `published` | Who published the edition that is given now, and when. `null` when it has none                                 |
| `stopped`   | Who stopped using it last, and when. `null` while the document is in use, and when nothing says who stopped it |

`by` is the name, or "Unnamed HR" and the like for an account without one, and `null`
when the account is gone. There is never an email. `at` is the time. `published` comes
from the current version, and `stopped` from the audit log. Withdrawing a paper doesn't
stop its document (`docs/onboarding-withdraw-paper.md`), so it isn't in here.

## The consent wording

It is in `convex/lib/consent.ts`. `CHECKED` there says which version and text were
checked, when and by whom. With any other version or text the wording is a draft: it
can be looked at in the sample, but nothing can be published with it. After a
document is published the wording can't change: there is no way yet to approve that
document again with other wording, and with other wording it can't be given, opened
or signed. The wording is part of what has to fit (`docs/onboarding-signed-pdf.md`), so
with a longer one a draft can be refused that was fine before. Then it has to be uploaded
again.
