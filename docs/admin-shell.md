# Admin shell

How the `/admin` console is put together, and how to add a screen to it.

The direction is **shop drawing**. Records are laid out like the shop's own
paperwork: a ruled title block of particulars, ledgers with lined-up figures,
and a sticky summary beside the editor. The rules come from the taste
skill (github.com/Leonxlnx/taste-skill, `references/system.md`,
`layout-v4.md` and `motion.md`), used as guidance only:

- **Colour.** Warm neutral greys and one accent. For now the accent is the
  business's brand red, held in `--adm-accent` so it can become a
  per-workspace setting. It means something wherever it appears: the primary
  action, the current section, overdue money, late tasks, new requests,
  links and focus.
- **Type.** Geist for text, Geist Mono for record numbers and labels, and
  Geist Serif for page titles. All three come from
  Vercel's `geist` package, which loads them through `next/font/local`.
  Weights are 400 and 500. Body text is 16px and nothing is under 13px.
- **Sizing.** Buttons are 44px tall and fields 48px. Radii are tight
  (6/8/10px).
- **Motion.** 150/120/90ms with no bounce. Hover effects apply only to fine
  pointers.

The structure:

- **Sidebar.** A workspace badge, Overview, then sections under mono headings
  (Work, Billing, Contacts, Team, Help). The current section has a short accent bar
  at the rail's edge. At the foot, one button with the person's name, role and a
  gear opens the account menu.
- **List screens.** A ledger whose columns line up under a header. Resources is
  a plain list under topic headings instead. All but Customers, Packing slips
  and Resources open with a band of figures above it (on
  Invoices: Outstanding, Overdue, In draft, Paid). Under the customer, a quote
  gives its last day ("No end date" without one) and an invoice its due date,
  then the job, because a phone cuts off the end.
- **Finding things in a list** (`filter-bar.tsx`, `list-filters.ts`). Every
  list is a `FilteredList`: heading, its figures if it has any, a search, then
  filters on the left and, where the list has them, sort and "Archived" on the
  right, and the rows that are left. `LISTS` holds what each list can be
  searched, filtered and sorted by, and which date counts where there is one.
  Another list is one more entry there, a name in `links.tsx` and a
  `Facts` function that says what a row holds. A choice with `needs` (what a
  customer owes) is left out for someone without that permission, and the
  archived switch for someone who may not archive those records.
  - **The form for a new one** shows once the rows have loaded, so what loads
    above it never moves it.
  - **Search.** It ignores case and accents and wants every word typed. A phone
    number of six digits or more is also found however it is punctuated. The
    address follows every key typed in a search. After 50 keys in ten seconds it
    waits for a pause, because Safari refuses more than 100 changes in that
    time; a reload in that pause loses the last letters.
  - **Counts.** Each box to tick says how many picking it would show. The line
    under the bar counts what shows and, for quotes, proposals and invoices,
    adds it up without drafts and void ones. The archived ones are not added up. On
    invoices it also says what is left to pay of that, when some is paid. The figures
    over a list are always the live totals, whatever is picked.
  - **What is picked** is on chips after that line, with one "Clear all" after
    the last. When nothing matches, the button is in the empty card instead.
  - **Void and overdue.** Void invoices stay out of the normal list until Void is
    picked, and that line says how many there are. "Archived" shows archived void
    ones without picking it. An overdue invoice counts under Overdue and not
    under Sent, and can be narrowed by how many days late it is.
  - **Order.** Sorted by what is due or expires soonest, settled invoices,
    finished jobs and quotes that are answered or past their last day come last.
  - **Dates** look back, except a job's due date, which can be past due, in the
    next 7 days or next month. A last day before the first keeps both days as
    typed, says which day to pick and leaves the list as it was.
  - **Archived** swaps the list for the archived records, under a notice, with
    the same search and filters and without the figures and the form for a new
    one. Each row says when it was archived, by whom and, where one was given, why.
  - **On a phone** all but the search is in a sheet behind "Filters".
  - **Columns** follow the width of the list and not of the window
    (`container-type` on `.admin-list`), because a form can stand beside it. A
    narrower list stacks each row, with the status on a line of its own.

  The rows are all in the browser, so nothing is asked of the server. Time has
  no bar: it shows one person's week, and has its own way through the weeks and
  people.
