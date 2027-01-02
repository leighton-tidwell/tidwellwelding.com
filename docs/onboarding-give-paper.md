# Giving, signing and closing a document to sign

`paperGiving.give` (`convex/paperGiving.ts`) gives one document to sign to one person.
The page of the document calls it (`docs/onboarding-give-page.md`). Documents to
acknowledge and the W-9 are given with `onboarding.assign`, or to several people with
`onboardingGroups.giveToPeople`. Both refuse a document to sign.

It takes the session token, the person, the task and the caller's own password. What
somebody then signs, and how, is in `docs/onboarding-papers.md`.

A document on a default list is also given with that list, or later from it, by other rules:
`docs/onboarding-default-list.md`. This page is about giving one by hand, and about what
comes after either.

## Who can give it

Giving by hand needs `onboarding.manage` and `onboarding.give.anyone` (Owner and
Developer by default). You can give it to yourself too. Everybody else gets
"You do not have access to that."

## Who can have it

Any number of people, each with a task of their own. They need (`canHavePaper` in
`convex/lib/paperTrial.ts`):

- an active account with a role, whichever it is: also Owner, Developer, or the other
  account that runs signing
- the work type contractor, saved on the account. Giving never fills it in

The caller's rank isn't asked (`requirePersonToSign` in `convex/lib/onboardingAssign.ts`).

## Looking at the person first

`paperGiving.people` takes the session token and the task, and returns by name everybody
under "Who can have it" who can be given it now or has it already, including the caller (`you: true`).
Each has `userId`, `name`, `email` and `had`: `hasIt` for somebody who has it open or
signed it, `closed` for somebody whose last one was closed, and `null` for somebody who
never had it. Any ID that isn't a document to sign gives an empty list.

`paperGiving.person` takes the session token and the person, and returns whose account
would get the document: `name`, `email`, `createdAt` and `invitedBy`, as below. It
returns nothing else and saves nothing.

Both need the same permissions as giving. Everybody else gets "You do not
have access to that.", also about themselves or about nobody. For an account that
isn't as the list above says, `person` returns nothing but the refusal that `give` has.
It doesn't look at whether the document can be given or this person already had it:
`give` does, and checks everything again.

## What else it needs

First what every task needs (`requireGivable` in `convex/lib/onboardingAssign.ts`): this
person doesn't have it open, it is in use, it isn't withdrawn, and it is for
contractors. Then the rules in `convex/lib/paperTrial.ts`, in this order:

1. The document's current version has exactly one row in `signVersions`, approved with
   the current consent wording (`docs/onboarding-papers.md`). Publishing adds it
   (`docs/onboarding-publish-paper.md`).
2. If this person had this document before, every earlier one was closed. A signed or
   declined one can't be given again.
3. If they refused it or said that they don't want to sign, also earlier or already
   handled, only the account that decides about that gives it again: see "After a no".

What somebody else did with the document, or this person with another document, doesn't
count.

The password comes last. A refusal neither compares it nor uses up a try.

## What it returns

| `result`  | What it means                                                                 |
| --------- | ----------------------------------------------------------------------------- |
| `given`   | It was given. With the person's `name`, `email`, `createdAt` and `invitedBy`  |
| `wrong`   | The password was wrong. Nothing was given                                     |
| `limited` | Too many tries, so nothing was given. `retryAt` says when the next one counts |

`createdAt` is when the account was made. `invitedBy` is `{ name }`, `commandLine` for
an account made there, or `notKnown` when the audit log doesn't show exactly one of the
two.

## What it saves

In one transaction:

- the assignment, in `onboardingAssignments`
- `onboarding.assigned` in `auditLog`, with the caller's `role` and `right`
  (`signingOwner` or `signingDeveloper` for the two accounts that run signing, otherwise
  `giveAnyone`), and the person's `email`, `accountCreatedAt` and `invitedBy` at that moment

The two `signTrial` tables in the schema stay empty. Nothing reads or writes them.

## Opening and signing it

`papers.open` and `papers.sign` ask about the person again
(`requireMaySign`): everything under "Who can have it", as their account is then, and
for a task they gave themselves they must still have `onboarding.give.anyone`. Otherwise
they answer "You can't open or sign this document with this account. Tell the office."
and save nothing. An account that is off or has no role is refused at the sign-in already.
The version still needs its one row in `signVersions` too.
Somebody who already signed it keeps their signature and gets the same answer from `sign`
as before.

## Closing it

`onboarding.closeTask` closes it like any other task, with a reason and without a
password. The rule is `mayClose` in `convex/lib/onboardingClose.ts`:

- Only the two accounts that run signing can (`mayRunSigning` in `convex/lib/access.ts`).
  Everybody else gets "You do not have access to that." whatever happened with the task.
- Neither can close their own.
- They can close everybody else's, also each other's and those of owners and developers.
  Rank isn't asked for a document to sign.
- After a "no", only the account that decides about it can.

It works for every open one: also once the document is withdrawn or no longer in use, and
after the person's account, role or work type changed.
`onboarding.waived` in `auditLog` also gets the caller's `role` and `right`.

Somebody who has one open can get another role. It can still be signed and
closed, but one they gave themselves can be signed only while they have
`onboarding.give.anyone`.

`onboarding.forPerson` sends the answer of `mayClose` with every open task, as `mayEnd`.
An account that runs signing gets the documents to sign of everybody. Of somebody whose
other tasks it may not see it gets only those, and `canGive` is false.

## After a no

A recorded refusal, or "I don't want to sign", also an earlier or handled one, about the
same document (`mayDecideAbout` in `convex/lib/onboardingClose.ts`):

- The account in `ADMIN_OWNER_ID` decides what happens next.
- About its own document, the account in `ADMIN_SIGNING_DEVELOPER_ID` decides.
- Nobody decides about their own.

Whoever decides sees the message, marks it handled, can remove its text, closes the task
and can give the document again. It counts for this person and this document only.
