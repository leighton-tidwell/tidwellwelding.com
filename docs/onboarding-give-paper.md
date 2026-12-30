# Giving, signing and closing a document to sign

`paperGiving.give` (`convex/paperGiving.ts`) gives one document to sign to one person.
Nothing calls it from a screen yet. Documents to acknowledge and the W-9 are given with
`onboarding.assign`, which refuses a document to sign and, for now, every video.

It takes the session token, the person, the task and the caller's own password. What
somebody then signs, and how, is in `docs/onboarding-papers.md`.

## Who can give it

The two accounts that run signing, named by `ADMIN_OWNER_ID` and
`ADMIN_SIGNING_DEVELOPER_ID` (`mayRunSigning` in `convex/lib/access.ts`). Everybody else
gets "You do not have access to that." before anything else is said, whatever their role.

## Who can have it

One person, and it stays that person: `signTrialPeople` keeps the first one, also after
their task was closed. They need:

- an active account, with a role other than Owner or Developer
- the work type contractor, saved on the account
- to be neither of the two accounts that run signing

## Looking at the person first

`paperGiving.person` takes the session token and the person, and returns whose account
would get the document: `name`, `email`, `createdAt` and `invitedBy`, as below. It
returns nothing else and saves nothing.

Only the two accounts that run signing can use it. Everybody else gets "You do not have
access to that.", also about themselves or about nobody. For an account that
isn't as the list above says, it returns nothing but the refusal that `give` has. It
doesn't look at whether the document can be given or somebody else already had it:
`give` does, and checks everything again.

## What else it needs

First what every task needs (`requireGivable` in `convex/lib/onboardingAssign.ts`): this
person doesn't have it open, it is in use, it isn't withdrawn, and it is for
contractors. Then the rules in `convex/lib/paperTrial.ts`, in this order:

1. Signing is on.
2. The document is the one in `signTrialPapers`, and its current version has one row in
   `signVersions`, approved with the current consent wording
   (`docs/onboarding-papers.md`). Publishing adds both
   (`docs/onboarding-publish-paper.md`).
3. Nobody else was ever given a document to sign.
4. If this person had it before, every earlier one was closed. A signed or declined one
   can't be given again.
5. If they refused it or said that they don't want to sign, also earlier or already
   handled, only the account in `ADMIN_OWNER_ID` gives it again.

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
- the first time, a row in `signTrialPeople`: the person, the assignment, who gave it
  and when, and the email, age and inviter of the account at that moment
- `onboarding.assigned` in `auditLog`, with the caller's `role` and `right`
  (`signingOwner` or `signingDeveloper`)

No function changes or removes a row in either of the two `signTrial` tables.

## Opening and signing it

`papers.open` and `papers.sign` ask about the person again
(`requireMaySign`): everything under "Who can have it" but the first giving, as their
account is then, and that somebody else gave them the task. Otherwise they answer "You
can't open or sign this document with this account. Tell the office." and save nothing.
Somebody who already signed it keeps their signature and gets the same answer from `sign`
as before.

## Closing it

`onboarding.closeTask` closes it like any other task, with a reason and without a
password. The rule is `mayClose` in `convex/lib/onboardingClose.ts`:

- Only the two accounts that run signing can. Everybody else gets "You do not have
  access to that." whatever happened with the task.
- Neither can close their own.
- After a recorded refusal or "I don't want to sign", also an earlier or handled one,
  only the account in `ADMIN_OWNER_ID` can.

It works for every open one: also with signing off, once the document is withdrawn or no
longer in use, and after the person's account, role or work type changed.
`onboarding.waived` in `auditLog` also gets the caller's `role` and `right`.

While somebody has one open, `people.setRole` doesn't make them an Owner or a Developer.
