# Who still has required tasks open

`onboardingProgress.list` (`convex/onboardingProgress.ts`) gives one row for each person who has a required task open. No screen calls it yet.

- **Who may ask.** Anybody with `onboarding.manage`.
- **Who is in it.** The people whose tasks the caller may see (`maySeeTasksOf`): those below them, and for a developer everybody. The caller isn't in it, and neither is an account that is off. Somebody who was only invited so far is, with `invited`. The two accounts that run signing get nobody extra here, unlike on a person's page ([onboarding-person-tasks.md](onboarding-person-tasks.md)).
- **What a row says.** The person's id (`userId`), name, role and work type. `role` is `null` for an account without a role, and `workType` is `null` when nobody has set one. `left` is how many required tasks are open, and `done` how many have ended, whether the person finished them or somebody closed them. `dueOn` is the soonest due date of the open ones, left out when none has one.
- **The tasks.** `tasks` has at most three of the open ones, each with its title, its kind and its due date if it has one. The soonest date comes first, then the ones without a date, in the order of the person's list. The titles are the ones that list shows.
- **Order.** The person with the soonest date comes first, and those without a date come last. People with the same date, or with none, are in order of name.
- **Optional tasks** count nowhere. Somebody who has only optional ones open has no row.
- **A W-9** counts here also while W-9s are off, unlike for [the onboarding lock](onboarding-lock.md).

With 100 people who have 20 open tasks each, one call uses less than half of what Convex lets a call read. `convex/onboardingProgress.test.ts` measures that.
