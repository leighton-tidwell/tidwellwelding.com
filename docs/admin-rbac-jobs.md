# Admin: roles, jobs, businesses and the time clock

Status: spec, agreed 2026-11-24. Built in the PRs listed at the end. Anything marked **(assumed)** was a default picked without an explicit answer; change it here before the PR that builds it.

## Goals

- People get accounts the way an HR team would issue them: created by someone with the right role, set up through an emailed link, re-sendable on demand.
- Everyone sees only what their role and assignments allow, and the server enforces it. The UI hides what you can't use, but hiding is never the control.
- A **job** is the unit of work. Quotes, invoices, packing slips, assignments and hours all hang off a job, and every job belongs to a **business**.
- Employees clock in and out from a phone. HR and the owner can correct time, with every correction audited.

## Roles

Fixed roles, defined in code (`convex/lib/permissions.ts`). A role is a named set of permissions; the set lives in code so it is reviewed and tested like any other logic.

| Role      | Who                      | Sees and does                                                                                                                   |
| --------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Developer | Leighton                 | Everything, plus system tools. Super admin. Only a developer can grant this role.                                               |
| Owner     | Eric                     | Everything in the business, including all money: quote pricing, invoices, payments, wages.                                      |
| HR        | Office / people admin    | People: create, invite, deactivate, set role (up to HR), set supervisors, wages, every timesheet and its edits. No job dollars. |
| Manager   | Crew lead                | Jobs they manage or that their reports are on; assign their reports; see and approve their reports' time. No dollars or wages.  |
| Employee  | Welder, fabricator, etc. | Jobs assigned to them (scope, drawings, files, site contact, notes); their own clock and timesheet. No dollars.                 |

Money is its own permission (`financials.read` / `financials.write`). Only Owner and Developer hold it by default, so it can later be granted to one trusted manager through an override without inventing a role.

### Permissions

`users.read`, `users.invite`, `users.manage`, `roles.assign`, `overrides.manage`, `supervision.manage`, `wages.read`, `wages.write`, `time.own`, `time.read.team`, `time.read.all`, `time.approve.team`, `time.edit.all`, `jobs.read.assigned`, `jobs.read.team`, `jobs.read.all`, `jobs.write`, `jobs.assign`, `businesses.read`, `businesses.write`, `quotes.inbox`, `financials.read`, `financials.write`, `settings.shop`, `system.developer`.

### Per-user overrides

Yes, this is still proper RBAC: roles carry the defaults and a small, audited set of exceptions sits on top. It is the same model GitHub and most cloud consoles use. The rules that keep it from turning into per-person permission soup:

- An override is a **grant** or a **deny** of one permission for one user, with a required reason, who set it, and an optional expiry.
- Deny beats grant; the effective set is `role ∪ grants − denies`.
- You can only grant a permission you hold yourself, and only to someone below you.
- `system.developer` and `roles.assign` above HR are never grantable by override.
- Overrides show on the person's profile, so nobody has hidden powers.

### Scope

A permission says _what kind_ of thing you can touch; scope says _which rows_. Every Convex query and mutation goes through one helper, `requireAccess(ctx, permission, resource?)`, which resolves the session, the effective permissions, and the row scope (own, team, all). No handler reads `ctx.db` for admin data without it. "Team" means the manager's direct and indirect reports in the supervision tree that HR maintains.

## Accounts

