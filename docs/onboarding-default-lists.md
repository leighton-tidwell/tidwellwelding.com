# The Onboarding page and the default lists

"Onboarding" is an entry in the menu, in the group Team, for who has `onboarding.manage`: HR,
owners and developers. The pages for documents to sign, "Tasks and documents", and the default
lists all light it. Their addresses stay as they were.

## Onboarding

`/admin?screen=onboarding`, in `src/app/admin/onboarding.tsx`. Under "Set up" is a row for each
part that has a page:

- **Default lists**, with how many lists there are.
- **Documents**, with how many wait for a look and how many are published
  ([The pages for documents to sign](onboarding-papers-screen.md)).

A number that is zero is left out. When the numbers don't load, the rows still open their
pages. Settings has the same rows in its section "Onboarding", for who also has
`settings.shop`, so HR doesn't see that one. Each of these pages has a link back to
Onboarding, also when it was opened from Settings.

## Default lists

`/admin?screen=onboarding-lists`, in `src/app/admin/default-lists.tsx`: the tasks that belong
to each role and work type. They can only be looked at here so far.

- **Which lists.** What `onboarding.usualLists` gives, in its order, under "On payroll" and
  "Contractors". The server leaves out the roles this person may not hand out. With none left,
  the page says that the owner can help.
- **One list** has an address of its own, such as `&id=hr.employee`: the role, then the work
  type. From 1100 pixels wide it is beside the others, and the first one is open when the address
  names none. On anything narrower it is a page of its own. An address for a list that isn't
  there for this person leads to all lists.
- **A task** shows its place in the list, its title, and what someone does with it, as in
  "Tasks and documents". One that was stopped stays in its place and says "No longer in use".
