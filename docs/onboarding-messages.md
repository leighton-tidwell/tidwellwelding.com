# Messages about a required task

Somebody can tell HR that a task of theirs is broken, ask a question about it, or say they don't want to sign it. HR sees the message and marks it handled, and the account that decides about a refusal can remove its text. Only "I don't want to sign" about a document to sign has screens so far: the person sends it from the page where they sign ([Reading and signing a paper](onboarding-read-and-sign.md)), and the document's own page shows that account what they wrote ([The pages for documents to sign](onboarding-papers-screen.md)). No screen sends another kind, marks one handled or removes its text yet. For the tasks themselves, see "Required onboarding" in [admin-rbac-jobs.md](admin-rbac-jobs.md).

## Sending one

`onboardingMessages.send` needs no permission. It works only for the caller's own open task, and keeps working once open tasks lock the console. Somebody else's task, an ended one and one that isn't there all get the same refusal.

- `kind` is `broken`, `question` or `wontSign` ("I don't want to sign"). `wontSign` is only for a document to acknowledge or sign, not for a video or the W-9.
- The text is optional, except for a question. It is trimmed, plain text and at most 500 characters. A longer one is refused, never cut.
- Text with a number that looks like a Social Security, tax or card number is refused. So is text with exactly nine digits in a row, but not with a longer number, such as a phone number. The reason for closing a task has the same check (`refusePrivateNumbersAndNineDigits`). The error doesn't repeat the number.
  - **Refused.** The groups of the number can have spaces, dashes, dots, slashes or underscores between them, and the digits can be of any script. `(123) 45-6789` is refused too. So are nine digits in other groups, except four and five with a space between them, which are two job numbers here.
  - **Passes.** Dates, years, prices, ZIP+4 codes, days and inch sizes with a slash (`12/24`, `12/24-12/26`, `3/32`, `1-1/2`), hours in quarters with at least one dot (`7.5 8.25 8`) and phone numbers with ten digits, or with a + and the country code (not with two and seven digits after it, such as `+49 30 1234567`). A row of numbers that has nine digits only together with such a day or size passes too, such as `81700 12/24`.
  - **Harmless, but refused.** Other rows of numbers that add up to nine digits, or have three groups of three after each other: whole hours (`10 10 10 10 8`), amps (`225 250 275 300`), volts (`120/240/480`), room numbers (`100 200 300`), a price or job number beside another number (`905.57 6010`, `TSWS-J-061426 8.25`) or a phone number with seven digits beside a short number (`555-0142 10`). A row of 13 digits or more can be refused by chance as a card number, such as long rows of hours (`10.5 10.5 10.5 10.5 10.5`) or a phone number after another number (`203 817-555-0142`). With commas between them all of these pass. A phone number with its country code in brackets is refused too when nine digits come after it, such as `(+48) 512 345 678`.
  - **Not found.** A number with commas or colons between its groups, and some with brackets, such as `(12) 3456789`, `(123).45.6789` and `(4111) (1111) (1111) (1111)`. Three groups of three with the same separator and four more digits after them, such as `123 456 789 7018`, mostly pass too, because they can be a phone number after another number.
- A person can send 10 of each kind an hour, in all their sessions together. The same kind and text for the same task, while the first isn't handled, saves nothing and gives no error. One whose text was removed doesn't count as the same, but still counts as one of the 3 below.
- At most 3 of one kind about one task can wait to be handled. Another one is refused until somebody marks one of them handled. The other kinds and the person's other tasks have their own 3, so the first "I don't want to sign" about a task is never refused for this.

A message is a row in `onboardingMessages`. It never changes the task: the person can still do or sign it. No email or text message goes out. Only two things change a message: marking it handled, and removing its text. No function deletes one.

## What HR sees

`onboardingMessages.list` and `onboardingMessages.markHandled` need `onboarding.manage`. The caller sees messages from people below them, a developer from anyone else, and an owner from everybody else, also other owners and developers. Nobody sees or handles their own.

- The list has every message that isn't handled, with one exception below: `wontSign` first, then the oldest first. It gives at most 200 of the ones the caller may see, and `more` says there are others.
- Each has the person and their name, the kind, the text, whether it was removed (`textRemoved`), whether the caller may remove it (`mayRemoveText`), when it was sent, and the task: its ids, its kind, the title of the version the person got, and its state now. A screen shows the text as plain text only. A message stays in the list when its task ends.
- `wontSign` about a document to sign is only on the list of the account that decides about it, and only that account marks it handled. That is the account in `ADMIN_OWNER_ID`, while its role is Owner. For a message of that account itself it is the other account that runs signing (`mayDecideAbout`, [onboarding-give-paper.md](onboarding-give-paper.md)). It stays on that list afterwards, below the `wontSign` that aren't handled, with `handledAt`. For every other message on the list `handledAt` is null.
- `markHandled` means that somebody dealt with it. It changes only that message, and there is no undo. Doing it twice is no error for the same person; anybody else is told that someone already dealt with it. A message the caller may not see gets the same refusal as one that isn't there.

## Removing the text

`onboardingMessages.removeText` takes the text out of a message, for one that holds something it shouldn't. Only the account that decides about a refusal of that task can (`mayDecideAbout`): the owner account in `ADMIN_OWNER_ID`, for as long as its role is Owner, and for that account's own message about a document to sign the other account that runs signing. Nobody can for their own. Another owner, another developer and HR can't, and without that setting nobody can. It needs `onboarding.manage` too.

- It works for every message of somebody else, also a handled one. Of the handled ones, `onboardingMessages.list` gives only a `wontSign` about a document to sign. For the others the id has to come from `after.messageId` in `auditLog`. Only the text goes. The person, the kind, the times, who handled it and the task stay, it isn't marked handled, and an "I don't want to sign" keeps counting.
- `textRemovedAt` on the row says when. A screen shows "This text was removed." in its place.
- It can't be undone. A second time, or for a message without a text, it changes nothing.
- A backup or export of the database made before then can still hold the text.

## After "I don't want to sign"

Only one account can close that task from then on: the owner account whose id is in `ADMIN_OWNER_ID`, for as long as its role is Owner. Not HR, not a developer and not another owner, and without that setting nobody can. For a document to sign of that account itself, it is the other account that runs signing. This is the same as after a recorded refusal, and part of the same rule, `mayClose` (`convex/lib/onboardingClose.ts`). "Closing somebody's task" in [admin-rbac-jobs.md](admin-rbac-jobs.md) has that rule and how to set `ADMIN_OWNER_ID`. It holds when the message has been handled, and when the person is given the same task again, in any version, also if they signed it in between. Such a task of an owner or a developer can't be closed by anybody, unless it is a document to sign: that one can, by the account that decides about it.

`mayClose` answers `ownerDecides` with `why` and a date. `wontSign` is a message about this assignment, and `wontSignEarlier` one about an earlier assignment of the same task. A recorded refusal goes first (`refused` or `refusedEarlier`). For a document to sign, an account that doesn't run signing gets `signing` before any of these: see [onboarding-give-paper.md](onboarding-give-paper.md).

## What the sender sees

For each open task, `onboarding.mine` gives `sent`: every kind the person sent, when, and whether it was handled. With more than one of a kind, it is the newest that isn't handled, or else the newest. It never gives the text or who handled it. For an ended task `sent` is empty.

## Audit

`auditLog` gets `onboarding.messageSent`, `onboarding.messageHandled` and `onboarding.messageTextRemoved`, with the person who sent it, the kind and the ids of the message, assignment, task and version. It never holds the text.
