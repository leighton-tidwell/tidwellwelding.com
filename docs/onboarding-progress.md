# Who still has required tasks open

`onboardingProgress.list` (`convex/onboardingProgress.ts`) gives one row for each person who has a required task open. "Progress" on the Onboarding page [shows them](#the-screen).

- **Who may ask.** Anybody with `onboarding.manage`.
- **Who is in it.** The people whose tasks the caller may see (`maySeeTasksOf`): those below them, and for a developer everybody. The caller isn't in it, and neither is an account that is off. Somebody who was only invited so far is, with `invited`. The two accounts that run signing get nobody extra here, unlike on a person's page ([onboarding-person-tasks.md](onboarding-person-tasks.md)).
- **What a row says.** The person's id (`userId`), name, role and work type. `role` is `null` for an account without a role, and `workType` is `null` when nobody has set one. `left` is how many required tasks are open, and `done` how many have ended, whether the person finished them or somebody closed them. `dueOn` is the soonest due date of the open ones, left out when none has one.
- **The tasks.** `tasks` has at most three of the open ones, each with its title, its kind and its due date if it has one. The soonest date comes first, then the ones without a date, in the order of the person's list. The titles are the ones that list shows.
- **Order.** The person with the soonest date comes first, and those without a date come last. People with the same date, or with none, are in order of name.
- **Optional tasks** count nowhere. Somebody who has only optional ones open has no row.
- **A W-9** counts here also while W-9s are off, unlike for [the onboarding lock](onboarding-lock.md).

With 100 people who have 20 open tasks each, one call uses less than half of what Convex lets a call read. `convex/onboardingProgress.test.ts` measures that.

## The screen

"Progress" on the Onboarding page (`src/app/admin/onboarding-progress.tsx`), for who has `onboarding.manage`.

- **The order** is the server's, so the late ones lead. Somebody with a late task has the mark "Late" beside the name. Each of the tasks has its date in the words of [`src/app/admin/due-words.ts`](onboarding-due-dates.md#what-the-person-sees), or "No date", and under them is how many more there are. Today is the day in Central time, and the list moves on at midnight by itself.
- **The name** leads to that person's page for who may open People (`users.read`). For others it is plain text.
- **How many.** The first 5 people on a phone and the first 10 from 640 px, then "Show all 12".
- **Nobody has anything open:** "Everybody is finished", or "Nobody has an open task" while somebody is under ["Not given yet"](onboarding-default-list.md#the-screen), or when that list didn't load. When "Progress" itself doesn't load, it says so with "Try again", and "Set up" stays usable.

On a phone, where the menu is out of sight, HR also has a row over their first screen: "Onboarding", with how many people aren't finished and how many of them are late. It leads to the Onboarding page. It is there under 900 px for who has `onboarding.manage` but not `settings.shop`, and under the card of their own required tasks. Settings has the same words in its row "Progress", for who has both rights.