- **Overview** (`overview.tsx`, `charts.tsx`). What was billed in each of the last
  six months, what is owed and how late, what became of this year's quotes and
  proposals, and
  the hours on jobs in progress. The money cards need `financials.read` and the
  hours `time.read.all`, both checked on the server; someone with neither has no
  Overview. Each has its own query (`overview.money`, `overview.hours`) and its
  own `ScreenBoundary`, so one that is slow or fails leaves the other on screen.
  The money goes by the browser's day, which the server takes up to two days
  either side of its own. The sums are in
  `convex/lib/overview.ts`. Each money bar with anything in it opens the
  list of the records it adds up (`overview-links.ts`); an hours bar opens its
  job, for someone who may read all jobs. `overview-links.test.ts` puts the same rows through
  the sums and the list's own filters, so a chart can't say something else than
  its list. Drafts, void invoices and archived records are never counted, months
  are the shop's, and "late" is the list's "overdue". A chart is a list of
  labelled rows or links, so a screen reader and the keyboard get every figure
  without the bars. Bars show whole dollars; the headline and the tips have cents.
- **Figures elsewhere.** With `financials.read`, a job sets what its sent
  and paid invoices have billed and collected against its accepted quotes and
  proposals, with what is left to bill or how far over it is. An accepted
  proposal's Billing card has the same bar, and a customer's page says what they
  owe, what of it is overdue and what was billed, each a link to those invoices.
  Time shows the team's week as bars to whoever can see the team's time.
- **Record screens.** A title block of particulars: who it is for, dates,
  PO and status. A resource's page has none. An archived quote request, job, quote, invoice or packing
  slip, and a void invoice, can be read but not typed in (`RecordForms`). So can
  a quote, proposal or invoice this person may not change (`canEdit`,
  docs/admin-rbac-jobs.md); its PDF still downloads, and nothing is saved first. A
  job's edit form and the reason for taking someone off are hidden instead. An
  archived customer stays editable. A job's status and its Edit job button sit beside the title.
  Phone numbers are shown the way they print, with `formatPhone`. Every record
  that can be archived ends with its History (`record-history.tsx`), once there
  is something to tell: when it was archived and restored, and on a quote or
  invoice its status changes too, newest first. An invoice's also has who made
  it, from what, and the amount paid. A quote's or proposal's also has each
  change to its total, lines, discount or tax, milestones or terms from the first
  time it is sent, and names the milestones and terms boxes that changed.
  Each line says who, when and any reason. On a phone it opens with the newest
  three. A customer's is called Record history, next to Contact history.
- **Quote, proposal and invoice editor** (`document-editor.tsx`). One form for
  all three, on the left; on the right a panel with status, totals and the document's
  actions (when a customer has paid more than the total, it shows "Credit" in
  place of the balance; a void invoice shows nothing due), then a proposal's Billing card or a website quote's estimate, then "Who this goes to", which shows the name and contact that will
  print and links to the customer's page to change them. Quotes and invoices
  each add only what is theirs: a quote has a "Valid until" box and "Make
  invoice"; an invoice has a due date and "Make packing slip", unless it bills a milestone; a proposal is a
  quote with milestones and terms. The hint under the date box says what prints.
  The totals follow what is typed, and a new total is read out once the box is
  left. A status takes effect on "Update status" (hidden while there is no other
  status to pick, or for someone who may not change it), not as it is picked, and so do a person's role and supervisor on their own buttons: arrow keys step through a
  list, and each step must not be saved. A status going back, or to Void, asks
  why before anything is saved, and Cancel puts the old one back. "Update status"
  on a quote, proposal or invoice saves what is typed first, and a box that can't
  be saved stops both. In these cases it changes only the status, and says that
  the rest is not saved yet: a new date on a quote or proposal set to Expired by
  hand (saving the date would set it to Sent); a new date with Expired picked; a
  new total on a paid invoice; a sent or accepted proposal that is not ready to
  be sent, going to Draft, Declined or Expired; and a void invoice with typing
  kept out of sight. Void always saves first. Paid on an invoice, and Accepted on
  a quote or proposal, are refused when the saved total is not the one on the
  page. "Make invoice" on a quote saves what is typed first, sets the quote to
  Accepted, and is refused the same way.
  A price, milestones or terms typed before somebody else set the quote or
  proposal to Accepted are refused once, by every button that saves. The typing
  stays, and saving again puts it through. If the question that asks why was
  opened before the page showed Accepted, the page refuses it once more, as the
  question closes and takes the message with it.
  A line with anything
  filled in needs a description, and its quantity must be 0 or a plain number from
  0.0001 to 1,000,000 (`convex/lib/quantity.ts`, checked again by the server);
  the box says so when Save, Download or Update status is pressed, or at once for a saved line
  whose quantity or price can't be used. A saved line that nobody can correct
  there, because the document can't be changed or its price is locked, stops
  none of these. "Make invoice" on a packing slip or a quote, and "Make packing
  slip" on an invoice, need every quantity they copy to be one that can be used,
  and the server refuses them otherwise. Someone who can edit the record is
  stopped at the box first. Anyone else reads the server's reason, which names
  the first line to correct. A packing slip leaves an invoice's hour lines out,
  so a bad quantity on one stops "Make packing slip" only for someone who can
  edit the invoice. The server takes no tax rate over 100%, no lines over $1
  billion, no pay rate over $1,000 an hour, and no shop labor rate over $10,000
  an hour. Pay and labor rates are in whole cents.
