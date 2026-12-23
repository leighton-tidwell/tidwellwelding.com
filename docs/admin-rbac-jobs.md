# Admin: roles, jobs, customers and the time clock

Status: spec, agreed 2026-11-24. Built in the PRs listed at the end. Anything marked **(assumed)** was a default picked without an explicit answer; change it here before the PR that builds it.

## Goals

- People get accounts the way an HR team would issue them: created by someone with the right role, set up through an emailed link, re-sendable on demand.
- Everyone sees only what their role and assignments allow, and the server enforces it. The UI hides what you can't use, but hiding is never the control.
- A **job** is the unit of work. Quotes, assignments and hours hang off a job, as do most invoices and packing slips; an invoice or packing slip can also be made for a customer alone. Every job belongs to a **customer**.
- Employees clock in and out from a phone. HR and the owner can correct time, with every correction audited.

## Roles

Fixed roles, defined in code (`convex/lib/permissions.ts`). A role is a named set of permissions; the set lives in code so it is reviewed and tested like any other logic.

| Role      | Who                      | Sees and does                                                                                                                                       |
| --------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Developer | Leighton                 | Everything, plus system tools. Super admin. Only a developer can grant this role.                                                                   |
| Owner     | Eric                     | Everything in the business, including all money: quote pricing, invoices, payments, wages.                                                          |
| HR        | Office / people admin    | People: create, invite, deactivate, set role (up to HR), set supervisors, wages, every timesheet and its edits. No job dollars.                     |
| Manager   | Crew lead                | Jobs they manage or that their reports are on; assign their reports; see and approve their reports' time. No dollars or wages.                      |
| Employee  | Welder, fabricator, etc. | Jobs assigned to them (scope, drawings, files, site contact, notes); their own clock and timesheet. No dollars, website request or contact history. |

Money is its own permission (`financials.read` / `financials.write`). Only Owner and Developer hold it by default, so it can later be granted to one trusted manager through an override without inventing a role.

### Permissions

`users.read`, `users.invite`, `users.manage`, `roles.assign`, `overrides.manage`, `supervision.manage`, `wages.read`, `wages.write`, `time.own`, `time.read.team`, `time.read.all`, `time.approve.team`, `time.edit.all`, `jobs.read.assigned`, `jobs.read.team`, `jobs.read.all`, `jobs.write`, `jobs.assign`, `businesses.read`, `businesses.write`, `quotes.inbox`, `financials.read`, `financials.write`, `settings.shop`, `resources.manage`, `system.developer`.

### Per-user overrides

Yes, this is still proper RBAC: roles carry the defaults and a small, audited set of exceptions sits on top. It is the same model GitHub and most cloud consoles use. The rules that keep it from turning into per-person permission soup:

- An override is a **grant** or a **deny** of one permission for one user, with a required reason, who set it, and an optional expiry.
- Deny beats grant; the effective set is `role ∪ grants − denies`.
- You can only grant a permission you hold yourself, and only to someone below you.
- `system.developer` and `roles.assign` above HR are never grantable by override. Neither is `time.edit.all` for a worker or an account with no role: workers never change recorded time. A grant saved earlier has no effect and can be removed, and a role change into or out of such a role removes it, so it never starts to work later.
- Overrides show on the person's profile, so nobody has hidden powers.

### Scope

A permission says _what kind_ of thing you can touch; scope says _which rows_. Every Convex query and mutation goes through one helper, `requireAccess(ctx, permission, resource?)`, which resolves the session, the effective permissions, and the row scope (own, team, all). No handler reads `ctx.db` for admin data without it. "Team" means the manager's direct and indirect reports in the supervision tree that HR maintains.

## Accounts

