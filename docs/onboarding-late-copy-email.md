# The email about a late signed copy

If a signature still has no lasting copy (`docs/onboarding-papers.md`) a day after
signing, one email goes to the person who looks after the site. The code is in
`convex/lateCopyEmails.ts`.

## When it goes out

`send` runs every hour, a quarter of an hour after the sweep that makes missing copies
(`convex/crons.ts`). It looks for every job without a copy 24 hours after signing
(`TOLD_AFTER`), whatever the reason: still tried, waiting for its turn, stopped or never
begun.

- It sends one email for each copy, and never a second one once it is saved that Resend
  took it (`sentAt`), also when the copy is started again and stops again.
- One run sends at most 5 (`MOST_EMAILS`). The rest go out in the next runs: first the
  copies nobody was told about, then those whose last try is longest ago.
- Right before each email it looks again. If the copy is there by then, none goes out.
- If Resend refuses an email, nobody can tell whether it arrived, or saving that it went
  out fails, a later run sends it again. So one can arrive twice. The others in the same run
  still go out.
- A run takes its copies for 30 minutes (`TAKEN_FOR`), so two runs at the same time never
  send the same one.

It changes nothing on the copy's job, its tries, the turn or the signature.

## What it says and who gets it

The subject and the text are fixed, in one place in the code. They don't say whose copy it
is or of which document. The log doesn't either.

It goes to the account in `ADMIN_SIGNING_DEVELOPER_ID`, while that is an active Developer,
at the address the account has at that moment. `reader` is the one place that says so. It
never goes to an Owner or to any other account. `ADMIN_OWNER_ID` plays no part, so a mistake
in that setting doesn't stop the email.

## Settings it needs

They are on the Convex deployment.

| Setting                      | Without it                                                                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ADMIN_SIGNING_DEVELOPER_ID` | Nobody gets an email. The same goes for a setting that names no active Developer. Each run with a late copy writes one line to the log, nothing counts as sent, and a later run tries again. How to set it is in `docs/admin-rbac-jobs.md` |
| `RESEND_TEST_MODE`           | Test mode: unless it is `false`, the email goes to Resend's test address instead. It counts as sent, so nobody is told about that copy later                                                                                               |
| `RESEND_API_KEY`             | Nothing is sent and nothing counts as sent. A later run tries again                                                                                                                                                                        |

## What is saved

`lateCopyEmails` has at most one row for each job: the job's ID, when a run last took it
(`takenAt`) and when Resend took the email (`sentAt`). Nothing deletes a row.

The rows are in a table of their own, not on the job, so that code from before this email
can still be deployed. Convex lets it, and leaves the rows as they are.
