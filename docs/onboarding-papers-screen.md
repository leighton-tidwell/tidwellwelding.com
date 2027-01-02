# The pages for documents to sign

Three screens of the console are about documents to sign: the list, at `/admin?screen=papers`,
one document, at `/admin?screen=paper&id=<its task>`, and the page that [adds
one](#adding-a-document), at `/admin?screen=paper-add`. A document that waits to be published
has no task, so its address holds the SHA-256 of its file. Once it is published from there,
the page goes on under the address of its task. The page that adds one also [changes
one](#changing-and-throwing-away) that waits, with that SHA-256 as its `id`. "Try again" in
the list starts a signed copy again, see [Files that need attention](#files-that-need-attention).

The code is in `src/app/admin/papers.tsx`, `files-attention.tsx`, `wrong-copies.tsx`, the
`paper*.tsx` files beside them and `convex/paperState.ts`. What the server gives for a
paper that waits is in `docs/onboarding-look-at-paper.md`. What can be done with a
document is in `docs/onboarding-publish-page.md`, `docs/onboarding-publish-paper.md`,
`docs/onboarding-give-page.md`, `docs/onboarding-give-paper.md`,
`docs/onboarding-close-task.md` and, for stopping its use and bringing it back,
`docs/onboarding-tasks-and-documents.md`.

The page of a published document shows its title, edition and date, who published it and
when, its pages, who can get it, what signing means and the exact statement. A note says
when it was withdrawn, and only otherwise that it is no longer in use.

"Who has it" has a part for each person who has the document or had it. Whoever still has to
sign comes first, and in each group the one who was given it last. At first it shows 10 people,
and "Show all" shows the others too. Each person's part says how far they are, and when they
signed or said no, what they wrote, the signed copy, and who opened that copy. Each of these
shows only as far as the server tells it to this account. While nobody has a document that is
in use and not withdrawn, a note on top says so to whoever can give it, to the two accounts
that run signing, and to owners and developers while `runsSigning` is `nobody`. Others read
who can give it.

The way in is the row "Documents" under "Set up" on Onboarding, for who has
`onboarding.manage`, and the same row in Settings for who also has `settings.shop`
(`docs/onboarding-default-lists.md`). The Videos page
has a row to it too. The link back always leads to Onboarding.

For published documents the server has four calls in `paperState`: `list`, `document`,
`openedCopy`, and `openedBy` for a page that was open before `openedCopy` was there. The
documents that wait, and the files of both kinds, come from the two calls in `paperLook`. All
six need `onboarding.manage`.
In `paperState`, who asks decides what else is in an answer. What an account may not know
is left out of its answer, without a field that is empty. Only `copy` says `no`. A button
shows only for what the server says this account may do, and its own call checks it again.

The two accounts that run signing are named by `ADMIN_OWNER_ID` and
`ADMIN_SIGNING_DEVELOPER_ID` ([who they are](admin-rbac-jobs.md)).

## The list

"Ready to look at" has the drafts from `paperLook.loaded`. It is only there for the two
accounts that run signing (`runsSigning` in `people.me`), and only when a draft waits. For
anybody else the page doesn't ask for them. "Published" has the ones below.

The last row is always the W-9. It is part of the site, so it opens nothing. It says "Not
turned on yet" as a fixed text, which has to change once people can get a W-9.

`paperState.list({ token })` gives a row for every published document to sign, archived
ones too, the newest first: title, edition and its date, what signing it means (`act`), when it
was published, whether it is in use (`active`), whether it was `withdrawn`, and `holders`: the
name and state of everybody who has it or had it. `holder` is the first of them. The answer is
the same for everybody who may ask.

While only one person ever had it, a row names them and their state. With more than one it says
how many people have it open or signed it, and a closed task doesn't count there. When all of
them are closed, the row names the one with the newest task. When nobody ever had it, the row
says "Nobody has it yet" while it is in use and not withdrawn, and nothing about people
otherwise.

Before that, a row says "Withdrawn", or "No longer in use" for one that was stopped and not
withdrawn.

## Adding a document

The button "Add a document" on the list is only there for the two accounts that run signing.
They choose a PDF and enter its title, edition and date. Choosing what signing means fills in
the statement. They can edit it. Changing the choice replaces only a blank statement or one
of the two suggested sentences. A draft opens with its saved words.
Everything is required. Who can get it is always contractors.
Anybody else who opens the page's address gets another screen instead.

`paperUpload.limits` gives the size and the number of pages that a file can have, for each
choice of what signing means. Until one is chosen, the page shows those for "They agree to
it". A file that is too big is refused in the browser and not sent. What else a file may be,
how many are checked in an hour and which titles are taken is in
`docs/onboarding-upload-paper.md`.

"Add and check" sends the file and the words with `paperUpload.upload`. Nothing is saved
before the server has checked the file and the words. Then the page of the new document opens,
where the document and a sample of the signed copy can be looked at. While the check runs, the
boxes are locked. "Cancel" then stops it with `paperUpload.cancel` and what was typed stays. If
the document was saved just before, it opens. When "Cancel" itself fails, the page says so and the
check goes on.

Going to another page of the console stops the check too, after a question. Closing or
reloading the tab asks as well, but doesn't stop the check. A document that is saved after
that, or was just before they left, is under "Ready to look at".

When the connection is lost during the check, the page cancels it and learns from that answer
whether the document was saved. When no answer comes to that either, it says that it doesn't
know, and to look at the list first.

A refusal stands at the box it is about and the focus goes there: at the file, the title, the
edition or the statement. Too many uploads, a check that didn't work and a document that was
changed or is gone meanwhile stand above the buttons. Of several problems with a file only the
first is shown. The texts are in `src/app/admin/paper-refusals.ts`.

## Changing and throwing away

The page of a document that waits has two buttons for the two accounts that run signing.

"Change the words" opens the same form with everything filled in. Without another PDF, "Save
and check" sends only the words, with `paperUpload.changeWords`. With one, it sends both with
`paperUpload.upload`, and the new document takes the place of the one in `changes`. After
either, the document's page opens anew once the list has it, so both files have to be looked at
again. When nothing was changed, nothing is sent. When the document was published or thrown
away meanwhile, the form says so and keeps what was typed. It also sends `wordsSha256`, the
words it started from. When the other account changed them meanwhile, the server saves nothing,
and the form says so and keeps what was typed too.

"Throw it away" asks first and then calls `paperUpload.throwAway`. The list opens after it and
says that the document is gone, or that it was published already. When no answer comes, the
page says so and stays, if the document is still there. The question goes away when the words
change while it is open. When they changed just before the yes arrived, nothing is thrown away
and the page says so.

## Files that need attention

This part of the list's page shows signed copies that are late, or whose file an opening
found gone or changed. It is there only when there is one. The rows, their order and the
button's rules come from `signedCopyOpens.list` and `startAgain`: "Copies that need a look" in
`docs/onboarding-papers.md`.

| Row                                 | What it says                               | "Try again" |
| ----------------------------------- | ------------------------------------------ | ----------- |
| The file is gone or changed         | The site is keeping this file back         | No          |
| Late, and the site still tries      | The site tries again by itself             | No          |
| Late and stopped                    | Tell whoever looks after the site          | No          |
| The same, and it can start now      | Also: press it once they say it is fixed   | Yes         |
| Late, and just pressed on this page | The site is trying again, look again later | No          |

The list depends on the time, and Convex tells an open page only about changed data. So the
page asks again every minute (`ASK_EVERY` in `src/app/admin/ask-again.ts`) and keeps the last
answer on the screen meanwhile. A document's own page does the same.
Whether a copy can be started is always the server's answer, never this computer's clock.

A row that was just pressed changes back once the list has said that the site tries again,
and then that it has stopped. If the answer to the press comes only after all of that, for
example because the computer was offline for hours, the row stays as it is until the page is
loaded again.

If a button or a row goes away while the focus is in it, the focus goes to the row's
sentence, to the heading of this part, or to the page's heading when the last row is gone.

## Signed copies with a wrong file

Below that part, whoever has `signedpapers.read` sees the signed copies that the last daily
check found wrong: whose it is, the document, when it was signed and what is wrong. Each row
opens the document's page. It is there only when the check named at least one. For anybody
else the page doesn't ask, and the server would refuse. The page itself needs
`onboarding.manage`, so somebody with `signedpapers.read` alone doesn't reach the list. The
rows come from `signedCopyOpens.foundWrong`: "Which copies" in
`docs/onboarding-signed-file-check.md`.

A copy that somebody tried to open can be in both parts: there at once, here after the next
daily check.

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
| `active`, `withdrawnAt`                                             | Whether it is in use, and when it was withdrawn                                                 |
| `runsSigning`                                                       | `yes` or `no` for this account. `nobody` without a valid `ADMIN_OWNER_ID`                       |
| `change`                                                            | What this account may do to the document: `stop`, `bringBack` or `null`, see below              |
| `mayGive`                                                           | Like `mayGiveAnyone` until somebody gets it. Then the most recent holder's `mayGive`, see below |
| `mayGiveAnyone`                                                     | Whether this account may give it to somebody who never had it, also while others have it        |
| `holders`                                                           | Everybody who has it or had it, see below. One entry for each person, with their newest task    |
| `holder`                                                            | The first of `holders`. The page doesn't use it                                                 |
| `mayReadOpenings`                                                   | The same field for `holder` alone. The page doesn't use it                                      |

`nobody` is only told to owners and developers. Everybody else gets `no`.

`change` is `null` for a document that was withdrawn or replaced, for a starter task in use, and
for one that is no longer in use when the account doesn't run signing.

"Stop using it" and "Bring it back" are under "About this document", for what `change` says.
Both ask first. What they do is in `docs/onboarding-tasks-and-documents.md`.

`mayGiveAnyone` checks whether this account can give the document before picking a person.
It uses the checks in `paperGiving.give` that need neither a person nor a password
(`mayGivePaper` in `convex/lib/onboardingAssign.ts`). Until somebody gets the document,
`mayGive` says the same thing.

After that, `mayGive` is for the person who got it last. In each entry of `holders` it is
for that person. Both are always `false` unless the account runs signing. For those two
accounts they check whether the document can go to that person again, without asking for
the password. Other givers can still give it again from the person list
(`paperGiving.people`) even when `mayGive` is `false`.

### Who has it

An entry of `holders`, the newest task first:

| Field                 | Who gets it                   | What it is                                                                                                                                                                                                |
| --------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assignmentId`        | Everybody who may ask         | The person's own task                                                                                                                                                                                     |
| `name`, `state`       | Everybody who may ask         | `toDo`, `signed` or `closed`. A refusal is `toDo`                                                                                                                                                         |
| `givenAt`, `signedAt` | Everybody who may ask         | When                                                                                                                                                                                                      |
| `closed`              | Everybody who may ask         | By whom and when                                                                                                                                                                                          |
| `problem`             | Everybody who may ask         | `accountOff`, `noLongerFits` or `approveAgain`: why they couldn't sign it now, also after it was signed or closed. `accountOff` is also given for somebody who is invited and not active yet. Else `null` |
| `copy`                | Everybody who may ask         | The signed copy, see below. `null` until it is signed                                                                                                                                                     |
| `userId`, `email`     | The two accounts              | Whose account it is. No `userId` for their own except as noted below                                                                                                                                      |
| `reason`              | The two accounts              | Why the task was closed (not told about their own document)                                                                                                                                               |
| `refused`             | The two accounts              | Which one they `said`, `refused` or `wontSign`, when, and `earlier` or not                                                                                                                                |
| `otherDecides`        | The two accounts              | `true` after a refusal, for the one that doesn't decide about it                                                                                                                                          |
| `mayClose`            | The two accounts              | Whether this account can close the task                                                                                                                                                                   |
| `mayGive`             | Everybody who may ask         | Whether this account runs signing and may give it to this person again                                                                                                                                    |
| `mayReadOpenings`     | Who can ask `openedCopy`      | `true` once they signed it                                                                                                                                                                                |
| `message`             | The one that decides about it | What they wrote (`null` if there is no text), `textRemoved` if it was removed, when, who dealt with it, its `messageId`                                                                                   |

`copy` is `no` for somebody else's copy without `signedpapers.read`, whatever became of it.
Otherwise it is `ready`, `making` while the site still tries, or `stopped` when it no longer
does (`isCopyStopped` in `convex/signedCopies.ts`). `making` and `stopped` have the same
heading on the page and different sentences. The button to start it again is only in
"Files that need attention".

Which account decides about a "no" is in `docs/onboarding-give-paper.md`, "After a no".

Rank doesn't decide which rows an account gets, unlike on a person's page. It doesn't count for
`mayGive` and `mayClose` either.

In `holders`, a giver with `onboarding.give.anyone` also gets `userId` for open tasks they gave,
including their own, so the page can confirm the person picked.

Without a valid `ADMIN_OWNER_ID` nobody gets `email`, `reason`, `refused`,
`otherDecides`, `mayClose` or `message`.

`approveAgain` is for a task that is still open. The words for signing electronically have
changed since the document was approved, and with other words it can't be opened or signed.

## Looking at both files

The page of a paper that waits calls `paperLook.check` when it opens. The server counts such
a call, and saves a look just before it returns both files. So the page keeps them and never
asks at each press. It asks again only when "Try again" is pressed after an error, and by
itself when publishing answers `changed` or `lookAgain` (`docs/onboarding-publish-page.md`).
There is no "Try again" when the file isn't the one that was saved, or when its sample can't
be made.

Each file opens from the page's memory in a new tab, and the page then says "Opened". When
the browser blocks the tab, the file can be downloaded instead, and the page then says
"Downloaded". Both marks are only on the page: the server doesn't know them, and they are
gone when the page is left. The files being there, and each mark, are also in a status
region, so a screen reader says them.

A published one shows the same two buttons, without the marks, for as long as it is in use,
not withdrawn and nobody was given it. There the first press gets the files. When they come
after the person left the page, nothing is opened or saved. After an answer that no other try
can change the buttons go away, because every press would count as another look.

When a document goes away while its page is open, the focus goes to the heading that says it
can't be shown.

## Who opened the signed copy

`paperState.openedCopy({ token, assignmentId })` gives the newest 10 times that somebody else
than the signer opened that person's signed copy, with the name and the time, and whether there are
`more`. It is for owners and the account in `ADMIN_SIGNING_DEVELOPER_ID`. Everybody else
gets "You do not have access to that.", the same for every ID. `openedBy({ token, taskId })` is
the same for the one who had the document last.

The page asks for it for each person, only when their `mayReadOpenings` says so and their
`copy` isn't `making` or `stopped`. When it can't be read, that part says so and can be tried
again, and the rest of the page stays.

## Opening the signed copy

The button calls `papers.openSigned` (`docs/onboarding-papers.md`), which checks
`signedpapers.read`, unless it is their own copy, and notes who opened it. The page opens
the new tab before it asks for the file, because a browser allows that only in the press
itself. When the tab is blocked, nothing is asked for, so no opening is noted.

The server sends the file itself, not a link to where it is stored, and the browser makes
an address for it. That address works in this browser only, and ends at the latest a minute
after the person leaves the page. When they leave before the file comes, it gets no address
and the empty tab closes.

## Dates

The date of an edition is a day without a time, kept as its start in UTC
(`formatEditionDay`). All other times are shown in the shop's time zone.
