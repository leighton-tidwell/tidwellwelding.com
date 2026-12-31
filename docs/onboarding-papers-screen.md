# The pages for documents to sign

What the server tells the pages of the console about published documents to sign. The
code is in `convex/paperState.ts`. No screen calls it yet. Papers that wait to be
published are in `docs/onboarding-look-at-paper.md`.

All three calls need `onboarding.manage`. Who asks decides what else is in an answer.
What an account may not know is left out of its answer, without a field that is empty. Only
`copy` says `no`. A page shows a button only for what the answer says this account may do.
Every button's own call checks it again.

The two accounts that run signing are named by `ADMIN_OWNER_ID` and
`ADMIN_SIGNING_DEVELOPER_ID` (`docs/onboarding-give-paper.md`).

## The list

`paperState.list({ token })` gives a row for every published document to sign, archived
ones too, the newest first: title, edition and its date, when it was published, whether
it is in use, and who has it. The answer is the same for everybody who may ask.

## One document

`paperState.document({ token, taskId })` gives `null` for a document that isn't there and
for any other ID. Otherwise:

| Field                                                               | What it is                                                                                      |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `taskId`                                                            | The task it is given with                                                                       |
| `title`, `editionLabel`, `editionDate`, `pages`, `act`, `statement` | The edition that is given now                                                                   |
| `audience`                                                          | Who can have it: `employee`, `contractor` or `both`. `null` when it doesn't say                 |
| `published`, `stopped`                                              | By whom and when, as in `docs/onboarding-publish-paper.md`                                      |
| `sha256`                                                            | For `paperLook.check`, until somebody was given it. Then `null`                                 |
| `active`, `withdrawnAt`, `signingOn`                                | Whether it is in use, when it was withdrawn, and whether signing is on                          |
| `runsSigning`                                                       | `yes` or `no` for this account. `nobody` without a valid `ADMIN_OWNER_ID`                       |
| `change`                                                            | `stop`, `bringBack`, or `null` for one that was withdrawn or replaced, or a starter task in use |
| `mayGive`                                                           | Whether this account may give it, see below. After the first time, only to the same person      |
| `holder`                                                            | Who has it, or had it last                                                                      |
| `mayReadOpenings`                                                   | `true` once it is signed, for the accounts that can ask `openedBy`                              |

`nobody` is only told to owners and developers. Everybody else gets `no`.

`mayGive` uses the same checks as `paperGiving.give`, without the password (`mayGivePaper` in
`convex/lib/onboardingAssign.ts`). While nobody has had the document, it runs only the checks
that need no person, so `give` can still refuse the one who is picked. After that it runs all of
them for the person who had it last.

### Who has it

| Field                 | Who gets it                  | What it is                                                                                                                     |
| --------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `assignmentId`        | Everybody who may ask        | The person's own task                                                                                                          |
| `name`, `state`       | Everybody who may ask        | `toDo`, `signed` or `closed`. A refusal is `toDo`                                                                              |
| `givenAt`, `signedAt` | Everybody who may ask        | When                                                                                                                           |
| `closed`              | Everybody who may ask        | By whom and when                                                                                                               |
| `problem`             | Everybody who may ask        | `accountOff`, `noLongerFits` or `approveAgain`: why they couldn't sign it now, also after it was signed or closed. Else `null` |
| `copy`                | Everybody who may ask        | The signed copy: `ready`, `making`, or `no` for somebody else's without `signedpapers.read`. `null` until it is signed         |
| `email`, `reason`     | The two accounts             | The account's email, and why the task was closed                                                                               |
| `refused`             | The two accounts             | They refused it or said they don't want to sign: when, and `earlier` or not                                                    |
| `mayClose`            | The two accounts             | Whether this account can close the task                                                                                        |
| `message`             | The account `ADMIN_OWNER_ID` | What they wrote (`null` if there is no text), when, who dealt with it, and its `messageId`                                     |

Rank doesn't decide which rows an account gets, unlike on a person's page: they are the same
for every holder. It does count for `mayGive` and `mayClose`.

Without a valid `ADMIN_OWNER_ID` nobody gets the last four rows.

`approveAgain` is for a task that is still open. The words for signing electronically have
changed since the document was approved, and with other words it can't be opened or signed.

## Who opened the signed copy

`paperState.openedBy({ token, taskId })` gives the newest 10 times that somebody else than
the signer opened the signed copy, with the name and the time, and whether there are
`more`. It is for owners and the account in `ADMIN_SIGNING_DEVELOPER_ID`. Everybody else
gets "You do not have access to that.", the same for every ID.
