# Starter tasks

The onboarding tasks that a new contractor has to be given. The list is in code (`convex/lib/starterTasks.ts`), and a small table says which task is behind each key. [A function run by hand](#setting-or-clearing-the-task-behind-a-key) sets those tasks, and [some things can't be done to them](#what-cant-be-done-to-a-starter-task). `isLockedNow` and `isLockedNowOrLater` ([the onboarding lock](onboarding-lock.md)) use the list too, but only **while the lock setting is on, and it is off**. Nobody is given a task because of the list, and no screen shows it. For the tasks themselves, see "Required onboarding" in [admin-rbac-jobs.md](admin-rbac-jobs.md).

## The list

All of these are required, in this order:

| Role     | Keys                                    |
| -------- | --------------------------------------- |
| Employee | `w9`, `pay`, `safety`, `6A`             |
| Manager  | `w9`, `pay`, `safety`, `6A`, `6B`       |
| HR       | `w9`, `pay`, `safety`, `6A`, `6B`, `6C` |

`w9` is [the W-9](onboarding-w9.md), `pay` and `safety` are documents to acknowledge or sign, and `6A` to `6C` are videos.

It covers an Employee, Manager or HR whose [work type](onboarding-work-type.md) is Contractor or not set (`isCovered`). It doesn't cover people on payroll, owners, developers or anybody without a role.

## The task behind a key

`tasksBehind` says which task is behind each key. It checks this again every time it is asked. Nothing is behind a key that has no row in the table, or two, or whose task

- doesn't exist or is out of use, also because [its video is gone](onboarding-task-files.md#a-task-whose-video-is-gone)
- is the wrong kind for the key
- isn't for contractors: a document or the W-9 has to be for contractors or for both

## What can't be done to a starter task

While a key points at a task, this is refused with "This is a starter task. Ask the owner.", for everybody and whatever `onboardingLock` says:

- putting it out of use (`onboarding.retireTask`)
- replacing a document by another one (`markReplaced`)
- deleting its video in Resources (`resources.remove`), also when the task is out of use already

`requireNotStarter` (`convex/lib/onboardingCatalog.ts`) checks it. The W-9 keeps its own refusals (see [the W-9](onboarding-w9.md)).

New files for the same video and a new edition of the same document are fine: they are a new version of the same task, so the key still points at it. To do one of the three things above, first [give the key another task or clear it](#setting-or-clearing-the-task-behind-a-key).

## Two questions about one person

Both look at every task the person was ever given, in any version. A required task counts as given however it ended: done, signed on paper, declined or closed. An optional video counts only once they finished it, not while it is open or when it was closed by hand. Whether it is required is read as it is now. A [default list](onboarding-default-list.md#what-they-get) goes by the same rule (`countsAsHad` in `convex/lib/onboarding.ts`).

- **`missingToday`** lists the keys that count today and don't count as given. Videos and documents always count, and the W-9 only while W-9s are on. Nothing is missing for an account that is off. An invited person counts like any other. `missingWith` is the same list for the switch it is given, also for an account that is off.
- **`hasWholeSet`** says whether every key counts as given, also the ones that don't count today.

A key with nothing behind it never counts as given, also for people who were given its task before. Nothing is missing for people it doesn't cover, and they never have the whole set.

## Setting or clearing the task behind a key

This shows the rows as they are now, and only reads:

```sh
npx convex data --prod onboardingStarterTasks
```

`starterTasks:setTask` is internal and run by hand, for one key at a time. Without `save` it only says what it would change, so run it like that first:

```sh
npx convex run --prod starterTasks:setTask '{"key":"6A","task":{"taskId":"<id>"}}'
```

`<id>` is the task's `_id` in `onboardingTasks`, not the id of its video in Resources. In a title, write an apostrophe as `'\''` and a double quote as `\"`.

The answer has:

- `before`: each task the key has now, with its title, or `null` when the task doesn't exist
- `after`: the task it would have, or `null` when clearing, with its title, who it is for (`audience`), the `edition` printed on a document, and for a video the one in Resources behind it (`resource`). The audience and edition of a video are `null`, and so is the edition of the W-9
- `lockOn`: whether the setting `onboardingLock` is on. Two rows for it count as off
- `newlyMissing`: how many people have the key today and wouldn't after this
- `result`: `would change, nothing saved`, `would be refused, nothing saved` (the lock is on and `newlyMissing` isn't 0), `nothing to change` or `saved`

To save, say what the task should be as well. All three are compared exactly:

```sh
npx convex run --prod starterTasks:setTask '{"key":"6A","task":{"taskId":"<id>","title":"<title>","audience":null,"edition":null},"save":true}'
npx convex run --prod starterTasks:setTask '{"key":"pay","task":{"taskId":"<id>","title":"<title>","audience":"contractor","edition":"<edition>"},"save":true}'
```

With `null` in place of the task it clears the key:

```sh
npx convex run --prod starterTasks:setTask '{"key":"6A","task":null}'
npx convex run --prod starterTasks:setTask '{"key":"6A","task":null,"save":true}'
```

To undo the first setting of a key, clear it. To undo a change from one task to another, set the task from `before` again. An undo is refused for the same reasons as any other change, for example when that task is no longer in use or its document was withdrawn since.

It refuses, with or without `save`:

- a task that can't be behind the key (see above)
- a document to acknowledge or sign that has no edition stored. [Publishing a paper](onboarding-publish-paper.md) stores one, and nothing else does. Only one document that isn't withdrawn can be published at a time, so `pay` and `safety` can't both be set yet
- a document that was withdrawn ([papers](onboarding-papers.md))
- a video task whose video isn't in Resources
- a task that is already behind another key
- a title, audience or edition that isn't what is stored

While `onboardingLock` is on, it also refuses to save when `newlyMissing` isn't 0. To replace a task then, give people the new one first and move the key after that. Two keys can't trade tasks in one step, because a task can't be behind two keys: move one of them to a third task first.

`newlyMissing` goes by what counts today, like `missingToday`. While W-9s are off, moving or clearing `w9` gives 0 and isn't refused, also for people who were given that task.

A key with two rows is repaired by setting or clearing it: both rows go, and setting writes one. A key whose task went out of use can be cleared too.

Setting writes the row in `onboardingStarterTasks` and one `onboarding.starterTask.set` line in the audit log. Clearing deletes the row and writes one `onboarding.starterTask.clear` line. Both lines name the tasks before and after, have the reason "by hand" and no person. Setting the same task again, or clearing a key that has none, writes nothing. Neither one gives anybody a task, takes one away or changes the task itself.

A key stays as it is when its document is withdrawn later. Whoever was given the document still counts as given it, and nobody else can be given it. Another document can be published after that ([publishing a paper](onboarding-publish-paper.md)). Set its task behind the key once there is one.
