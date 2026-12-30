# Giving a document to sign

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

## What else it needs

First what every task needs (`requireGivable` in `convex/lib/onboardingAssign.ts`): this
person doesn't have it open, it is in use, it isn't withdrawn, and it is for
contractors. Then the rules in `convex/lib/paperTrial.ts`, in this order:

1. Signing is on.
2. The document is the one in `signTrialPapers`, and its current version has one row in
   `signVersions`. Nothing adds a row to `signTrialPapers` yet, so nothing can be given.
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
