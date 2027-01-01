# The page of one person's task, and closing it

A row on the Required tasks card of a person's page opens
`/admin?screen=person-task&id=…&person=…` (`src/app/admin/person-task.tsx`). It
shows one task of one person: its state, what can be done about it, and its
history.

- **Who may open it.** Whoever sees the card
  ([onboarding-person-tasks.md](onboarding-person-tasks.md)). Without
  `onboarding.manage` or the People section, the address shows the opening
  screen instead. For a person whose tasks you may not see, or a task that isn't
  that person's, the page says the task can't be shown. That is also the answer
  for another task of somebody of whom you see only the documents to sign.
- **Notes on an open task.** A document for the other work type, one that needs
  a work type first, and one that can't be opened yet each say so. They don't
  show on your own task. The link to set the work type shows only for a person
  below you.
- **What now?** Whether "Close this task" shows is the server's answer, `mayEnd`
  on the task. The page never works it out from roles. When the answer is no,
  the page says so, and who can close it if there is somebody to name. On an
  owner's or developer's own task it says nothing. For a document that only the
  two accounts that run signing can close
  ([onboarding-give-paper.md](onboarding-give-paper.md)), everybody else reads
  "Only the accounts that run signing can close this task."
- **After a refusal, or "I don't want to sign".** The page says that only the
  site's owner account can close it. That is the account in `ADMIN_OWNER_ID`, so
  another owner can read it too. It also shows when nobody can: while that
  setting is missing or its account isn't an Owner. Nobody can ever close such a
  task of an owner or a developer, so there a developer reads "You can't close
  this task." A document to sign is the exception: the two accounts that run
  signing can close one of anybody but themselves, and about a "no" of the owner
  account itself the other one decides
  ([onboarding-give-paper.md](onboarding-give-paper.md)). So after a "no" of
  another owner or a developer, the page names the owner account for a document
  to sign.
- **History.** When the task was given and when it ended, with who. Your own
  page doesn't say who gave it. The reason for closing isn't in the server's
  answer, so it doesn't show.

## Closing

"Close this task" asks why in a dialog (`src/app/admin/close-task.tsx`) and
sends the reason to `onboarding.closeTask`. A closed task never counts as signed
or done.

- The reason needs at least 3 letters or digits and has at most 500 characters.
  A longer one stays in the box, with how many are too many. It isn't cut.
- The hint says what to leave out. For a W-9 it says not to type a tax number.
- When the server refuses or doesn't answer, the dialog stays with the text.
- While it saves, a second press does nothing and Escape doesn't close the
  dialog.
- Back drops a reason that was typed but not sent, without asking first: the
  text is short, and nothing was saved or lost on the server. Back while it
  saves is different: when the server then refuses or doesn't answer, a notice
  on the next screen says so.
- When the task ends some other way meanwhile, the dialog goes and a notice says
  that the task has ended already.
- After closing, the page shows the new state and says "Closed."

## Not shown yet

- Once open tasks lock the admin ([onboarding-lock.md](onboarding-lock.md)),
  closing the last one can open it again. The dialog doesn't say so yet, and the
  server doesn't send it.
- An owner who may close a task isn't told here that a refusal or "I don't want
  to sign" is on record, and doesn't see the person's message.
