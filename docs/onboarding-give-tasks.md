# The page Give tasks

`/admin?screen=onboarding-give`, in `src/app/admin/give-tasks.tsx`: gives the same tasks to
several people at once. The button "Give tasks" on [Onboarding](onboarding-default-lists.md)
opens it. It needs `onboarding.manage`.

What can be chosen comes from [`choices`](onboarding-give-choices.md), and
[`giveToPeople`](onboarding-due-dates.md#giving-tasks-to-several-people) gives it and checks
everything again. Apart from leaving out the person who is signed in when they don't
have `onboarding.give.anyone`, the page has no rules of its own about who can be given what.

**For now only a video whose files were all read
[by hand](onboarding-video-files.md#reading-one-file-by-hand) can be ticked under Tasks.** The
server doesn't read any others yet, the W-9 is switched off, and nothing makes a document to
acknowledge. The other videos say "Not ready yet", and the W-9 says "Not turned on yet". The
page gives every video as required.

## What can be chosen

- **People.** Everybody in `choices`, also somebody with nothing open, except that you appear
  only with `onboarding.give.anyone`, marked "(you)". People with the same name, role and work type
  also show their email address, if you may see it in People. With more than ten people there
  is a search and a list of roles. "Tick everybody shown" is there from two people on, and goes
  by both. Who was ticked before stays ticked, and the page says under the button how many
  of them the search or the list hides.
- **Tasks.** Videos, then documents and the W-9. With more than ten there is a search. One that
  can't be given stays in the list and says why: for everybody, or for somebody who is ticked.
  If it was ticked before, it can still be taken off. Documents to sign aren't here, only a
  line about how they are given. With `onboarding.give.anyone` it links to Documents.
- **Until when.** One day for everybody, from today to a year from now, or no date. Neither is
  chosen at first.

Whoever is [ticked in Progress](onboarding-progress.md#ticks) is chosen already (`start`). The
page then shows their names and "Change people".

## Giving

- **Limits.** With too many people, or too many people times tasks, the page says so while they
  are being ticked. The numbers are `maxPeople` and `maxPairs`. It doesn't know the limit of 50
  tasks a call, so the server refuses those.
- **Something missing** is said at its own card once the button is pressed, and the first one
  gets the focus.
- **A refusal** gives nobody anything, and everything stays ticked. If videos aren't ready, one
  button unticks them all. When no answer comes back, the page only says that something went
  wrong, because the tasks may have been given.
- **Given.** Onboarding opens and says how many people got something and until when. If one
  person had some of it already, it names them. With more, it says how many. They keep what
  they had, with the date it had or none. An open optional video that is required now counts as
  given. If everybody had everything, the page stays and says that nothing was given.

Leaving with something changed asks first, as on the other pages.
