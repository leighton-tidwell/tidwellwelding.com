# The Onboarding page and the default lists

"Onboarding" is an entry in the menu, in the group Team, for who has `onboarding.manage`: HR,
owners and developers. The pages for documents to sign, the Videos page, the default lists
and "Give tasks" all light it. The first two kept their addresses.

## Onboarding

`/admin?screen=onboarding`, in `src/app/admin/onboarding.tsx`. The button "Give tasks" opens
[the page for giving tasks](onboarding-give-tasks.md), and what was given there shows at the
top until this page is left. "Progress" says [who still has tasks to
do](onboarding-progress.md#the-screen). Beside it, and under it on a narrower window, "Set up"
has a row for each part that has a page:

- **Default lists**, with how many lists there are.
- **Documents**, with how many are published, and for the two accounts that run signing also
  how many wait for a look ([The pages for documents to sign](onboarding-papers-screen.md)).
- **Videos**, with how many are in use and how many of those aren't ready to give yet
  ([The Videos page](onboarding-tasks-and-documents.md)).

A number that is zero is left out. When the numbers don't load, the rows still open their
pages. Under "Progress" is [who should have a task and didn't get
it](onboarding-default-list.md#the-screen). Settings has the same rows in its section
"Onboarding", under a row "Progress" that leads to this page, for who also has
`settings.shop`, so HR doesn't see that one. "Default lists", "Documents for signing" and
the Videos page have a link back to Onboarding, also when they were opened from Settings.
"Give tasks" has one too.

## Default lists

`/admin?screen=onboarding-lists`, in `src/app/admin/default-lists.tsx`: the tasks that belong
to each role and work type. The code and other pages call them usual lists. They are
looked at and changed here. When somebody is given theirs is in
[Giving somebody their default list](onboarding-default-list.md).

- **Which lists.** What `onboarding.usualLists` gives, in its order, under "On payroll" and
  "Contractors". The server leaves out the roles this person may not hand out. With none left,
  the page says that the owner can help.
- **One list** has an address of its own, such as `&id=hr.employee`: the role, then the work
  type. From 1100 pixels wide it is beside the others, and the first one is open when the address
  names none. On anything narrower it is a page of its own, with a link back to all lists.
  An address for a list that isn't there for this person leads to all lists.
- **A task** shows its place in the list, its title, and what someone does with it, in the
  same words as on the Videos page. A video's length here is always the one a browser gave.
  One that was stopped stays in its place and says "No longer in use". Until
  it is taken off, the list can't be saved and no task can be added to it. A document to sign
  that was withdrawn stays too, and says to take it off: the server still lets the list be saved
  with it, but nobody can be given it.

### Changing a list

Each task has buttons to move it up, move it down and take it off. Nothing is kept until "Save
this list", which sends the whole list ([Saving the usual lists](onboarding-save-lists.md)).
Until then:

- "Undo" puts back the task that was taken off last, then the one before it. Once the list is
  saved, only the accounts that run signing can put a document to sign back on it, and only
  who may give videos a video.
- Leaving asks first, also for another list. Turning a phone or making the window smaller loses
  nothing.
- The number at the top counts what is on the screen. The row among the lists keeps the saved
  number.

**When it isn't saved**, the server's own words are under the buttons, and the list stays as
it was changed. If they are about one task, its row is marked and has the focus. If somebody
else saved the list first, "Show the latest" shows theirs and drops the changes made here.

### Adding a task

"Add a task" opens a sheet, in `src/app/admin/add-task.tsx`: pick one task, then the lists it
goes on. It is saved at once, at the end of each of those lists, in one call. Changes to the
open list that aren't saved yet stay that way, with the new task under them.

A task that is no longer in use, or a document that was withdrawn, isn't there to pick. Only
the accounts that run signing can pick a document to sign (`runsSigning` in `people.me`). For
everybody else those are last, with the reason. A list that can't take the task says why: it is
already on it, it was taken off and that isn't saved yet, the document is for the other work
type or doesn't say who it is for, or the list holds only videos. With more than 10 tasks there
is a box to find one.

If one of the lists is refused, the task is added to none, and the sheet stays open with the
server's words. What the server checks is in
[Saving the usual lists](onboarding-save-lists.md#when-it-is-refused). A withdrawn document
isn't part of that, and neither is a video for somebody who may not give videos: the sheet
offers it, and the server refuses it.