- `adminUsers` grows into the user table: `name`, `role`, `status` (`invited`, `active`, `deactivated`), `supervisorId`, `phone`, `title`, `hiredAt`.
- Creating a user sends a **set-password link** by email (Resend, already wired). The link lasts 72 hours and is single-use; the existing `setupTokens` table gains a `purpose` (`invite`, `reset`). No emailed temporary passwords: a link is safer and does the same job.
- HR or the owner can re-send the invite or send a reset at any time. Re-sending burns the older link.
- Deactivating someone, or changing their role, revokes their sessions immediately.
- Every change to a person, role, override, supervisor or wage goes to `auditLog` (actor, action, target, before, after, at). That includes sending an invite or reset link and setting a password from one; a change made from the CLI or a migration has no actor.
- There is one gate for admin data, `requireAccess` (and `requireSession` for "who am I"). No session-only check exists alongside it, so nothing can skip the role and status checks.
- Access is **deny by default**: an account with no role cannot sign in and every admin call refuses it. There is no fallback role.
- The accounts that predate roles get theirs from `people:assignMissingRoles`, which the production deploy runs straight after `convex deploy` and before the new Worker goes live. The business's own address (`src/lib/business.ts`) becomes **Owner**; the address in `ADMIN_DEVELOPER_EMAIL`, an env var on the Convex deployment, becomes **Developer**. Personal addresses stay out of the repo. Any other account without a role stays locked until an owner assigns one. It never changes a role that is already set, so it is a no-op on later deploys. Developer is seeded locally.
- `role` stays optional in the schema until that has run in production, because Convex rejects a schema that existing rows don't match. Making it required is a follow-up.

## Businesses and contacts

- `customers` becomes `businesses`: name, billing address, notes, status. Existing rows are backfilled; every reference keeps working through the migration.
- `contacts` are people at a business: name, title, email, phone, active. A business has many.
- Each business has a primary contact, and each job can pin its own. Changing either writes a row to `contactHistory` (subject, contact, from, to, changedBy), so you can see that the POC on an ongoing contract changed and when.
- The business page is Eric's customer view: its contacts, every job, and (with `financials.read`) every quote, invoice and balance.

How it is built (PR 2):

