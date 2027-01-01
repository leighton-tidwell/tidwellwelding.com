# Saving the usual lists

`onboardingLists.saveLists` (`convex/onboardingLists.ts`) saves the usual lists: what a new
person gets, for each role and work type. The page "Default lists" calls it
([The Onboarding page and the default lists](onboarding-default-lists.md)).
`onboarding.usualLists` reads the lists ([admin-rbac-jobs.md](admin-rbac-jobs.md)), and
[onboarding-default-list.md](onboarding-default-list.md) says when somebody is given theirs.

It takes the session token and `lists`, one or more, each role and work type at most once.
Each list has:

- `role` and `workType`
- `entries`: the whole new list, in order. An entry is `{ taskId }`, or `{ resourceId }` for
  a video in Resources. That video must have a task already: saving never makes one. The
  list stores the task
- `were`: the task ids the page got as the list, in order, and empty for an empty list

All of the lists are saved, or none. Everything on a list is required. People who are here
already keep the tasks they have.

## Who can save a list

An account with `onboarding.manage`, for the roles it may hand out (`assignableRoles`): HR
for Employee, Manager and HR, an owner also for Owner, and a developer for all. This is
checked for every list before anything else is said.

**A document to sign** can be put on a list only by the two accounts that run signing
(`mayRunSigning`). Everybody else who can save the list can keep one that is on it, move it
or take it off. What counts is the stored list, not `were`. The W-9 and a paper to read have
no such rule.

**A video** has the same rule for who may [give one by hand](onboarding-giving-videos.md): only
an owner or somebody with `resources.manage` can put it on a list (`mayGiveVideos`). Seeing it
isn't enough. Everybody else who can save the list can keep one that is on it, move it or take
it off.

## When it is refused

The first problem is the answer, in this order:

1. The account can't save one of the lists.
2. No list, or the same role and work type twice.
3. Somebody else changed one of the lists: `were` isn't the stored list. If the stored list
   is already exactly what is sent, that is no problem, so pressing Save twice does no harm.
4. Then list by list, in the order sent:
   1. more than 50 tasks
   2. a task or video that isn't there
   3. the same task twice, also once as a task and once as a video
   4. then task by task: no longer in use, a paper on a list for Owner or Developer (those
      hold only videos), a document for the other work type or for nobody, a video or
      a document to sign as above

A video the account can't see gets the same answer as one that isn't there. So does a
resource that isn't a video or has no task, and a video task that doesn't name a resource.
A video that is on the stored list and is sent as `taskId` can stay, move or come off, also
when the account can't see it. Once it is retired or deleted in Resources it can only come
off: until then the answer is that it is no longer in use.

Points 4.2 and 4.4 are about one task. The error's data is then `message`, `role`,
`workType` and the `taskId` or `resourceId` that was sent, so a screen can show which row it
is. Every other refusal is plain text.

Videos can be put on a list before the server has read their files, although they can't be
given with it until then. A paper that was withdrawn isn't refused here: giving it is.

## What is saved

One row in `onboardingDefaults` for each role and work type. Each list that changed gets a
row in `auditLog`, `settings.onboardingDefaults`, with the role, the work type and the task
ids before and after. A list that stays the same isn't written and gets none.
