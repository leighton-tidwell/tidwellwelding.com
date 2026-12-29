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

## Production data

A production export holds customer details and password hashes. Keep it out of
GitHub, PR evidence and chat.

## Tables that only grow

Rows in the tables that `convex/lib/growOnly.ts` names are added and read, never
changed or removed. A function made with `convex/lib/server.ts` gets a `ctx.db`
that throws on `patch`, `replace` or `delete` of such a row, and so does every
helper it hands its `ctx` to.

To add a table, put its name in `growOnly.ts` and in the list written out in
`growOnly.test.ts`. A table with a field that is filled in later, or whose old
rows are cleaned up, doesn't belong there.

The rule doesn't cover:

- The files on the list in `convex/functions.test.ts`, which still make their
  functions with Convex's own builders. `convex/timeClock.ts` is one, and it
  writes `timeEdits`, `timesheetApprovals` and `payRates`. A test counts every
  place in those files, and in the code they call, that changes or removes a
  row, and names its table.
- The Convex dashboard, and imports or commands run with a deploy key.
- A stored file that a row points to. Only the row stays.

## Failed quote attempts

A submission that `quotes.submitQuote` rejects (verification, a cap, the rate
limiter, anything unanticipated) is recorded in `failedQuotes` with the reason
and whether a Turnstile token was sent — but only when the attempt carries a
10-digit phone or a valid email, so a lost lead is still callable. It is a
table of its own so nothing that lists the owner's real requests shows an
unverified attempt as a confirmed one. Rows are pruned 90 days after they
land, by a bounded sweep on the next write, not by the daily job in
`convex/crons.ts`. Nothing in the admin console reads this table yet.
