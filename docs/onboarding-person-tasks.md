# Required tasks on a person's page

A person's page in People starts with a card, Required tasks
(`src/app/admin/person-tasks.tsx`). It shows which tasks they still have to do
and which have ended. It is for reading only: nothing on it gives or closes a
task.

- **Who sees it.** Somebody with `onboarding.manage`, for people below them and
  for themselves. A developer sees it for everyone. For anybody else the page
  has no card and asks for nothing. The server checks the same again
  (`onboarding.forPerson`, in `docs/admin-rbac-jobs.md`).
- **When it can't be read.** Only the card says so, in the same words for every
  cause, a refusal too. The rest of the page stays.
- **Order.** Open tasks first, in the order they were given. Then the ended
  ones, the newest first.
- **The count.** "3 of 5 closed." counts every task that has ended, whether the
  person finished it or somebody closed it.
- **The line under a title.** An open task says when it was given and by whom,
  if that is known. One that doesn't fit the person says why instead. A finished
  one says when, in Central time. One that somebody closed has no such line: its
  state says who closed it and when, and never the reason.
- **An account that is off.** The card says that tasks can't be added or signed.
  The list stays.
- **Your own page.** States are worded as on Your required tasks, except that a
  started video reads To do. It doesn't say who gave a task, or to close one.