- `adminUsers` grows into the user table: `name`, `role`, `status` (`invited`, `active`, `deactivated`), `supervisorId`, `phone`, `title`, `hiredAt`.
- Creating a user sends a **set-password link** by email (Resend, already wired). The link lasts 72 hours and is single-use; the existing `setupTokens` table gains a `purpose` (`invite`, `reset`). No emailed temporary passwords: a link is safer and does the same job.
- Names are set at the invite and can be changed on the People screen (`people:setName`, needs `users.manage`): your own, or that of someone below you. A name needs a letter and may hold only letters, digits, spaces and `. , ' " - ( ) & /`, and may not mix Latin letters with Greek or Cyrillic letters, since some look the same, so no account can be named to read like another. A title or phone number may not hold control or invisible characters. The first accounts were made without one. Until it is filled in, screens workers can open say "Unnamed" and the role, like "Unnamed owner", never the sign-in email (`convex/lib/names.ts`); the payroll CSV does the same.
- HR or the owner can re-send the invite or send a reset at any time. Re-sending burns the older link.
- Deactivating someone, or changing their role, revokes their sessions immediately.
- Sign out ends that session on the server as well as in the tab. If the server can't be reached, the tab still signs out, and the session ends when the connection is back. If the tab is closed before that, the session expires 12 hours after it began.
- Every change to a person, role, override, supervisor or wage goes to `auditLog` (actor, action, target, before, after, at). That includes sending an invite or reset link and setting a password from one; a change made from the CLI or a migration has no actor.
- There is one gate for admin data, `requireAccess` (and `requireSession` for "who am I"). No session-only check exists alongside it, so nothing can skip the role and status checks.
- Access is **deny by default**: an account with no role cannot sign in and every admin call refuses it. There is no fallback role.
- The accounts that predate roles get theirs from `people:assignMissingRoles`, which the production deploy runs straight after `convex deploy` and before the new Worker goes live. The business's own address (`src/lib/business.ts`) becomes **Owner**; the address in `ADMIN_DEVELOPER_EMAIL`, an env var on the Convex deployment, becomes **Developer**. Personal addresses stay out of the repo. Any other account without a role stays locked until an owner assigns one. It never changes a role that is already set, so it is a no-op on later deploys. Developer is seeded locally.
- `role` stays optional in the schema until that has run in production, because Convex rejects a schema that existing rows don't match. Making it required is a follow-up.

## Customers and contacts

