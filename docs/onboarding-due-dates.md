# Due dates and finished onboarding

Three optional fields in the database: the due date of a task, when a person was given their starter tasks, and when they finished their onboarding. Nothing sets a due date yet. Nothing records the starter tasks yet, so nobody is marked as finished yet either. No page shows any of the three. The rule in `convex/lib/onboardingLock.ts` goes by the date and the mark, but only while the lock setting is on, and it is off ([the onboarding lock](onboarding-lock.md)). So neither locks anybody. The date also decides the order in [the list of who still has tasks open](onboarding-progress.md).

| Field                         | What it holds                                                                                                            | Missing means             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| `onboardingAssignments.dueOn` | The last day to do the task, as `YYYY-MM-DD` on the shop's calendar (Central time).                                      | The task has no due date. |
| `adminUsers.starterList`      | When the person was given all starter tasks (`at`, by the server's clock), and the `role` and `workType` those were for. | It isn't recorded.        |
| `adminUsers.onboardedAt`      | The mark: when the person finished their onboarding, by the server's clock.                                              | They aren't marked.       |

Tasks and accounts saved before the fields existed have none of them. They work as before, and no stored row is changed for this.

Only [the list of who still has tasks open](onboarding-progress.md) gives a due date back, and no public function takes one. None takes or gives back the other two fields. `convex/onboardingDueFields.test.ts` checks what every public function takes. It checks what comes back where a function declares it, and in the real answers of queries that need only a person, a task or a week. For the others, read the code.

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
