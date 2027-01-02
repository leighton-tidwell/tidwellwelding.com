# Giving somebody their default list

Part of [Required onboarding](admin-rbac-jobs.md#required-onboarding). A default list, also called usual list, is the tasks for one role and work type, in order (`onboardingDefaults`). `giveDefaultList` (`convex/lib/onboardingGiveList.ts`) gives a person the list of the role and work type they have now. What somebody still misses of it is listed, and can be given [one at a time](#what-is-missing-and-giving-it).

## What a new list starts with

The [starting lists](../convex/lib/onboardingDefaultLists.ts) are the same on payroll and for contractors, with one extra item for contractors:

- Employee: how to clock in and out.
- Manager: that video, then how to check and approve a week.
- HR: both, then how to fix someone's time.
- For those three roles, contractors get the pay agreement to sign **first**.
- Owner: all 12 videos, no agreement. Developer: no list.

Before the video files step of a deploy, and in the local seed, `onboardingLists:fillMissing` adds only lists with no saved row. Clearing a saved list keeps it empty, but saving an empty list with no row stores nothing, so a later deploy still fills it. Each new list gets a save in the log with no person as the actor. Nobody gets tasks or mail from that save.

Each title must be the same, letter for letter, as that of just one task of its kind, counting retired tasks too. A video must be in Resources. The agreement must be published for contractors and not withdrawn. If any item is missing, unclear or out of use, the whole list waits for the [next deploy](admin-rbac-jobs.md#when-a-deploy-stops).

## When

It happens in the same save as the change, after its checks:

- an invite (`people.invite`)
- another role (`people.setRole`) or another work type (`people.setWorkType`). The one they already had changes nothing and gives nothing.
- turning an account on (`accounts.turnOn`), but not from the command line

Without a role or a list, nothing is given. Somebody whose work type isn't saved counts as a contractor, except an owner or developer, who then gets nothing. An account that is off gets nothing until it is turned on. Saving a list gives nobody anything by itself.

## What they get

Every task on the list that they **miss**. New tasks come in the order of the list, after the tasks they have. Each is required and has no due date. A required task they have open, did or had closed isn't given again. Only a video can be optional, and then it depends:

| The optional video is | What the list does                                                                                                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open                  | Makes that same task required, as [giving it by hand](onboarding-giving-videos.md#when-the-person-has-it-already) does. It keeps its place, what they watched and, once started, its version. |
| Done                  | Nothing: they had it                                                                                                                                                                          |
| Closed by hand        | Gives it as a new required task                                                                                                                                                               |

If they also have or had the same video as required, or finished it before, they don't miss it, and the optional one stays as it is.

Nothing is taken away, closed or opened again, also when it isn't on the new list. So after a change of role and back, they keep what the other role's list gave them.

The server reads the list itself, so nobody can send another one along. Whoever made the change is saved as the one who gave the new tasks. A video they had open as optional keeps its place and who gave it, and the audit log says who made it required. They don't need `onboarding.manage`, the right to give a video or the right to give a document to sign. Only the accounts that run signing can put a document to sign on a list, and only an owner or somebody who manages Resources can put a video on one. So HR can invite another HR, who then gets the list for HR.

## What can't be given now

It is skipped and never stops the change. To a caller who may see the person's tasks, each task comes back in `notGiven`, with `taskId`, `title` and `reason`:

| `reason`      | Why                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `notInUse`    | The task is retired, or its video isn't in Resources                                                 |
| `withdrawn`   | The document was withdrawn                                                                           |
| `w9Off`       | W-9s can't be signed now ([the W-9](onboarding-w9.md))                                               |
| `workType`    | The document isn't for somebody with this work type, or it is one to sign and no work type is saved  |
| `videosOff`   | Only in answers from before videos could be given. Nothing gives it any more                         |
| `notReady`    | The server hasn't read all the video's files, or couldn't read one. It is asked to read what it can. |
| `notApproved` | The document to sign has to be approved again ([papers](onboarding-papers.md))                       |

`title` is left out for a video the caller can't see in Resources, or that was deleted there. `people.invite` and `accounts.turnOn` leave `notGiven` out when it is empty. Nothing gives a skipped task later by itself: another change of role or work type, or turning the account off and on, tries again, or somebody gives it, by hand or [one at a time from the list](#what-is-missing-and-giving-it).

A retired task stays on the list and is given again once it is brought back. Only an account that runs signing can bring back a document to sign, and only an owner or somebody who manages Resources can bring back a video. To stop giving it for good, take it off the list.

Any other error stops the whole change, so a failed invite leaves no account and no task behind.

## What the screen says

Each of the four answers also has `given`: how many tasks this change gave, with the optional videos it made required, not how many the person has. It is 0 when nothing was given, also when no list is saved for them. It is left out when no list is meant for them: no role, an owner or developer without a work type, or an account that is off. When nothing changed, because they had that role or work type or the account was on already, there is no `given` either.

`given` and `notGiven` follow the same rule as the person's task list (`maySeeTasksOf`), with the role they have after the change. For anybody else `given` is left out and `notGiven` is empty or left out. That includes an account that runs signing, when it sees only the person's documents to sign. The tasks are given all the same, and People says nothing about them.

People (`src/app/admin/given-tasks.tsx`) says it after the change:

- After an invite: "They got 3 tasks.", "They have no tasks yet." when none could be given, or "Their default list is empty, so they have no tasks." If the email didn't go out, or nobody can tell, that comes first.
- After another role or work type, or turning an account on: "They got 1 more task." When nothing was given and nothing was left out, it says nothing about tasks.
- Then what couldn't be given and why, or only the titles if there are several. Videos without a `title` are only counted, without a reason: "1 video couldn't be given yet." With it comes a link to ["Not given yet"](#the-screen) on the Onboarding page.

No email says any of this.

## What is missing, and giving it

Two functions in `convex/onboardingMissing.ts`, both for `onboarding.manage`. [The screen](#the-screen) calls both.

`list` returns, by name, each person who misses something: `userId`, `name`, the `role` and `workType` of their list (the work type that counts for them, also when none is saved), and `tasks`. Those are the tasks on that list **today** that they miss, by the rule under [What they get](#what-they-get), each with `taskId`, `title` and `reason` as in the table above. It is worked out at each call and not saved, so it also names what was put on the list after they got it. Without a `reason`, nothing about the task or the person stops it from being given now.

`giveNow` gives one person one of those tasks, as the list does: required and without a due date, as a new task or by making the open optional one required. It reads the role, the work type, the list and what they had again.

- Both are about people below the caller (a developer: anyone), and never an account that is off. With `onboarding.give.anyone` you also see and can give yourself your own missing items, marked "(you)". `giveNow` says "You do not have access to that." for anybody else. Whoever may see somebody's tasks sees here what they miss, also when they can't change that list.
- A task that isn't on the list now, or that they don't miss any more, is refused. So when two people press at once, it is given once.
- A video the caller can't see in Resources has no `title`, and they can't give it, also when there is no `reason`.
- Neither the right to give videos nor the right to give a document to sign is asked: that was up to whoever [put it on the list](onboarding-save-lists.md#who-can-save-a-list). So HR can give a document to sign that is on the person's list, although giving one [by hand](onboarding-give-paper.md) needs `onboarding.give.anyone`.
- A task that can't be given now comes back in `notGiven`, with its `reason`, and nothing is given. A video that isn't ready has its files asked for again.

`list` looks at each task once for everybody it is the same for, because Convex limits how much one query reads. A video somebody has open as optional costs one more read, to see whether they started it. With 100 people who each miss 20 tasks, half of them such videos, it stays under half of that.

### The screen

"Not given yet" on the Onboarding page (`src/app/admin/not-given-yet.tsx`), under "Progress". It is there only while `list` has somebody, or didn't load. `/admin?screen=onboarding&id=not-given` opens the page with the focus on it.

- **A row** is a person, with each task they miss and one sentence on why. A video without a `title` is called "A video".
- **"Give it now"** is there when the task has a `title` and no `reason`. Once given, "Luis Example has it now." is at the top of the page and has the focus. When it is refused, "Luis Example wasn't given anything." and why stand under the button. Once the row is gone, it says above the list that the task "isn't missing for Luis Example any more", because somebody else can have given it.
- **The first 5 people** show on a phone and the first 10 on a computer, as in [Progress](onboarding-progress.md#the-screen). "Show all" brings the rest.
- **With neither a `reason` nor a `title`** it says "Somebody who can see it in Resources has to give it."
- **`notInUse` and `withdrawn`** have a link to that person's default list, to take the task off. Who can't change that list comes to the lists they can change.

## A document to sign

It is only given to somebody whose work type is saved as contractor, with the document approved as [giving one by hand](onboarding-give-paper.md) asks. Two things differ from that, also with `giveNow`: nobody is asked for a password, because the list says who gets it, and an invited account can have it already. Opening and signing it still need an active account.

## What is saved

One row in `onboardingAssignments` and one `onboarding.assigned` row in `auditLog` for each task, made by `saveAssignment` as for every other task. The audit row also has `from: "defaultList"` and the `role` of whoever made the change or pressed, and for a document to sign the person's `email`, `accountCreatedAt` and `invitedBy`. It has no `right`, because none was used.

An open optional video that becomes required gets no new row. Its own row changes as [when it is given by hand](onboarding-giving-videos.md#what-is-saved), without a due date, and its `onboarding.madeRequired` row in `auditLog` also has `from` and `role`.
