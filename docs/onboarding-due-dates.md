# Due dates and finished onboarding

Two optional fields in the database, for the due dates of tasks and for when a person finished their onboarding. Nothing sets, reads or shows them yet.

| Field                         | What it will hold                                                                             | Missing means             |
| ----------------------------- | --------------------------------------------------------------------------------------------- | ------------------------- |
| `onboardingAssignments.dueOn` | The last day to do the task, as `YYYY-MM-DD` on the shop's calendar (Central time).           | The task has no due date. |
| `adminUsers.onboardedAt`      | When the person first had no required task left, after having had one, by the server's clock. | It isn't marked.          |

Tasks and accounts saved before the fields existed have neither. They work as before, and no stored row is changed for this.

No public function takes either field or gives it back. `convex/onboardingDueFields.test.ts` checks what every public function takes. It checks what comes back where a function declares it, and in the real answers of queries that need only a person, a task or a week. For the others, read the code.

## One place saves an ending

A task ends when it is done or when somebody closes it. `endAssignment` works out what to save and `saveEnding` saves it, both in `convex/lib/onboarding.ts`. `saveEnding` is the only code that does, so whatever has to happen when a task ends can go there. It checks nothing and writes no audit line: `finishAssignment` and `closeAssignment` do that, as they did before.

`convex/onboardingEndings.test.ts` looks through the backend's code and fails when an ending is saved anywhere else. It can't find a field that a type or a cast leaves out, or `patch` kept in a variable, so look for those in review.