- **Links** (`links.tsx`). Every screen has its own address, so a link can be
  copied, sent, or opened in a new tab: `screen` names it, `id` is the open
  record, person or default list (`hr.employee`), `not-given` for that part
  of the Onboarding page, or `optional-videos` for that part of Your required
  tasks, `week` is the Monday of a
  week on Time, `person` is whose task it is on the page of one person's task, and the rest is what a list
  is filtered by: `q`; `status`, `customer`, `role`, `topic` and `type`, each of
  which can hold several, with commas; `late` (`1-30`, `31-60` or `61-`, with
  the status `overdue`); `from` and `to` as dates, or
  `past=true` for jobs past due; `sort`; and `archived=true`. For
  example, `/admin?screen=invoices&status=overdue&late=31-60`. People keep these
  links, so the names and values must stay. Links from before
  have a `show` in place of these, which `viewIn` still understands. The nav, list rows and ways back are
  real links (`ScreenLink`). A link shows nothing by itself: the reader signs
  in first, and the server checks every record. A search can be a customer's name
  or phone, so the server's logs leave out what follows the `?`
  (`wrangler.jsonc`), the browser leaves it out of the `Referer` header those
  logs keep (`next.config.ts`), and signing out takes it off the tab's address. A link to a section the
  account can't open shows its opening screen instead, and says so. The profile
  is in no section (`SECTION_OF` has it as "profile", which is not a section):
  `mayOpen` lets everyone signed in open it, and it lights nothing in the nav.
  Your required tasks (`screen=tasks`) opens for everybody and is in no section. Parts of a
  link that its screen does not use, such as a filter it does not have, go from
  the address.
  A quote request's status is free text, so that list waits for its requests and
  then drops a status that no request has, except "new"; a customer with no
  record in the list goes the same way. The
  parameters are read
  and written with nuqs, without its hooks: they add history entries of their
  own, which would let Back pass the question about unsaved edits.
- **Moving around** (`use-screens.ts`). Each screen is an entry in the
  browser's history, so Back goes to the last screen and not out to the public
  site. The new screen's heading takes the focus and names the tab; until it has
  loaded, the tab has its section's name. Your required tasks opened at
  `optional-videos` passes it on to the heading of that list. Back and Forward reach the console
  before Next's router (`src/lib/first-popstate.ts`), so the router never swaps
  the page while a question is open, and reads out the new name. An open
  person or default list, and the week and person on Time, are entries of their
  own, so Back from one returns to the list. A reload stays on the same screen. If someone
  else signs in on the same tab, or the account can no longer open that
  section, the console shows the opening screen instead. A record that does not
  exist, or that the account can't read, shows "can't be shown" with a way back to
  its list (`RecordGone`). The two look the same on purpose. A required task
  says "This task isn't on your list." instead, for both. The link from a
  record back to its list has the filters the list was left with, also when it
  is copied or opened in a new tab.
- **Resources** (`resources.tsx`, `resource-form.tsx`, `resource-files.ts`). A
  list by topic. One form adds and edits. Its
  files are sent when it is saved, not as they are picked, with one progress bar
  and a Cancel; a save that fails afterwards does not send them again. Every box
  is locked meanwhile, since what is typed then would not be saved, and leaving
  asks first, since it cancels the upload. A file goes in
  parts, so a slow connection only takes longer. People it is shared with who are not offered any more, such as
  somebody deactivated, stay in the form with the reason and can be taken off. A cover
  is made into a JPG no wider than 1280px in the browser, which also drops where
  a photo was taken. A captions file has to start with `WEBVTT`; only the
  browser checks that. Deleting is the only question that asks for typing.
