# Messages about a required task

Somebody can tell HR that a task of theirs is broken, ask a question about it, or say they don't want to sign it. Only the server part is in: no screen sends a message yet, and no function lists them for HR or marks one handled. For the tasks themselves, see "Required onboarding" in [admin-rbac-jobs.md](admin-rbac-jobs.md).

## Sending one

`onboardingMessages.send` needs no permission. It works only for the caller's own open task, and keeps working once open tasks lock the console. Somebody else's task, an ended one and one that isn't there all get the same refusal.

- `kind` is `broken`, `question` or `wontSign` ("I don't want to sign"). `wontSign` is only for a document to acknowledge or sign, not for a video or the W-9.
- The text is optional, except for a question. It is trimmed, plain text and at most 500 characters. A longer one is refused, never cut.
- Text with a number that looks like a Social Security, tax or card number is refused, by the same check as the reason for closing a task. So is one with exactly nine digits in a row, but not a longer number, such as a phone number (`refusePrivateNumbersAndNineDigits`). The error doesn't repeat the number.
- A person can send 10 of each kind an hour, in all their sessions together. The same kind and text for the same task, while the first isn't handled, saves nothing and gives no error.

A message is a row in `onboardingMessages`. It never changes the task: the person can still do or sign it. No email or text message goes out. No function edits or deletes a message.

## After "I don't want to sign"

Only one account can close that task from then on: the owner account whose id is in `ADMIN_OWNER_ID`, for as long as its role is Owner. Not HR, not a developer and not another owner, and without that setting nobody can. This is the same as after a recorded refusal, and part of the same rule, `mayClose` (`convex/lib/onboardingClose.ts`). "Closing somebody's task" in [admin-rbac-jobs.md](admin-rbac-jobs.md) has that rule and how to set `ADMIN_OWNER_ID`. It holds when the message has been handled, and when the person is given the same task again, in any version, also if they signed it in between. An owner's or a developer's own such task can't be closed by anybody.

`mayClose` answers `ownerDecides` with `why` and a date. `wontSign` is a message about this assignment, and `wontSignEarlier` one about an earlier assignment of the same task. A recorded refusal goes first (`refused` or `refusedEarlier`).

## What the sender sees

For each open task, `onboarding.mine` gives `sent`: every kind the person sent, when, and whether it was handled. With more than one of a kind, it is the newest that isn't handled, or else the newest. It never gives the text or who handled it. For an ended task `sent` is empty.

## Audit

`auditLog` gets `onboarding.messageSent`, with the person, the kind and the ids of the message, assignment, task and version. It never holds the text.