- Each business wraps exactly one `customers` row (`businesses.customerId`). That row stays the bill-to record: invoices and packing slips keep their `customerId` and their PDFs read it unchanged. `convex/lib/businesses.ts` writes edits through in both directions (business name, address, notes and primary contact down to the customer; the Customers screen's edits up to the business), so the two never drift. PR 4 can move references to `businessId` and retire `customers` once jobs exist.
- Backfill: `businesses:backfillFromCustomers` is idempotent and paged. A customer with a company becomes that company with its `name` (or `contact`) as primary; one without a company is its own business and contact; one with nobody to reach gets no contact. It only reads customers, so no bill-to changes. Run it once per deployment until `isDone`. Saving or opening a customer also creates its business, so nothing waits on it. Write-through leaves the CONTACT line blank when the primary is the customer's own name on a row that never had a contact, so a backfilled bill-to keeps printing as it did; a real change of primary does reach every PDF generated after it, past invoices included, as editing a customer always has.
- `contactHistory` rows carry `subjectType` (`business` or `job`), `businessId` (always, so a business page can list its jobs' changes), `jobId` (a job's own rows only), `fromContactId`, `toContactId`, `changedBy` (absent for the backfill) and `changedAt`. The first primary is logged as a change from nobody.
- Contacts are deactivated, never deleted, so history keeps its names. Deleting the whole customer (an existing action) still removes its business, contacts and history with it. The primary can't be deactivated, and an inactive contact can't be made primary.
- Reading a business, its contacts and history needs `businesses.read`; every change needs `businesses.write`. Without `financials.read` the business page gets no invoices and no billed total (`null`, not an empty list), and invoice amounts go through `invoiceAmountsFor` in `convex/lib/financials.ts`, so money is checked in one place. Packing slips appear only with `jobs.read.all`, the slip screen's own gate. Only someone with `businesses.write` can set up a business the backfill has not reached; others see a note instead.

## Jobs

- `jobs`: number (`J-0001`), business, title, status, manager, primary contact, site address, PO, dates.
- Status: `lead`, `quoted`, `won`, `in_progress`, `complete`, `invoiced`, `closed`, `lost`.
- `jobAssignments`: who is on the job, assigned by whom, from/to, so past crews stay visible.
- `quotes`, `invoices` and `packingSlips` gain an optional `jobId`. A quote request from the site creates a `lead` job when the owner saves it to a business. **(assumed)** Existing quotes/invoices/slips are backfilled into jobs: one job per quote→invoice→slip chain, orphans get a job each.
- The job page is the hub: scope and files, crew, hours by person, quote, invoices, packing slips, contact history. Money sections render only with `financials.read`.

How it is built (PR 4):

- Tables: `jobs` (with `seq` behind the `J-0001` number, so ordering survives J-9999) and `jobAssignments`. Taking someone off a job stamps `to` and `unassignedBy`; rows are never deleted, so the job page lists past crew. `quotes`, `invoices` and `packingSlips` each gain an optional `jobId` with a `by_job` index. Functions are in `convex/jobs.ts`; the writers shared with the quote inbox and the backfill are in `convex/lib/jobs.ts`.
- Who sees a job (`inScope` in `convex/lib/access.ts`, resource kind `job`): `jobs.read.assigned` is the jobs the caller is on now; `jobs.read.team` adds the jobs they manage and the jobs whose current crew includes anyone who reports to them; `jobs.read.all` is every job. Past crew lose the job. Job reads go through `requireWidest`, which uses the widest of the three the caller holds, so a deny on `jobs.read.all` narrows HR to team scope instead of locking them out.
- Writes that name a job check it too: editing a job needs `jobs.write` and the job in the caller's read scope, and so does starting an invoice or packing slip on one, copying a slip from an invoice on one, billing a slip that is on one, and editing or deleting a slip that is on one. Taking someone off a job checks `jobs.assign` before it looks the assignment up. With default roles only the owner and developer write jobs, but an override can grant a manager `jobs.write` without reaching jobs outside their team.
- Assigning needs `jobs.assign` and the job in the caller's scope. A caller with `jobs.read.all` may move anyone on staff; one with team scope may move only themselves and their reports, and the job page offers "Take off" only on those rows. A manager narrowed below team scope by a deny moves nobody. Deactivated people can't be assigned; invited people who haven't set a password yet can.
- The job page returns `invoices: null` without `financials.read`, so the section is not drawn at all; packing slips (no prices) and the site contact show to everyone on the job. Editing a job (`jobs.write`: owner and developer) can pin a different contact from the job's business, which writes a `contactHistory` row with `subjectType: "job"`.
- Links going forward: saving a quote request as a customer (or linking it to one) opens a `lead` job; the invoice raised from it joins that job and moves it to `quoted`; a slip made from an invoice, and an invoice billed from a slip, carry the job across. "New invoice" and "New packing slip" on a job page start one on that job; a record can't join a job for another business.
- Backfill: `jobs:backfillFromRecords` is idempotent and paged per table (`quotes`, `invoices`, `packingSlips`), and `jobs:backfillAll` runs all three to the end (`npx convex run jobs:backfillAll`). Each record without a `jobId` joins its chain's job, or the chain gets a new one; a request never saved as a customer gets none. It writes only `jobId`, new `jobs` rows, and a business for a customer the businesses backfill hasn't reached; no bill-to changes. Titles come from the request's first line, else the slip's Job/Project, else the invoice's Job/PO, else its number. Status is read off the records: only void invoices → `lost`; all paid → `closed`; any sent → `invoiced`; drafts only → `quoted` with a quote, else `won`; slips only → `complete`; a quote alone → `quoted` or `lead`. It is not wired into the production deploy; run it by hand once after merging.
- A job has a free-text `scope` (scope of work) that its crew reads on the job page. Drawings and files on a job are not built yet; they need their own upload flow.
- The backfill takes a chain's business from its first invoice (else slip, else quote). A chain whose members already carry different jobs keeps each as it is; neither happens in the records written so far, since every link copies its customer and job.
- Hours by person on the job page come from `timeClock:jobHours`: only people whose time the viewer may read are listed or counted in the total. `jobs:assignedTo` lists the jobs a person is on now (the caller by default, or `userId`), cut to the jobs the caller may read: an employee gets their own, a manager their reports', HR and the owner anyone's.

## Time clock

- A **shift** is one clock-in to clock-out. Within it, **time entries** say what was worked on: a job (kind `job`, with its `jobId`) or shop time (`shop`). Switching closes one entry and opens the next. Back from a break returns to the job worked on before it; the server works this out (`myDay.resume`), so a reload or another phone resumes the same way, and the person may pick shop time or another job instead. New time goes on a job only while the person is on its crew and the job is not closed or lost (`timeClock:myJobs` is the punch card's list). Taking someone off a job moves their running time on it to shop time at that moment; time already recorded stays, and a break resumes on shop time. Job time and shop time both count as worked hours.
- A correction (`timeClock:editEntry`) can also move an entry between shop time and a job, or between jobs, but only to a job the person has been on at some point (`timeClock:jobsOf`); breaks stay breaks. The `timeEdits` row records the move ("Shop time → J-0039") beside the times. Time recorded by the seed is held to the same crew rule.
- **(assumed)** Unpaid breaks are entries of kind `break`.
- **(decided)** The device's GPS position is saved at clock-in and at clock-out, and only then. A web page can't follow a locked phone through the day, so there is no tracking during a shift. That would take a native app with background location. A denied prompt, a timeout or no signal never blocks a punch: the shift records why the location is missing, and impossible coordinates are refused. Locations are visible to whoever can read that person's time (themselves, their manager up the chain, HR and the owner). Each one links to a map with its accuracy.
- **(assumed)** A shift still open after 12 hours is flagged for the manager and HR instead of being closed silently.
- **(assumed)** Weekly timesheets: the manager approves their reports' week; HR can edit any entry. Every edit needs a reason and writes a `timeEdits` row with before and after. An approved week is locked unless HR reopens it.
- **(decided)** A week can be approved only once it has ended, so approval never locks someone out mid-week. Approvals and reopens are kept as a history, never overwritten. HR closes a shift someone forgot to clock out of (`closeShift`), with a reason that goes in the edit trail. Nobody corrects, closes or reopens their own time.
- **(assumed)** HR keeps an hourly pay-rate history per person (`payRates`, effective-dated) and exports a weekly CSV with regular and overtime hours for payroll. Wages need `wages.read`. A new rate takes effect from the Monday that starts the next pay week (or that day, if it is a Monday), so no week is paid at two rates. Overtime is paid at 1.5× the week's rate in the CSV.

## Admin console redesign

Runs alongside the backend work. A new shell for `/admin`: responsive navigation (sidebar on desktop, bottom bar on phones), a design-token layer in `src/app/admin/`, and the existing screens restyled on it. Direction: professional, quiet and distinctive, not a stock dashboard template, following the taste-skill guidance and the `impeccable` skill. The employee clock screen is designed phone-first.

## Environments

All of this is built and tried against the per-worktree local stack (`make dev`, `docs/local-stack.md`), which has its own self-hosted Convex and fake email. No work in these PRs points at the production Convex deployment, runs `convex deploy`, or touches `.env*` files. Production gets the schema and migrations only by merging to `main`.

## PRs

| #   | PR                      | Depends on | Contents                                                                                                          |
| --- | ----------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------- |
| 1   | RBAC core and accounts  | —          | Roles, permissions, overrides, `requireAccess`, user fields, invite/resend/reset email, audit log, People screen. |
| 2   | Businesses and contacts | —          | `businesses`, `contacts`, `contactHistory`, customer backfill, business page.                                     |
| 3   | Admin shell redesign    | —          | Design tokens, responsive nav, restyle of existing screens.                                                       |
| 4   | Jobs                    | 1, 2       | `jobs`, assignments, links from quotes/invoices/slips, backfill, scoped job queries, job hub.                     |
| 5   | Time clock              | 1, 4       | Shifts, entries, GPS at each punch, phone clock screen, edits, approvals, pay rates, CSV export.                  |

1, 2 and 3 run in parallel; each touches `convex/schema.ts` in separate tables, so merges are additive. Splits are allowed to be refactored later.
