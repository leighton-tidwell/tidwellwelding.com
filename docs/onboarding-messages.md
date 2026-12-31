# Messages about a required task

Somebody can tell HR that a task of theirs is broken, ask a question about it, or say they don't want to sign it. HR sees the message and marks it handled. Only the server part is in: no screen sends or shows one yet. For the tasks themselves, see "Required onboarding" in [admin-rbac-jobs.md](admin-rbac-jobs.md).

## Sending one

`onboardingMessages.send` needs no permission. It works only for the caller's own open task, and keeps working once open tasks lock the console. Somebody else's task, an ended one and one that isn't there all get the same refusal.

- `kind` is `broken`, `question` or `wontSign` ("I don't want to sign"). `wontSign` is only for a document to acknowledge or sign, not for a video or the W-9.
- The text is optional, except for a question. It is trimmed, plain text and at most 500 characters. A longer one is refused, never cut.
- Text with a number that looks like a Social Security, tax or card number is refused, by the same check as the reason for closing a task. So is one with exactly nine digits in a row, but not a longer number, such as a phone number (`refusePrivateNumbersAndNineDigits`). The error doesn't repeat the number.
- A person can send 10 of each kind an hour, in all their sessions together. The same kind and text for the same task, while the first isn't handled, saves nothing and gives no error.
- At most 3 of one kind about one task can wait to be handled. Another one is refused until somebody marks one of them handled. The other kinds and the person's other tasks have their own 3, so the first "I don't want to sign" about a task is never refused for this.

A message is a row in `onboardingMessages`. It never changes the task: the person can still do or sign it. No email or text message goes out. Marking it handled is the only change to a message, and no function deletes one.

## What HR sees

`onboardingMessages.list` and `onboardingMessages.markHandled` need `onboarding.manage`. The caller sees messages from people below them, a developer from anyone else, and an owner from everybody else, also other owners and developers. Nobody sees or handles their own.

- The list has every message that isn't handled, with one exception below: `wontSign` first, then the oldest first. It gives at most 200 of the ones the caller may see, and `more` says there are others.
- Each has the person and their name, the kind, the text, when it was sent, and the task: its ids, its kind, the title of the version the person got, and its state now. A screen shows the text as plain text only. A message stays in the list when its task ends.
- `wontSign` about a document to sign is only on the list of the account in `ADMIN_OWNER_ID`, while its role is Owner, and only that account marks it handled. It stays on that list afterwards, below the `wontSign` that aren't handled, with `handledAt`. For every other message on the list `handledAt` is null.
- `markHandled` means that somebody dealt with it. It changes only that message, and there is no undo. Doing it twice is no error for the same person; anybody else is told that someone already dealt with it. A message the caller may not see gets the same refusal as one that isn't there.

## After "I don't want to sign"

Only one account can close that task from then on: the owner account whose id is in `ADMIN_OWNER_ID`, for as long as its role is Owner. Not HR, not a developer and not another owner, and without that setting nobody can. This is the same as after a recorded refusal, and part of the same rule, `mayClose` (`convex/lib/onboardingClose.ts`). "Closing somebody's task" in [admin-rbac-jobs.md](admin-rbac-jobs.md) has that rule and how to set `ADMIN_OWNER_ID`. It holds when the message has been handled, and when the person is given the same task again, in any version, also if they signed it in between. An owner's or a developer's own such task can't be closed by anybody.

`mayClose` answers `ownerDecides` with `why` and a date. `wontSign` is a message about this assignment, and `wontSignEarlier` one about an earlier assignment of the same task. A recorded refusal goes first (`refused` or `refusedEarlier`). For a document to sign, an account that doesn't run signing gets `signing` before any of these: see [onboarding-give-paper.md](onboarding-give-paper.md).

## What the sender sees

For each open task, `onboarding.mine` gives `sent`: every kind the person sent, when, and whether it was handled. With more than one of a kind, it is the newest that isn't handled, or else the newest. It never gives the text or who handled it. For an ended task `sent` is empty.

## Audit

`auditLog` gets `onboarding.messageSent` and `onboarding.messageHandled`, with the person who sent it, the kind and the ids of the message, assignment, task and version. It never holds the text.
