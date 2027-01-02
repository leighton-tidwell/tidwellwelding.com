# What the page for giving tasks can offer

`choices` in `convex/onboardingChoices.ts` is a read-only query for somebody with `onboarding.manage`. It takes only `token` and gives back the people and tasks for [giving tasks to several people](onboarding-due-dates.md#giving-tasks-to-several-people). The page [Give tasks](onboarding-give-tasks.md) calls it.

It has no rules of its own: it asks the checks that `giveToPeople` runs. It is a picture of one moment, so `giveToPeople` still checks everything again.

## `people`

Everybody the caller may give tasks to, by name, also somebody with no tasks at all: the people ranked below them and the caller. For a developer or with `onboarding.give.anyone` it is everybody. An account that is off isn't in it, an invited one is.

Each has `userId`, `name`, `role` and `workType`. `workType` is the saved one, and `null` when nobody has said. For which documents fit, somebody without one counts as a contractor, and an owner or developer as neither. So go by `notFor`, not by `workType`.

`email` is there only for somebody who has the same name, role and saved work type as somebody else in `people`, and only when the caller also has `users.read`, which shows all email addresses in People. [Progress](onboarding-progress.md) has the same rule for the people in it (`convex/lib/emailIfAlike.ts`).

## `tasks`

By title. Left out are:

- a task that is retired, and a video that isn't in Resources any more
- a document to sign, for everybody
- a video the caller can't see in Resources, or can't give to anybody in `people`

Each has `taskId`, `title`, `kind`, `audience` (who a document is for, `null` for a video and for a document that doesn't say) and:

- `reason`: why nobody can be given it now, or `null`. It is `withdrawn`, `w9Off` or `notReady`, with the meaning they have for [a default list](onboarding-default-list.md#what-cant-be-given-now).
- `notFor`: the people in `people` who can't be given it. For a document or the W-9 it is because of their work type, and for a video it is the caller unless they have `onboarding.give.anyone`. A document that doesn't say who it is for has everybody in `notFor`. When a document or the W-9 has a `reason`, `notFor` is empty, because the work type isn't looked at then.

With no `reason` and somebody not in `notFor`, `giveToPeople` gives them the task, with these exceptions that `choices` doesn't look at:

- Somebody who already signed a W-9 can't be given it again. The refusal says so, with their name.
- What they have open already stays as it is. Only an open optional video becomes required, and if they started it, the version they started is the one that has to be ready and not withdrawn.
- A group with the caller in it can have a date only with `onboarding.give.anyone`.

`notReady` is about giving a video as required. As optional it could still be given.

## `maxPeople` and `maxPairs`

How many people, and how many people times tasks, one call of `giveToPeople` takes. They are `MAX_PEOPLE` and `MAX_PAIRS` in `convex/onboardingGroups.ts`.

One call also takes at most 50 tasks, however few people there are (`MAX_AT_ONCE` in `convex/lib/onboardingAssign.ts`). `choices` doesn't give that number. It only matters with one person: with two or more, `maxPairs` is reached first or at the same time.