- A **customer** is who the shop works for and bills: a company or an individual (`customers.kind`). There is one record for each, with its billing address, shop-only notes and status (`active` or `archived`).
- **Contacts** (`contacts`) are the people at a company: name, job title, email, phone, active. An individual is their own contact, so their phone and email sit on the customer itself. Their documents print no ATTN line, and no CUSTOMER PO # label unless they gave a PO.
- A company has one primary contact and may have a separate billing contact. Each job can name its own point of contact.
- Who a document is addressed to is worked out when it is read (`addressee` in `convex/lib/customers.ts`), never copied onto the document. An invoice goes to the billing contact if there is one. Quotes, packing slips and every other invoice go to the job's contact, then the customer's primary. A job that belongs to another customer is left off the document, so its contact and number never print there. A corrected phone number therefore shows on the next print, past documents included (#86 is about freezing that once a document is sent).
- Changing a primary contact, on a customer or a job, writes a `contactHistory` row: `subjectType` (`customer` or `job`), `customerId`, `jobId` on a job's own rows, `fromContactId`, `toContactId`, `changedBy` and `changedAt`. The first primary is logged as a change from nobody. The customer page lists both kinds and says which ones were on a job.
- Contacts are deactivated and customers are archived, never deleted, so history keeps its names. The primary can't be deactivated, and an inactive contact can't be made primary.
- Reading a customer, its contacts and history needs `businesses.read`; every change needs `businesses.write`. Without `financials.read` the customer page gets no quotes, no invoices and no billed total (`null`, not an empty list). Money totals come from `convex/lib/financials.ts`, so they are worked out in one place. Packing slips appear only with `jobs.read.all`, the slip screen's own gate.

## Jobs, quotes and invoices

One job runs in this order, and each step can also be started by hand:

1. **Quote request** (`quoteRequests`): what a visitor sent from the website, with the AI's rough estimate. "Save as customer" saves the customer and opens a `lead` job. "Make quote" needs the customer saved first, and opens the job if the request has none.
2. **Job** (`jobs`): number, customer, title, status, manager, point of contact, site address, dates and a free-text scope its crew reads. It has no PO: that belongs to each quote and invoice.
3. **Quote** (`shopQuotes`): always on a job. It keeps its own lines, PO, quote date and valid-until date. One made from a request starts as a draft with the AI's tasks as labour lines at the shop's rate; the dollar range and open questions show beside the form and are never copied onto it.
4. **Invoice** (`invoices`): made from a quote, a packing slip, a job, or on its own for a customer. Made from a quote, it copies the lines, tax, discount and PO. The quote's notes stay behind, since they are about the offer.
5. **Packing slip** (`packingSlips`): made from an invoice (which passes on its PO), a job, or on its own. Made from an invoice, it ships to the job's site address when there is one, else to the customer's address.

Records point at their customer, contact and job. Lines, prices and PO are copied, because an invoice may differ from its quote. The invoice gets its own dates.

- **Numbers** (`convex/lib/documentNumbers.ts`): a prefix and the Central Time date. `TSWS-J-122126` is a job, `TSWS-Q-122126` a quote, `TSWS-122126` an invoice, `PS-122126` a packing slip. The second one of a day gets `-2`.
- **Quote status**: `draft`, `sent`, `accepted`, `declined`. A sent quote past its valid-until date reads as "expired". **Invoice status**: `draft`, `sent`, `paid`, `void`; a sent one past its due date reads as "overdue". Both "expired" and "overdue" are read off the dates and never stored (`convex/lib/documentStatus.ts`). Paid means paid in full: the payments line equals the total and the balance is zero, or it is more than the total and the difference shows as a credit. A paid invoice's total can't change: set it back to `sent` first, or bill the extra work on a new invoice. There is no box for a part payment.
- **Job status**: `lead`, `quoted`, `won`, `in_progress`, `complete`, `invoiced`, `closed`, `lost`. A new quote moves a `lead` job to `quoted`, and an accepted one moves it to `won`. An automatic step never pulls a job back.
- **Archiving** (`archive:set`, `convex/lib/archive.ts`). Quote requests, jobs, quotes, invoices and packing slips are archived, never deleted: the row and its number stay, with who archived it and when. An archived record is left out of every list, total and picker, shows only under the list's "Archived" filter, and can't be changed until it is restored. A void invoice is left out the same way, shows under "Void", and can't be changed until its status is set back; its PDF can still be downloaded, is headed VOID INVOICE and says nothing is due. No PDF is made of an archived record. Whoever may change a record may archive it: `quotes.inbox` for a request, `jobs.write` for a job (in the caller's read scope), `jobs.write` and `jobs.read.all` for a packing slip, `financials.write` for a quote or invoice. A sent or paid invoice is voided instead. A quote can't be archived while a live invoice bills it, nor a job while someone is clocked in to it. Voiding or archiving an invoice frees its quote to be billed again, and the old one can't then be restored beside the new one; a second quote for one request, and a second live invoice for one packing slip (`packingSlipIds` on the invoice), are refused the same way. When a voided invoice shipped on several packing slips, each slip can be billed on its own, unless that invoice was itself made from a slip: then billing any one of its slips bills them all. Two invoices that were each made from a slip (`fromPackingSlipId`) may bill the same quote, but not beside an invoice made from the quote itself: while one of them is live, billing the quote is refused and names it. A new job, invoice or packing slip started directly for an archived customer is refused. Work already on file can still get quotes, invoices and packing slips, and linking a website request to that customer still makes a new lead job and can make a quote. Nothing new can be started on an archived job. Archiving, restoring and changing an invoice's status each write an `auditLog` row with who, when, before and after. Archiving a job does not archive its documents.
- **Access.** A job's reads go through `requireWidest`, the widest of the three job permissions the caller holds (`inScope` in `convex/lib/access.ts`): `jobs.read.assigned` is the jobs the caller is on now; `jobs.read.team` adds the jobs they manage and those whose current crew reports to them; `jobs.read.all` is every job. Past crew lose the job.
- Writes that name a job check it too: editing one needs `jobs.write` and the job in the caller's read scope, and starting a quote, invoice or packing slip on it needs the job in scope as well. A job page returns `quotes: null` and `invoices: null` without `financials.read`; packing slips (no prices) and the site contact show to everyone on the job.
- **PDFs** are made on each download from what is saved, returned to the browser and not kept in storage.
- **Crew** (`jobAssignments`): who is on the job, assigned by whom, from and to. Taking someone off stamps `to` and `unassignedBy`; rows are never deleted. Taking someone else off while they are clocked in to the job needs a reason (`needsReason` on the crew row), because it changes their time. Assigning needs `jobs.assign`. A caller with `jobs.read.all` may move anyone on staff; one with team scope may move only themselves and their reports. Deactivated people can't be assigned; invited people who haven't set a password yet can.
- Drawings and files on a job are not built yet; they need their own upload flow.
- The job page's Hours card comes from `timeClock:jobHours`: the total, each person's hours, and the days and times behind them, for billing. Only people whose time the viewer may read are listed or counted in the total. `jobs:assignedTo` lists the jobs a person is on now (the caller by default, or `userId`), cut to the jobs the caller may read.