- **Unsaved edits** (`unsaved-changes.ts`). Job, quote, invoice, packing slip,
  customer, contact, settings and profile forms, a status picked but not updated, the time
  clock's add, fix and close shift forms, the job page's reason for taking
  someone off, the pay rate, the reason to reopen a week, the customer picked
  for a new invoice or packing slip, the resource form, the open default list, the page Give tasks, and the People
  screen's invite, name, role, supervisor, work type and override forms ask before the nav, Back, Sign out or closing
  the tab throws away what was typed. A form's own Cancel asks too, about that
  form only. So does approving a week, about a correction to its hours.
  If somebody else approves the week first, an open correction closes and the page
  says that it was not saved.
  Typing that is undone is not unsaved. If the only thing at risk is a save the
  server has not answered yet, the question says it is still being sent. If more
  was typed since, or another form is not saved, it says that part is lost. A save
  that lands after its person has left does not pull them to another screen.
  Archiving a quote, proposal, invoice or packing slip with unsaved edits asks
  too,
  and "Archive without saving" drops them. While they are still being sent it
  says that instead. Approving a week makes the same difference. The question
  goes away if somebody else archives the record first. Restoring keeps edits,
  so it asks only why. A quote request has none to lose. A customer or a job
  opens the screen below, so leaving its page asks as usual.
- **Archiving a customer or a job** (`archive-all.tsx`). Archive and Restore in
  its header open one screen that lists everything that goes with it, by kind,
  each with a link. Over the list are the counts, the unpaid money that leaves
  the totals and who is clocked in now. The reason is asked beside it. What
  stops it is listed first, with links, and then there is nothing to confirm.
  If something changes while it is read, the list stays and a note offers the
  new one. A record that went with its customer or job links there and has no
  Restore of its own. On a job this person can't open, it says to ask someone
  who can.
- **A change still on its way** (`SlowSave` in `shell.tsx`). After two seconds
  every screen says "Not saved yet. Keep this page open." until the server has
  it. Sending an invite or a reset link, or turning an account on, is not
  counted. The Time screen has its own words for a punch, and says only "Adding
  your location." while a location is added. With no connection a change waits
  only in the open page.
- **A closed record** (`ClosedNotice` in `archive.tsx`). An archived record and
  a void invoice say so over the page, with what to do to change it again for
  someone who may. A quote, proposal, invoice or packing slip says it too when
  this person loses the right to change it while it is open; someone who never
  had it gets no notice. If
  someone else closes it while you type in it, the notice takes the focus and
  the page shows what was saved. What was typed is kept out of sight until the
  record is open again, and the notice says so. A status picked but not updated
  is dropped when the record is archived or the right goes, and it says that
  too. On an invoice
  voided meanwhile it stays in the Status box, and Update status still applies
  it. The notice also says when the record can be changed
  again. An archived customer has the same notice, but stays editable, with the
  typing in its boxes.
- **A punch still being saved** (clock in or out, a break, a job switch) makes
  Sign out and closing the tab ask first, from any screen, because either could
  lose it. Until it is saved the punch card's buttons do nothing but keep the
  focus, and after two seconds the card says it is not saved yet and to keep
  the page open. Changing screens does not ask: the punch carries on, and a
  notice says so if it fails, or the question does if Sign out waits for it.
  Once a clock in or out is saved, Sign out still
  asks while its location is being added. Closing the tab asks only once that
  location is being sent, not while the phone is still finding it. Both are
  forgotten when somebody else signs in on the tab.
- **Signing out while something is being saved** (`signOutSafely` in
  `unsaved-changes.ts`). Sign out asks, and finishes by itself once everything
  is saved: a punch with its location, forms, uploads, and every step of a
  button that saves the form first, such as Make invoice or Download PDF. A
  button pressed with nothing unsaved does not make it ask. "Sign out anyway"
  ("Leave anyway" for a form or an upload) does not wait, but asks again if
  something else would be lost too. Staying, Escape or closing the question
  cancels it. Nothing else starts meanwhile. If something fails, nothing
  finishes by itself any more, and the question says what: a time clock change
  not saved, a time saved without its location, changes not saved, only some of
  them saved, or all of them saved but the next step not finished. Text typed
  while something else was being saved counts as not saved too, also when the
  page takes it away itself, such as a price that was billed meanwhile: such
  code calls `editsLost`. An invite or a
  PDF is a Convex action, which is not sent again after a lost connection, so
  then it says that the page can't tell if everything was saved; only a refusal
  from the server is a clear no. With no form or button still saving when they
  press Sign out, unsaved text is asked about as usual. A new action whose
  failure Sign out should tell goes through `trackAction`, and a button that
  does more after a save through `useWork` or `trackSave`. The wait is
  forgotten when that person is signed out.
- **Questions and notices are in the page** (`ask.tsx`), not the browser's own
  prompts, which a person can mute. An answer gives the focus back to the
  button that asked. A question goes away once its reason has, such as a save
  that finished (Sign out then finishes too), and none is left for the next
  person to sign in. A notice
  stays until it is read, in general words if somebody else may read it. Only
  closing or reloading the tab uses the browser's, because a page can't draw
  that one.
