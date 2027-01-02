# Withdrawing a paper

`node scripts/withdraw-sign-paper.mjs` withdraws one paper on the live site. From then
on nobody can upload, look at, publish, give, open to sign or sign its file. What the
site checks and saves is in `docs/onboarding-papers.md`.

## Before you start

- **It is for good.** The file stays blocked in every version that has it, also when
  only the statement or the audience was wrong. To use the paper again it needs a
  visible change, such as a new edition: the same text exported again can give the same
  file. Tell the owner this each time, before they decide.
- **A corrected paper is a new document** (`docs/onboarding-publish-paper.md`), with
  another title (`docs/onboarding-upload-paper.md`). It can be published before or after
  this. People are given it anew, and what they answered about the withdrawn one doesn't
  carry over.
- It also works while the owner's account is off or isn't set in `ADMIN_OWNER_ID`. The
  open tasks can only be closed once it is on and set again.
- You have the owner's decision in writing, with the SHA-256 of the cleaned file.
- You have the ID of a version with that file: in the dashboard, the `_id` of its row in
  `onboardingVersions`. A draft that was never published has none. Withdraw one only if its
  file must never come back: otherwise throw it away
  (`docs/onboarding-upload-paper.md`).
- You have a production deploy key made for this one time, in the Convex dashboard.

This is also the emergency stop: withdraw the paper, then have its open tasks closed
(step 3 under "After it was accepted"). Signing can't be paused instead. Archiving the
document (`onboarding.retireTask`) is no stop either: nobody new is given it, but whoever
has it open can still open and sign it. Withdrawing stops them too.

## Run it

Start it in a terminal, from the repo's folder, without arguments:

```sh
node scripts/withdraw-sign-paper.mjs
```

It asks for the SHA-256, the version and your name. Then it says once more what it does,
and goes on only after you type `withdraw`. It shows the site and asks for the key.
Check the site, then paste the key: it isn't shown.

It doesn't start in CI, with a setting that starts with `NODE_`, with an argument or
without a real terminal. It always goes to the live site, whatever the settings on your
computer say.

Afterwards, whatever the answer was: clear the clipboard and delete the key in the
dashboard.

## What it says

| Answer            | What it means                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `Accepted.`       | The file is blocked. It is also the answer when it was blocked already                          |
| `Refused.`        | Nothing changed. The newest row in `signWithdrawTries`, in the dashboard, has the reason        |
| `No clear answer` | The file may or may not be blocked. Run it once more: a second time changes nothing             |
| `Stopped: ...`    | It didn't send anything, so there is no row in `signWithdrawTries`. The line says what is wrong |

After two tries without a clear answer: stop, delete the key, and look at
`signWithdrawTries`.

## After it was accepted

1. Write it in the private record outside the database: the SHA-256, the version, the
   date, the reason and who decided.
2. Give the owner the two numbers it shows: the open tasks with this file and the saved
   signatures on it. The owner decides what the people who signed get.
3. Have the open tasks closed, each on the page of that task
   (`docs/onboarding-close-task.md`). Who can close them is under
   "Closing it" in `docs/onboarding-give-paper.md`.

## After a restore, or with older code

- After the database is restored, withdraw every paper in the private record again
  before anybody signs. If the version in the record is gone, leave the version empty.
  The answer is then `Refused.` when nothing in the database has the file. It can't be
  signed then, but it could be uploaded again, so keep it in the private record.
- Once a paper is published, code from before withdrawing was built must not go live
  again: it doesn't check whether a paper was withdrawn.