## Resources

- A **resource** answers one "How do I...?" question: a video, a PDF or a link, with a topic (`convex/resources.ts`, `convex/lib/resources.ts`). Assigned training, progress and employee documents are not part of it.
- **Who sees one.** Anyone who can manage resources (`resources.manage`: owners, developers and HR, unless an override says otherwise) sees them all. Everyone else sees one only if it is shared with their role (Employees, Managers) or with them by name. New ones are shared with nobody. Someone with nothing to see has no Resources in the sidebar. A resource that is hidden, deleted or never existed gives the same answer.
- **Files** come through `/resources/<id>/<part>?pass=...` on the Convex site address (`convex/http.ts`), which checks the person's access again each time, so a copied file address stops working when their access or the pass ends. A pass comes from `resources:openFiles`, belongs to one session and lasts an hour. An open page keeps renewing the same one, so a playing video keeps its address: a copied address can work for up to 12 hours, until that session ends, while a page stays open. Storage ids are never sent to the browser. The answer to a refusal is always 404.
- **Deleting is for good**, unlike a job or an invoice: the row and its files go at once. The person types the resource's name first, and the server checks it. Adding, changing and deleting each write a line to `auditLog`, which keeps what every box and file was, before and after. The typed name matches with straight or curly quotes, long or short dashes and any spacing.

## Time clock