- **Asking why** (`useAskWhy` in `ask.tsx`, `reason-form.tsx`). Voiding, moving a
  status back, and archiving or restoring a quote request, quote, invoice or
  packing slip ask for a reason in the same kind of question (a customer or a
  job asks on its archive screen instead, with the same boxes). Archiving picks from a list, with a note that only Other needs;
  the rest is a line of text. The question stays until the server has taken the
  answer, so a refusal shows beside the reason and nothing typed is lost. When a
  status is refused because the total or status has changed, the message says to
  press Cancel, check it, then set the status again; Cancel clears the reason, so
  it has to be typed again. The question goes away when its screen is left, or
  when somebody else changes the status, archives or restores the record first.
  If its screen is left while the reason is being saved, the question stays
  until the server answers. When that save fails, a notice says so on the screen
  they are on by then, and the typed reason is gone. After signing out, the
  notice doesn't show, or only says that a change may not have been saved.
  `failedAway` words the notice, so give it the name of what was being changed.
  The one about a status also goes when this person loses the right to change the
  record.
  The page then says what changed, and if anything was typed, that the reason
  was not saved. After a status
  change the pick and the reason are kept, unless the status picked is the one
  they set, and Update status asks again if it needs to. The rules
  are the server's (docs/admin-rbac-jobs.md, "Reasons and history").
  Closing somebody's required task asks in the same kind of question, with a
  form of its own (`close-task.tsx`,
  [onboarding-close-task.md](onboarding-close-task.md)).
- **Asking for the password** (`password` of a question in `ask.tsx`,
  `password-form.tsx`). `useAskHere` asks it and drops it when its screen is left.
  A password that isn't taken empties the box and the question stays. Any other
  answer closes it, and the screen that asked shows what came of it. If that screen
  is gone by then, a failure is told in a notice, which `failedAway` can word.
- **Signing out with no connection** clears the tab at once, and Convex ends the
  session on the server when the connection is back. If the tab is closed
  before that, no copy of the token is left on the device, and the session runs
  out within 12 hours.
- **Buttons that save or create** for customers, jobs, quotes, invoices,
  packing slips, resources, the profile, timesheet changes (approve, reopen, close shift, add, fix and
  remove hours) and the job page's crew run through `useWork` (`use-work.ts`):
  a double click does the work once, and a failure shows as text beside the
  button. While it runs the button is `ariaBusy`, not `disabled`, so it keeps
  the focus. The People screen, the punch card and the pay rate handle their
  own buttons.
- **A double click presses one button** (`double-click.ts`), on every screen.
  When the first click opens a screen with another button in the same spot, the
  second click is dropped, up to a second later. A button marked
  `data-harmless` is let through: it only opens something, or it has an undo.
- **After a save** the boxes of a job, quote, invoice, packing slip, customer or
  contact show what is stored, except one typed in while it ran. A save sends
  only what was changed (`changedSince`, `useBoxes`), so a page left open shows
  somebody else's later change and does not save over it. The exception is a tab
  opened before an update. It sends all its lines, and boxes it did not change,
  so it can save over what somebody else changed or added since. A line it
  matches keeps its id. Lines are compared box
  by box (`edited-lines.ts`, `convex/lib/mergeLines.ts`): the browser sends its
  lines and those it started from, and the server puts the difference into the
  lines stored by then. Two people can change different lines, or different boxes
  of one line. When two people change the same box, the form says that somebody
  else changed it, and to what when that is short (`clashes.tsx`, `useClashes`).
  The same goes for a line one of them removed and the other changed, and for the
  status of a quote or invoice, which says what it was too (`assertStatusSeen`).
  The server refuses a save sent before its page could show such a change (`assertSeen` in
  `convex/lib/boxes.ts`, `linesToStore`): each save says what its boxes and
  lines were (`were`, `linesWere`). A second save, sent with the note on the
  page, goes through and puts this person's change in place of the other. A
  line the other person removed is put back by saving, unless Remove is pressed. A box that
  changes while its save runs is judged when that ends: after a save that went
  through, its own value is not somebody else's, and after one that failed, the
  note names what they stored. A refusal about lines names up to three of
  them and counts the rest. Who gets a customer's invoices is saved with the
  contact, and ticking it is refused the same way (`customers.updateContact`).
  The note about boxes and lines is beside the Save button (`SaveNews`), above
  it in a form that Enter saves. The one about a status is under Update status,
  and why a save failed is beside the button that was pressed. A new
  status saves what is typed first, as its own save, and says why that failed
  under Update status, or in the question if it asks why. If somebody else changed
  the same boxes or lines, Update status says so before it is pressed, as it saves
  over them. Download PDF saves first too, and says why under its own button. The
  page scrolls to the reason, and back to it when a later note moves it (a note
  about a box or a line, or for Update status the note about the status),
  unless the person had scrolled away from it, or is by then in another box, or
  has changed what is in the one they were in (`useFailureInView`). When the
  first scroll takes the button that was pressed, or the box Enter was pressed
  in, more than two pixels off the screen, the focus goes to the reason. It also
  goes there when that scroll takes more than half of another button, link or
  slider that has the focus off the screen, if at least half of it showed before.
  The reason goes away once nothing is left to save (`useClearedOnceSaved`), except
  why a status was refused: that stays while the status picked is not saved. If
  the reason had the focus when it went, and no note about somebody else's
  change is left, the focus goes back to what had it. The page scrolls to
  that if it is off the screen, unless the person had scrolled away from the
  reason. While a save of a quote, invoice or packing slip runs, the pressed
  button is `ariaBusy` and the others that save are `ariaDisabled`, so a second
  save can't overtake the first; Download PDF then says to wait. When somebody
  else adds or removes lines the page says so, and if the line with the focus
  went, the line now in its place takes it. A stored line with a quantity or
  price that can't be used is not in the total; the page says which by the
  numbers over the lines, and reads it out when the person leaves them. While
  the document can't be changed or its price is locked, the line counts as it is
  saved, so the page shows the saved total, the same one its PDF has when one can
  be made. A box
  put back to what is stored is no longer an edit, and neither is one that only
  reads differently, such as 10 for 10.00. A job or contact form stays open
  after a save if something was typed while it ran.
