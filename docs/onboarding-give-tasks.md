# The page Give tasks

`/admin?screen=onboarding-give`, in `src/app/admin/give-tasks.tsx`: gives the same tasks to
several people at once. The button "Give tasks" on [Onboarding](onboarding-default-lists.md)
opens it. It needs `onboarding.manage`.

What can be chosen comes from [`choices`](onboarding-give-choices.md), and
[`giveToPeople`](onboarding-due-dates.md#giving-tasks-to-several-people) gives it and checks
everything again. The page has no rules of its own about who can be given what.

## What can be chosen

- **People.** Everybody in `choices`, also somebody with nothing open, but not the person who
  is signed in: nobody sets their own due date or gives themselves a video. Two people with the
  same name, role and work type look the same here. With more than ten people there is a search
  and a list of roles, and "Tick everybody shown" goes by both.
- **Tasks.** Videos, then documents and the W-9. One that can't be given stays in the list and
  says why: for everybody, or for somebody who is ticked. If it was ticked before, it can
  still be taken off. Documents to sign aren't here, only a line about how they are given.
- **Until when.** One day for everybody, from today to a year from now, or no date. Neither is
  chosen at first.

`start` is for a page that opens this one with people chosen already. It then shows their names
and "Change people". Nothing passes it yet.

## Giving

- **Limits.** With too many people, or too many people times tasks, the page says so while they
  are being ticked. The numbers are `maxPeople` and `maxPairs`. It doesn't know the limit of 50
  tasks a call, so the server refuses those.
- **Something missing** is said at its own card once the button is pressed, and the first one
  gets the focus.
- **A refusal** gives nobody anything, and everything stays ticked. A video that isn't ready
  has a button that unticks it.
- **Given.** Onboarding opens and says how many people got something, until when, and who had
  some of it already. They keep what they had, with its own date. If everybody had everything,
  the page stays and says that nothing was given.

Leaving with something changed asks first, as on the other pages.
