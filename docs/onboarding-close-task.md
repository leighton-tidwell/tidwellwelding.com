# The page of one person's task, and closing it

A row on the Required tasks card of a person's page opens
`/admin?screen=person-task&id=…&person=…` (`src/app/admin/person-task.tsx`). It
shows one task of one person: its state, what can be done about it, and its
history.

- **Who may open it.** Whoever sees the card
  ([onboarding-person-tasks.md](onboarding-person-tasks.md)). For anybody else,
  or a task that isn't that person's, the page says the task can't be shown.
- **Notes on an open task.** A document for the other work type, one that needs
  a work type first, and one that can't be opened yet each say so. They don't
  show on your own task.
- **What now?** Whether "Close this task" shows is the server's answer, `mayEnd`
  on the task. The page never works it out from roles. When the answer is no,
  the page says who can close it instead. `onboarding.forPerson` doesn't send
  `mayEnd` yet, and without it the page offers nothing and says nothing.
- **History.** When the task was given and when it ended, with who. Your own
  page doesn't say who gave it. The reason for closing isn't in the server's
  answer, so it doesn't show.

## Closing

"Close this task" asks why in a dialog (`src/app/admin/close-task.tsx`) and
sends the reason to `onboarding.closeTask`. A closed task never counts as signed
or done.

- The reason needs a few words and has at most 500 characters. A longer one
  stays in the box, with how many are too many. It isn't cut.
- The hint says what to leave out. For a W-9 it says not to type a tax number.
- When the server refuses or doesn't answer, the dialog stays with the text.
- When the task ends some other way meanwhile, the dialog goes and a notice says
  that the task has ended already.
- After closing, the page shows the new state and says "Closed."