- **Removing a line** from a quote, invoice or packing slip shows Undo remove
  (`removed-lines.tsx`), which puts the lines back one at a time, the last one
  first, until the page is left. A line that is back already, such as when the
  edits were dropped, is not offered. A line comes back as it is stored by
  then, plus what was typed in it. One that is no longer stored comes back as it
  was when removed. While a quote, proposal or invoice can't be changed, the note
  and its Undo are out of sight. On a packing slip they are while this person may
  not change it. The empty line of a document with no lines is
  only on the screen. It is stored only once it has a description, or on a
  packing slip a part number or a description.
- **Milestones** (`milestones.tsx`). A part of a proposal's form, given to the
  editor in `extras`, so it is saved, checked and dropped with the lines. Each
  milestone has a name, a share of the total with tax, when it is due in the
  shop's own words, and days to pay. The price is split by percent or in dollars,
  and switching works the shares out again. Under them the page says whether they
  come to the price: in dollars what to add or take off, and by percent what
  they add up to. A draft saves without that; Sent and
  Accepted save what is typed first, and are refused until it is right: the focus
  goes to the box at fault, the last share when they do not add up. The one
  exception is an Expired proposal with a new date: that date sets it to Sent by
  itself, so nothing is saved first. Move
  up and Move down keep the focus on the button. Removing one has the same undo
  as a line. Unlike lines, milestones are compared as a whole, because half of
  each would not add up: when two people change them, the form says so, and
  saving puts this person's milestones in place of the other's. As with lines, a
  save sent before its page could show the change is refused. Characters the PDF
  can't print are not taken. Once the proposal is accepted, each row
  has "Invoice this", which saves the form first and opens the new invoice; a
  billed row shows the invoice's status and links to it. If it is refused, that row
  says why (the save block does if the milestone is gone). A Billing card gives what
  is paid, billed but not paid, and left to bill, each with its percent of the
  price, under one bar (`SplitBar`) whose colours mark the rows, and drafts in a note under it, as they are not billed until sent. While a
  milestone has an invoice, a draft too, the editor's `priceLocked` shows the lines,
  milestones and terms as text and says why (a share in dollars is left out, as the
  amount under it is the same); the rest of the form still saves, and the PDF is
  still made, also with a saved line that breaks a later rule. Lines, milestones
  or terms typed before somebody else billed one are dropped, and the page says so. An invoice for a
  milestone is locked the same way.
- **Terms** (`terms-fields.tsx`). A proposal's other part. "Write my own terms"
  swaps the six boxes for one, and the boxes keep their text for when it is
  turned off. A box is two lines tall and, where the browser supports it, grows
  as it is written. Characters the PDF can't print are not taken, nor is text past
  the limit: the form says so, and the cursor stays where it was. The Name and
  "When it is due" boxes of a milestone do the same with such characters. A
  non-breaking space, as pasted from Word, becomes a normal one. Setting a
  proposal to Sent or Accepted with its own terms blank moves the focus to that
  box. Each box is its own change: when two
  people change the same box, the form says so, and saving puts this person's
  text in place of the other's. As with lines, a save sent before its page could
  show the change is refused. A change that does not say what it was typed
  over is refused.
