# Convex

`convex/_generated/` is committed. Regenerate it after changing the schema or function signatures with `npx convex dev --once`.

Server-side secrets live on each Convex deployment, not in the Next app:

```sh
npx convex env set RESEND_API_KEY <value>
npx convex env set ANTHROPIC_API_KEY <value>
npx convex env set TURNSTILE_SECRET_KEY <value>
# Prod only: fail closed if the Turnstile secret ever goes missing.
npx convex env set TURNSTILE_REQUIRED true
```

The Next app only needs `NEXT_PUBLIC_CONVEX_URL` and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (see `.env.local.example`).

## Failed quote attempts

A submission that `quotes.submitQuote` rejects (verification, a cap, the rate
limiter, anything unanticipated) is recorded in `failedQuotes` with the reason
and whether a Turnstile token was sent — but only when the attempt carries a
10-digit phone or a valid email, so a lost lead is still callable. It is a
table of its own so nothing that lists the owner's real requests shows an
unverified attempt as a confirmed one. Rows are pruned 90 days after they
land, by a bounded sweep on the next write; there is no cron. Nothing in the
admin console reads this table yet.

## Moving to jobs and quotes

`convex/migrations.ts` moves rows written before customers, jobs, quotes and
invoices were separate records. It runs once per deployment, straight after
the deploy that ships it. The deploy does not run it, because a person has to
read the dry run first.

1. Back up, files included, to a folder outside the repo. The export holds
   customer details and password hashes.

   ```sh
   npx convex export --deployment <name> --include-file-storage --path <file>.zip
   ```

2. Dry run. It makes every change and undoes them all, so the report is what
   the real run will do. `look` lists what it leaves for a person.

   ```sh
   npx convex run --deployment <name> migrations:run '{"dryRun":true}'
   ```

3. Read every line of `changes`, then run it with `{"dryRun":false}`. It is one
   transaction: an error means nothing changed. Running it again changes
   nothing.

What it does:

- `customers` and `businesses` become one customer. At a company, the person is
  a contact. Someone billed directly stays an individual unless other people
  were added to them, which makes them a company. A contact that only repeats
  them is removed. If both have a phone or email and they differ, the one on the
  record saved last is used and the other goes in the notes. If only the contact
  has one, it is kept. Two customers with the same name are reported, never merged.
- `quotes` (website requests) move to `quoteRequests`, with their files.
- Jobs get `TSWS-J-` numbers. A job's PO goes to its invoices,
  or into the job's scope if none takes it.
- An invoice's old "Job / PO #" is kept as the customer's PO when it has a
  digit in it, unless a different PO has been saved since: that one stays, and
  the report says so. Otherwise it was a job name. It becomes the title of a
  new job the invoice sits on, or is added to the scope of the job its website
  request already opened. If that invoice is already on a job, the run stops;
  sort it by hand first. A blank box, or a request's own number, is dropped.
- A draft invoice made from a website request becomes a quote, unless it has
  been shipped against or paid on. Any other invoice from a request stays an
  invoice. It shares one job with its request unless they are on
  different customers or jobs; the report lists those.
- A packing slip's old PO box follows the same rules, except that a job name
  goes in its Job / project box. A slip with no job joins its
  invoice's job when both are for the same customer.

The report names real customers. Keep it, and any backup, out of GitHub, PR
evidence and chat.

Until it has run, the request inbox does not show old requests. The old tables
and fields are in `convex/schema.ts` only for this, and go once production has
moved.
