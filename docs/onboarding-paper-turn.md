# One paper at a time

Checking an uploaded paper (`docs/onboarding-upload-paper.md`), looking at one
(`docs/onboarding-look-at-paper.md`), publishing it (`docs/onboarding-publish-paper.md`)
and making a signature's lasting copy (`docs/onboarding-papers.md`) all make a big PDF in
memory. So they take turns: one run at a time, over all papers and people. The code is in `convex/paperTurn.ts`. Invoices,
estimates and packing slips don't take a turn.

`paperTurns` has at most one row: the number of the last turn, and until when it is
taken. Each turn has a number of its own. Taking it is one step in the database, so two
requests at the same moment never both get it.

## When it is taken

- **A look or publishing** is refused with "Only one document can be prepared at a time.
  Try again in a few minutes." Nothing is saved, and it doesn't count toward how often
  somebody may look or publish. The permission and everything else but the password are
  checked first, so only people who may look or publish can take the turn that way.
  Publishing checks the password last, after the turn was given back.
- **An upload** is answered with `notChecked` by the same rule: nothing is saved and no
  try is counted.
- **A signed copy** waits (`waits` in `signCopyJobs`). That is no try. Whoever frees the
  turn starts it.

While a copy waits, a look, publishing and an upload are refused too, also when the turn
is free. So looking again and again can't keep a copy waiting. Among the copies that
wait, one never tried goes first, then the one whose last try is longest ago. A copy
that fails each time goes behind the others. While it is due it still goes before a
look, publishing and an upload, so one whose run is cut off every time can keep them all
refused: for up to 32 minutes with each try, until it stops after its last one
(`MAX_TRIES`, "The lasting copy" in `docs/onboarding-papers.md`). A copy that has
stopped never waits, and once its last turn is over it keeps nobody waiting. The office
can start a stopped copy again once a day. Then it waits like any other.

## Giving it back

A turn is first kept for 2 minutes (`BEGINS_WITHIN`). The run says that it begins just
before its work, and has the turn for 30 minutes from then (`TURN_LASTS`). It gives the
turn back after its work, also after an error. Each of these steps names the turn's
number and does nothing when another turn has begun since. A run that lost its turn
saves nothing: its copy isn't kept, a look or publishing ends with the same sentence as
above, and an upload with `notChecked`. That one has counted as a try.

A run that was cut off gives nothing back. Its turn ends by itself after those 30
minutes, and the first copy that waits starts then. That is longer than an action in
Node can go on: 25 minutes, by "Execution time" on
<https://docs.convex.dev/production/state/limits>, read December 31, 2026. Until then a
look, publishing and an upload are refused.

An action that never starts gives nothing back either. Its turn ends after the first 2
minutes. If it starts later after all, it finds its turn over and does nothing.

## Going back to older code

Code from before there were turns doesn't know `waits`. Convex refuses to deploy it while
any row in `signCopyJobs` has that field. Wait until no copy waits, then deploy again. A
copy that has stopped doesn't have the field, so it is never in the way. Code from before
copies stopped (`MAX_TRIES`) has no limit, though: it tries stopped copies again every
hour, and one whose run is cut off every time can keep a look and publishing refused
again.

Once there is a draft, a stricter rule holds: "Going back to older code" in
`docs/onboarding-upload-paper.md`.
