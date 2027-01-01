# The files of a video that is a task

Part of [Required onboarding](admin-rbac-jobs.md#required-onboarding). It is about replacing or deleting a video in Resources while its task is with people. What a task and a version are is explained there.

## A started task keeps its files

Saving a video with a new video file, captions or cover, or without captions or a cover, lets go of the old file, and deleting the video lets go of all of them (see [Resources](admin-rbac-jobs.md#resources)). A file is let go only when nothing needs it. It is needed when:

- a resource has it now, or
- somebody ever started a version that has it as its video, captions or cover. Finished and waived tasks count too, so a person's record keeps what they watched. `isStarted` (`convex/lib/onboardingAssign.ts`) decides what counts as started.

So a version that nobody started can name a file that is deleted. The versions themselves always stay.

`isNeeded` (`convex/resources.ts`) is the one check. It runs twice: when the video is saved or deleted, and again in `resources.looseFiles`, just before the server is told to delete a file. That one looks at 50 files at a time, because each look can read everybody who was ever given the video. A file that is needed by then loses its `looseFiles` row and stays in the bucket.

## Deleting a video

`resources.remove` does all of this in one step, or nothing:

1. It refuses while a starter key points at its task, also a retired one: "This is a starter task. Ask the owner." See [Starter tasks](onboarding-starter-tasks.md#what-cant-be-done-to-a-starter-task).
2. It refuses while anybody has the task open, in any version, started or not, required or optional: "Not deleted. 2 people still have this video open in their tasks." It gives the number, never the names.
3. It deletes the resource, and lets go of the files that nobody started with.
4. It retires the task, with its own line in `auditLog` (`onboarding.task.updated`). A task that was retired before stays as it is.

Assignments, versions and rows of watching stay as they are.

A PDF or a link has no task, so it is deleted as before.

## A task whose video is gone

It is retired, whatever its own row says: `onboarding.tasks` and `onboarding.usualLists` say it is not in use, and it can't be given. `isInUse` (`convex/lib/onboardingCatalog.ts`) decides this, so use it and not the task's `active`. `onboarding.unretireTask` refuses it: "How do I clock in? can't be brought back. Its video was deleted in Resources." Somebody who has it open and hasn't started it can't start it any more, and a started one goes on ([Starting a video task](onboarding-video-start.md#onboardingstart)).
