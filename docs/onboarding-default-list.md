# Giving somebody their default list

Part of [Required onboarding](admin-rbac-jobs.md#required-onboarding). A default list, also called usual list, is the tasks for one role and work type, in order (`onboardingDefaults`). `giveDefaultList` (`convex/lib/onboardingGiveList.ts`) gives a person the list of the role and work type they have now.

## When

It happens in the same save as the change, after its checks:

- an invite (`people.invite`)
- another role (`people.setRole`) or another work type (`people.setWorkType`). The one they already had changes nothing and gives nothing.
- turning an account on (`accounts.turnOn`), but not from the command line

Without a role or a list, nothing is given. Somebody whose work type isn't saved counts as a contractor, except an owner or developer, who then gets nothing. An account that is off gets nothing until it is turned on. Saving a list gives nobody anything by itself.

## What they get

Every task on the list that they **never had**, in the order of the list, after the tasks they have. Each is required and has no due date. A task they have open, did or had closed isn't given again. Nothing is taken away, closed or opened again, also when it isn't on the new list. So after a change of role and back, they keep what the other role's list gave them.

The server reads the list itself, so nobody can send another one along. Whoever made the change is saved as the one who gave the tasks. They don't need `onboarding.manage`, the right to give a video or the right to give a document to sign. Only the accounts that run signing can put a document to sign on a list. So HR can invite another HR, who then gets the list for HR.

## What can't be given now

It is skipped and never stops the change. Each one comes back in `notGiven`, with `taskId`, `title` and `reason`:

| `reason`      | Why                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `notInUse`    | The task is retired, or its video isn't in Resources                                                 |
| `withdrawn`   | The document was withdrawn                                                                           |
| `w9Off`       | W-9s can't be signed now ([the W-9](onboarding-w9.md))                                               |
| `workType`    | The document isn't for somebody with this work type, or it is one to sign and no work type is saved  |
| `videosOff`   | No video can be given yet ([giving a video](onboarding-giving-videos.md))                            |
| `notReady`    | The server hasn't read all the video's files, or couldn't read one. It is asked to read what it can. |
| `notApproved` | The document to sign has to be approved again ([papers](onboarding-papers.md))                       |

`title` is left out for a video the caller can't see in Resources, or that was deleted there. `people.invite` and `accounts.turnOn` leave `notGiven` out when it is empty. No screen shows it yet, and nothing gives a skipped task later by itself: another change of role or work type, or turning the account off and on, tries again, or somebody gives it by hand.

A retired task stays on the list and is given again once it is brought back. Only an account that runs signing can bring back a document to sign. To stop giving it for good, take it off the list.

Any other error stops the whole change, so a failed invite leaves no account and no task behind.

## A document to sign

It is only given to somebody whose work type is saved as contractor, with the document approved as [giving one by hand](onboarding-give-paper.md) asks. Two things differ from that: nobody is asked for a password, and an invited account can have it already. Opening and signing it still need an active account.

## What is saved

One row in `onboardingAssignments` and one `onboarding.assigned` row in `auditLog` for each task, made by `saveAssignment` as for every other task. The audit row also has `from: "defaultList"` and the `role` of whoever made the change, and for a document to sign the person's `email`, `accountCreatedAt` and `invitedBy`. It has no `right`, because none was used.
