# Due dates and finished onboarding

Three optional fields in the database: the due date of a task, when a person was given their starter tasks, and when they finished their onboarding. The page [Give tasks](onboarding-give-tasks.md) can [set a due date](#setting-a-due-date) when it gives tasks. No screen changes one later yet. The person [sees it](#what-the-person-sees). Nothing records the starter tasks yet, so nobody is marked as finished yet either. The rule in `convex/lib/onboardingLock.ts` goes by the date and the mark, but only while the lock setting is on, and it is off ([the onboarding lock](onboarding-lock.md)). So neither closes anything. The date also decides the order in [the list of who still has tasks open](onboarding-progress.md).

| Field                         | What it holds                                                                                                            | Missing means             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| `onboardingAssignments.dueOn` | The last day to do the task, as `YYYY-MM-DD` on the shop's calendar (Central time).                                      | The task has no due date. |
| `adminUsers.starterList`      | When the person was given all starter tasks (`at`, by the server's clock), and the `role` and `workType` those were for. | It isn't recorded.        |
| `adminUsers.onboardedAt`      | The mark: when the person finished their onboarding, by the server's clock.                                              | They aren't marked.       |

Tasks and accounts saved before the fields existed have none of them. They work as before, and no stored row is changed for this.

Only `onboardingGroups.giveToPeople` and `onboardingGroups.setDueDate` take a due date, and only three lists give it back, as `dueOn`: the two of somebody's tasks, `onboarding.mine` and `onboarding.forPerson`, and [the one of who still has tasks open](onboarding-progress.md). It is left out for a task without one. No public function takes the other two fields or gives them back. `convex/onboardingDueFields.test.ts` checks what every public function takes. It checks what comes back where a function declares it, and in the real answers of queries that need only a person, a task or a week. For the others, read the code.

## Setting a due date

Both functions are in `convex/onboardingGroups.ts`. A due date is a real day, `YYYY-MM-DD`, from today to the same day next year, and today is the day in Central time (`requireDueDay` in `convex/lib/dates.ts`). Only a required task can have one, and never a document to sign. Only with `onboarding.give.anyone` can you include yourself when giving with a date.

### Giving tasks to several people

`giveToPeople` takes `userIds`, `taskIds`, and optionally `resources` and `dueOn`. The tasks, the videos and the rules for each person are those of `onboarding.assign` ([giving somebody a video](onboarding-giving-videos.md)), and it runs the same code. `onboarding.assign` itself takes no date. Who and what can be chosen comes from [`choices`](onboarding-give-choices.md).

- Everybody gets everything, or nobody gets anything.
- `dueOn` goes on everything given in the call. Left out, nothing gets a date. With an optional video in the list, a date is refused.
- What somebody has open already stays as it is, with the date it had or none. An open optional video that is asked for as required becomes required, and takes the date if there is one.
- One call takes up to 25 people, each once, and up to 100 tasks for everybody together: people times tasks, so 10 people can get 10 tasks each. One person still gets at most 50. `convex/onboardingGroups.test.ts` measures a call for 25 people with 4 tasks each, who all have 40 ended tasks: it uses less than half of what Convex lets one call read and write. Two people with 50 tasks each make a few more database calls, and read less. Longer lists use more too, because the call reads each person's whole list.

The answer has `people`, in the order that was sent, each with `userId`, `given`, `madeRequired` (open optional videos that are required now) and `alreadyHad`. When a video to be required isn't ready, `people` is empty and `notReady` lists the videos, each once, as for one person. People can do different versions of a video: when one of those has failed, it says `failed`.

A refusal about somebody starts with their name: "Sam: Invoices is for contractors only. Untick it, or change the work type." One that is the same for everybody has no name: how many people or tasks there are, somebody or a task that is in the list twice, a day that can't be used, a date with an optional video, or a task or video that isn't there. Before it names anybody, the call looks at everybody in the list. With one person in it the caller may not give tasks to, or an account that doesn't exist, the answer is only "You do not have access to that."

A document to sign in the list is refused too, also when everybody has it open. Somebody without `onboarding.give.anyone` gets that same answer for it, also when they may see everybody. Those with it are told "Agreement is given on its own, with your password. Untick it."

### Changing it later

`setDueDate` takes `assignmentId` and `dueOn`, a day or `null` for no date. It works on an open required task of somebody else whose tasks the caller can see by rank. Nobody changes their own. The same date again saves nothing, also when that day has passed. No screen calls it yet.

### What the audit log keeps

- `onboarding.assigned` and `onboarding.madeRequired` have `dueOn` when the task was given one.
- `onboarding.dueDate` is a change made later: `before` has the old `dueOn`, and `after` the new one with the assignment, the task and the version. `null` is no date.

## What the person sees

The card over their first screen and Your required tasks (`src/app/admin/required-tasks.tsx`) say until when each open task is to be done: "Until Jan 8, 2027", "Today" or, in red, "Was due Dec 30, 2026". The words and the order come from `src/app/admin/due-words.ts`: the soonest date first, so the late ones lead, then the ones without a date. Tasks with the same date, or with none, stay in the order they were given. On Your required tasks an ended task keeps its place by its date, but no longer shows it. Today is the day in Central time, and both screens move on at midnight by themselves. Without a date they say nothing about it. Neither says that the admin or the time clock closes when a date has passed.

- The card names up to three tasks and counts the rest. With a late one it has the mark "Late".
- When the person does the last task themselves, the card says that they finished, until the end of that day. "All 3 are done." counts what Your required tasks counted. When somebody else closed one of those, it says "Nothing is left to do." instead. It has nothing to do with [the mark](#when-somebody-is-marked-as-finished).
- When somebody else closed the last one, the card is just gone.
- [Optional videos](onboarding-giving-videos.md#what-an-optional-one-changes) count nowhere here.

## When somebody is marked as finished

`markIfOnboarded` in `convex/lib/onboarding.ts` runs each time a required task ends, whether the person finished it or somebody closed it. It sets `onboardedAt` when all of this is true at that moment:

- Their starter tasks are recorded in `starterList`, for the role and the work type they have now. Without a stored work type, `workTypeOf` says which one counts.
- That work type is contractor. Somebody on payroll isn't marked.
- Their account isn't turned off. Closing the last task of somebody who left doesn't mark them, and turning the account on again doesn't either.
- They have no other open task that is required. One that can't be done yet because W-9s are off counts as open too.

The end of an optional task never marks anybody. The mark is set once: a later task, another role, another work type or turning the account off doesn't change or clear it. It has no audit row of its own. The row about the end of the task is written in the same step.

## One place saves an ending

A task ends when it is done or when somebody closes it. `endAssignment` works out what to save and `saveEnding` saves it, both in `convex/lib/onboarding.ts`. `saveEnding` is the only code that does. After a required task it then checks whether the person has finished onboarding (see above). It doesn't check whether the task may end and writes no audit line: `finishAssignment` and `closeAssignment` do that.

`convex/onboardingEndings.test.ts` looks through the backend's code and fails when an ending is saved anywhere else. It can't find a field that a type or a cast leaves out, or `patch` kept in a variable, so look for those in review.
