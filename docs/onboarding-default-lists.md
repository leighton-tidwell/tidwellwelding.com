# The Onboarding page and the default lists

"Onboarding" is an entry in the menu, in the group Team, for who has `onboarding.manage`: HR,
owners and developers. The pages for documents to sign, the Videos page and the default
lists all light it. The first two kept their addresses.

## Onboarding

`/admin?screen=onboarding`, in `src/app/admin/onboarding.tsx`. Under "Set up" is a row for each
part that has a page:

- **Default lists**, with how many lists there are.
- **Documents**, with how many are published, and for the two accounts that run signing also
  how many wait for a look ([The pages for documents to sign](onboarding-papers-screen.md)).
- **Videos**, with how many are in use and how many of those aren't ready to give yet
  ([The Videos page](onboarding-tasks-and-documents.md)).

A number that is zero is left out. When the numbers don't load, the rows still open their
pages. Settings has the same rows in its section "Onboarding", for who also has
`settings.shop`, so HR doesn't see that one. Each of these pages has a link back to
Onboarding, also when it was opened from Settings.

## Default lists

`/admin?screen=onboarding-lists`, in `src/app/admin/default-lists.tsx`: the tasks that belong
to each role and work type. The code and other pages call them usual lists. They can
only be looked at here so far. No screen saves one yet, so each is empty.
[Giving somebody their default list](onboarding-default-list.md) says when a person gets theirs.

- **Which lists.** What `onboarding.usualLists` gives, in its order, under "On payroll" and
  "Contractors". The server leaves out the roles this person may not hand out. With none left,
  the page says that the owner can help.
- **One list** has an address of its own, such as `&id=hr.employee`: the role, then the work
  type. From 1100 pixels wide it is beside the others, and the first one is open when the address
  names none. On anything narrower it is a page of its own, with a link back to all lists.
  An address for a list that isn't there for this person leads to all lists.
- **A task** shows its place in the list, its title, and what someone does with it, in the
  same words as on the Videos page. A video's length here is always the one a browser gave.
  One that was stopped stays in its place and says "No longer in use".