- **Settings** (`settings.tsx`), for people who hold `settings.shop`, in the
  account menu and not among the sections. Who also has `onboarding.manage`
  gets a section "Onboarding" first, with a row "Progress" that leads to the
  Onboarding page and the same rows as "Set up" there
  (`docs/onboarding-default-lists.md`). The section "Proposals"
  has the terms and days to pay that new proposals start with, in the same boxes. Changed
  terms leave a proposal that exists already as it is. Changed days to pay fill
  in milestones added from now on, on any proposal; milestones already there
  keep theirs. A History card under them lists the newest changes: who, when,
  which terms boxes changed, and the days to pay from and to.
- **Profile** (`profile.tsx`), for everyone signed in, also with no section to
  open, in the account menu and not among the sections. People change their own
  name and phone there, and read their email, role, job title, supervisor and
  hire date, or "Not set". With an optional video open, a card over that leads to
  it ([onboarding-giving-videos.md](onboarding-giving-videos.md#what-an-optional-one-changes)).
  It asks the server only for `people:myProfile`, `people:updateMyProfile` and
  `onboarding:mine`, which go by the session, so it never says whose details it
  wants. A save sends only the boxes that changed; the
  same phone number with other punctuation is no change. A refused name or
  phone names its box (`field`) and shows under it. Any other refusal, such as
  too many changes in an hour, shows above Save changes. What was typed stays.
- **Dates.** Every date box in the console is a `DateField`
  (`src/app/admin/date-field.tsx`). The rules for what a date may be live
  in `convex/lib/dates.ts`, written with zod and run again by the server
  function that stores the date; `date-field.tsx` itself only spots a
  half-typed date (the form holds `HALF_TYPED` for it, so it is unsaved and
  refused like any other bad date), decides when a problem shows, and moves the
  focus. A
  date must be a real calendar day in a year from 2000 to 2100. On top of that: a permission override's expiry
  cannot be in the past, a quote cannot expire before its quote date, an
  invoice cannot be due before its invoice date, and a job cannot be due
  before it starts. A problem shows under the box, in place of its hint, once the box is left or its
  Save, Download or Update status button is pressed, never while a date is being typed, and the
  first box with a problem takes the focus (`useDateGate`). The message stays
  until the date is right. A `<form>` that holds a date box is
  `noValidate`, so the browser's own bubble does not run first. On quotes, invoices,
  jobs and packing slips a date is checked only when it changes, so a
  record saved before these rules can still be saved; the time clock and
  permission overrides check on every save. The one exception is a quote's
  valid-until date, which the server checks on every save. An invoice's due date
  cannot be left empty. A quote's valid-until date can, for a price with no last
  day. Safari shows today's date in an empty date box, so that box says "No end
  date" under it (`empty`), and "Remove end date" empties it, since a phone's
  picker may have no way to (`remove`). The Status box offers Expired only on a
  quote with no last day, once it is sent. Saving a date on an expired one makes
  it Sent again, and the page says so unless that date has passed. The server accepts a hire
  date back to 1950; no form sends one yet.

## Pieces

| File                             | What                                                                                                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/admin/tokens.css`       | Design tokens: type scale, 4px spacing, radii, motion, and light and dark colors. Every token is `--adm-*`.                                                                                   |
| `src/app/admin/admin.css`        | Every console style, built on those tokens, except a few fixed colors, such as those of videos and the required-video player. It re-skins the shared `ds` components inside the console only. |
| `src/app/admin/layout.tsx`       | Loads the console's faces (Geist, Geist Mono, Geist Serif) from the `geist` package.                                                                                                          |
| `src/app/admin/nav.ts`           | The one list of sections. The sidebar and the phone drawer both render from it, without Settings.                                                                                             |
| `src/app/admin/account-menu.tsx` | The account button, and the menu card it opens.                                                                                                                                               |
| `src/app/admin/shell.tsx`        | `AdminShell`, `PageHeader`, `TitleBlock`, `StatStrip`, `Money`, `Stamp`, `StatusMark` and the in-between states.                                                                              |
| `src/app/admin/charts.tsx`       | `ChartCard`, `Headline`, `BarRows` and the other parts of a chart. No chart library.                                                                                                          |
| `src/app/admin/figures.ts`       | `splitMoney` and `formatDay`, the rules behind the figures.                                                                                                                                   |

Everything is scoped under the `.adm` class. The public site's tokens and
components in `globals.css` are not touched, so a console change cannot leak
onto the marketing pages.

## Layout

- **Phone (under 900px):** a top bar with a menu button, the business name
  and the person's initials. The menu button slides the sidebar in as a drawer,
  with the same grouped sections as on desktop, so a phone holds as many
  sections as the desktop does.
- **Desktop:** the same element is a full-height sidebar. In a short window its
  sections scroll and the account button at its foot stays. With no room for
  two sections, all of the sidebar scrolls.
- **Account menu:** the initials on a phone, and the whole foot of the sidebar on
  a desktop, are one button (`account-menu.tsx`). It opens a card with the
  person's name and role, Profile, Settings for those who hold `settings.shop`,
  and Sign out. This is the only way to all three, so the button is there
  for everyone signed in. The focus starts on the page they are on, or else on
  Profile. Someone with no name on file is "No name yet", with a figure in place
  of the initials. On Profile and Settings the button has the accent bar.
- **One at a time:** on a phone, opening the drawer closes the account menu and the
  other way around. Escape, a press beside it, the same button or picking
  something closes either, and the page behind is inert while one is open. On a
  desktop the sections stay in use, and the menu, which can cover them, closes
  when one is chosen or reached with Tab. The account menu
  also closes when the window crosses 900px, either way.

There is one nav element, not two, so each section is a single link for
screen readers and for the e2e suite. The account menu is only on the page while
it is open. The current section has
`aria-current="page"` and a short accent bar at the rail's edge.

## Adding a section

1. In `nav.ts`, set the section's `ready: true` and list every permission it
   needs in `needs` (from `convex/lib/permissions.ts`). The console shows a
   section only when the viewer holds all of them. Hiding is a convenience:
   the server checks every call itself regardless. Add the
   role's expected sections to `nav.test.ts`.
2. In `links.tsx`, add its views to `View`, map them in `SECTION_OF`, which
   gives them an address, and list any one-record view in `RECORDS`. A view
   mapped to `null` is in no section and opens for everybody signed in. Then, in
   `admin-console.tsx`, add the screen and give the section its landing view in
   `HOME_OF`.
3. Build the screen from these pieces:
   - `PageHeader`: a title, a meta line, and an optional back link and aside.
   - `TitleBlock` for a record's particulars.
   - `admin-card` sections.
   - `FilteredList` (`filter-bar.tsx`) around a list, with its entry in `LISTS`
     (`list-filters.ts`).
   - `admin-list` / `admin-row` ledgers, with amounts in `Money`.
   - `LoadingState` / `EmptyState` for the in-between states. A screen that
     throws is caught by the shell and shows `ErrorState` with a retry. Put
     `ScreenBoundary` around a part that should fail by itself, with `quiet`
     when it should just go away, or `fallback` for a message of its own.

The console opens on a section picked by role (`OPENS_ON` in `nav.ts`):

| Role      | Opens on |
| --------- | -------- |
| Employee  | Time     |
| Manager   | Jobs     |
| HR        | Time     |
| Owner     | Overview |
| Developer | Jobs     |

If an override hides that section, it opens on the first one in nav order.
An account with no open section gets an empty state that describes the
account, not the reader: the console's copy names the business's state and
never says "you".

Someone with open required tasks has a card over that first screen, or over the
empty state, that leads to Your required tasks. On the day they finish the last
one it says so instead, and leads nowhere. On a phone HR has a row to the
Onboarding page under that card, with [how many people aren't
finished](onboarding-progress.md#the-screen).

## Rules the styles keep

- The accent (`--adm-accent`) always means something: the primary action,
  the current section, overdue money, late tasks, new requests, links and
  focus. It is never decoration.
- There are no labels stacked above headings. Context goes in the meta line
  under the title, or in the title block.
- Money is set by `Money`: a light currency mark, tabular figures and quiet
  cents. The cents shrink only in big figures, so nothing drops under 13px.
- Statuses in progress are small squared tags. A sent invoice past its due
  date reads "overdue" in the accent. Paid and void are stamps, and void
  invoices are struck through. A void or archived record is off the list
  until it is asked for, and is never counted in the list's figures.
- Touch targets are at least 44px on phones. Text contrast is at least 4.5:1
  in both modes; axe checks it in `tests/e2e/admin.spec.ts`. The outline of
  a box, checkbox or quiet button (`--adm-control-edge`) is at least 3:1
  against what is around it in both modes.

## Screenshots

`make screenshot` takes `SCHEME=dark` and `CLICK="Quote requests|/Jesse Ward/"`
(links or buttons to press, in order, by accessible name; `/.../` is a regex).
A console view can also be opened by its own address:
`make screenshot ADMIN=1 URL="/admin?screen=quotes"`. `CLICK="/^Account/"` opens
the account menu. `make screenshot` reuses one signed-in session, so a batch of
shots does not trip the login rate limit.
