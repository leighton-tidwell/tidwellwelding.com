# Required tasks on a person's page

The first card on a person's page in People, under their account details, is
Required tasks (`src/app/admin/person-tasks.tsx`). It shows which tasks they
still have to do and which have ended. Each row opens the page of that task
([onboarding-close-task.md](onboarding-close-task.md)). Nothing on the card
itself gives or closes one.

- **Who sees it.** Somebody with `onboarding.manage`, for people below them and
  for themselves. The page itself needs `users.read`. A developer sees the card
  for everyone. `onboarding.give.anyone` does not change who sees this card. For anybody else the page has no card and asks for nothing. The
  server checks the same again (`onboarding.forPerson`, in
  `docs/admin-rbac-jobs.md`).
- **The two accounts that run signing.** They also see the documents to sign of
  everybody else ([onboarding-give-paper.md](onboarding-give-paper.md)). Of
  somebody who isn't below them the card lists only those, without the count:
  the person can have other tasks, and the server doesn't say so. Without such a
  document there is no card. `people.me` tells whether the viewer is one of the
  two (`runsSigning`).
- **When it can't be read.** Only the card says so, in the same words for every
  cause, a refusal too. The rest of the page stays.
- **Order.** Open tasks first, in the order they were given. Then the ended
  ones, the newest first.
- **The count.** "3 of 5 closed." counts every task that has ended, whether the
  person finished it or somebody closed it.
- **The line under a title.** An open task says when it was given and by whom,
  if that is known. A document that can't be opened yet says that instead, and
  one that needs a work type says to set it first. A finished task says when, in
  Central time. One that somebody closed has no such line: its state says who
  closed it and when, and never the reason.
- **Agreed or received.** A signed document reads "Agreed and signed here", or
  "Received here" when it only had to be received
  ([Received or agreed](onboarding-open-a-task.md#received-or-agreed)).
- **An account that is off.** The card says that tasks can't be added or signed.
  It goes by the account's status, not by whether you may give tasks. The list
  stays.
- **Your own page.** States are worded as on Your required tasks, except that a
  started video reads To do. It doesn't say who gave a task, or to set a work
  type.