- A **shift** is one clock-in to clock-out. Within it, **time entries** say what was worked on: a job (kind `job`, with its `jobId`) or shop time (`shop`). Switching closes one entry and opens the next. Back from a break returns to the job worked on before it; the server works this out (`myDay.resume`), so a reload or another phone resumes the same way, and the person may pick shop time or another job instead. New time goes on a job only while the person is on its crew and the job is not closed or lost (`timeClock:myJobs` is the punch card's list). Taking someone off a job moves their running time on it to shop time at that moment, and writes a `timeEdits` row with the reason and who did it (nothing is written when people take themselves off, which is the same as switching); time already recorded stays, and a break resumes on shop time. Job time and shop time both count as worked hours.
- A correction (`timeClock:editEntry`) can also move an entry between shop time and a job, or between jobs, but only to a job the person has been on at some point (`timeClock:jobsOf`); breaks stay breaks. The `timeEdits` row always records what the time was on before and after, and the timesheet names both sides of a move, for example "from Shop time to TSWS-J-122126". A correction that changes nothing is refused, so the trail only holds real changes. The night the clocks go back, 1:00 to 1:59 AM comes twice; the form asks which one was meant (`repeatedTime` in `convex/lib/dates.ts`) and never guesses.
- Hours nobody punched are added by hand (`timeClock:addEntry`) as a shift with no punch locations. Time that was never worked is removed (`timeClock:removeEntry`). Both follow the same rules as a correction: HR or the owner only, never their own time, never in an approved week (every week the time touches, before and after the change, must be open), at most 24 hours in one entry, at most 24 hours of work in one shift, breaks aside, no overlap, a job only if the person has been on it, and a reason every time. A shift already past 24 hours can still be corrected step by step, as long as no step makes it longer. A break can be added back only inside a shift, between two times worked, and joins that shift. A reason needs at least three letters or digits and is at most 500 characters (`convex/lib/reason.ts`). The `timeEdits` row has no `before` for added time and no `after` for removed time, so the trail outlives the entry. A start typed as the minute of the punch before it begins at that punch, so the seconds the timesheet hides never read as an overlap. Removing the first or last stretch of a shift also takes that punch's location off the shift; the `timeEdits` row keeps it, and the timesheet shows it there. A correction or removal sends the entry as it was when the form opened (`seen`), and is refused if someone else has changed the entry since, so two people never undo each other unseen. The timesheet lists each correction with its reason, who made it and when. Workers have no way to change time, only to punch.
- Time recorded by the seed may also go only on a job the person has been on.
- **(assumed)** Unpaid breaks are entries of kind `break`.
- **(decided)** The device's GPS position is saved at clock-in and at clock-out, and only then. A web page can't follow a locked phone through the day, so there is no tracking during a shift. That would take a native app with background location. The punch is sent on the tap and takes the time the server gets it, so an offline punch is timed when the signal returns; the punch card says so while it waits. It keeps the location from the tap, unless saving took over a minute; then the phone is asked again, so the place belongs to the recorded time. The location is added when the device has it (`timeClock:addPunchLocation`: own punch only, within 5 minutes of the real punch even if HR has corrected the time since, and never over one already recorded). The server records how long after the punch it came, and the timesheet shows that from about a minute up, for example "added 4 min after the punch". A denied prompt, a timeout or no signal never blocks a punch: the shift records why the location is missing, or "No location sent" if it never arrives in time (page closed, signed out, or over 5 minutes). Impossible coordinates are refused. Locations are visible to whoever can read that person's time (themselves, their manager up the chain, HR and the owner). Each one links to a map with its accuracy.
- **(assumed)** A shift still open after 12 hours is flagged for the manager and HR instead of being closed silently.
- **(assumed)** Weekly timesheets: the manager approves their reports' week; HR can edit any entry. Every edit needs a reason and writes a `timeEdits` row with before and after (added time has no before, removed time no after). An approved week is locked unless HR reopens it.
- **(decided)** A week can be approved only once it has ended, so approval never locks someone out mid-week, and only when no stretch in it is still open or longer than 24 hours, and no shift in it holds more than 24 hours of work, which HR corrects first. Approvals and reopens are kept as a history that shows who and when, never overwritten. HR closes a shift someone forgot to clock out of (`closeShift`), with a reason that goes in the edit trail and at most 24 hours after the running stretch began. Nobody corrects, closes or reopens their own time.
- **(assumed)** HR keeps an hourly pay-rate history per person (`payRates`, effective-dated) and exports a weekly CSV with regular and overtime hours for payroll. Its last column, `week_approved`, says yes or no, so nobody pays a week that is still open without seeing it. Wages need `wages.read`. A new rate takes effect from the Monday that starts the next pay week (or that day, if it is a Monday), so no week is paid at two rates. A rate that would change the pay of an approved week is refused until that week is reopened; filling in a rate where none was set is not. Of two rates that start the same day, the one set last counts. Overtime is paid at 1.5× the week's rate in the CSV.

## Admin console redesign

Runs alongside the backend work. A new shell for `/admin`: responsive navigation (sidebar on desktop, a top bar with a menu drawer on phones), a design-token layer in `src/app/admin/`, and the existing screens restyled on it. Direction: professional, quiet and distinctive, not a stock dashboard template, following the taste-skill guidance and the `impeccable` skill. The employee clock screen is designed phone-first.

## Environments

All of this is built and tried against the per-worktree local stack (`make dev`, `docs/local-stack.md`), which has its own self-hosted Convex and fake email. No work in these PRs points at the production Convex deployment, runs `convex deploy`, or touches `.env*` files. Production gets the schema and migrations only by merging to `main`.

## PRs

| #   | PR                      | Depends on | Contents                                                                                                          |
| --- | ----------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------- |
| 1   | RBAC core and accounts  | —          | Roles, permissions, overrides, `requireAccess`, user fields, invite/resend/reset email, audit log, People screen. |
| 2   | Businesses and contacts | —          | `contacts`, `contactHistory`, customer page. (Its `businesses` table has since been folded into `customers`.)     |
| 3   | Admin shell redesign    | —          | Design tokens, responsive nav, restyle of existing screens.                                                       |
| 4   | Jobs                    | 1, 2       | `jobs`, assignments, links from quotes/invoices/slips, scoped job queries, job hub.                               |
| 5   | Time clock              | 1, 4       | Shifts, entries, GPS at each punch, phone clock screen, edits, approvals, pay rates, CSV export.                  |

1, 2 and 3 run in parallel; each touches `convex/schema.ts` in separate tables, so merges are additive. Splits are allowed to be refactored later.
