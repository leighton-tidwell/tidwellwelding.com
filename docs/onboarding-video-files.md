# Files of a video task

A video task has a video and can have captions and a cover. They are in the
private `RESOURCES` bucket. `GET /admin/resources/read` gives the backend one
exact piece of one of them, for a ticket that works once.

Nothing asks for a ticket yet, so every request is refused.

## The ticket

A ticket is 64 small hex characters, sent as `Authorization: Bearer <ticket>`.
`fileReadTickets` keeps its SHA-256 hash, when it ends, the version, the part
(`file`, `captions` or `cover`), the first and last byte, and the etag the file
must have. Without an etag, any will do. The row also has the run and the attempt
it was made for.

`takeReadTicket` in `convex/fileReads.ts` deletes the ticket's row and gives the
piece in one step. An unknown, used or ended ticket gives nothing. So does one
for a version or part that is gone, or for a document's version.

## Making one

`makeTicket` in `convex/lib/fileTickets.ts` is for an action. It gives the ticket
only to its caller, and `saveTicket` in `convex/fileReads.ts` saves the hash. The
ticket stays in memory and goes out in one request header, never in an address, a
log, an error, a row or the arguments of a scheduled function.

The answer is `refused` unless all of this is so:

- The version is a video's, and its resource still has this file. A replaced or
  deleted file gets none.
- The file has a row in `onboardingFiles` that is `waiting`, with this run and
  this attempt, and the attempt's `endsAt` isn't reached. No row doesn't count as
  waiting here.
- The piece is 8 MiB or less, with an etag, without the quotes a header has. Only
  the first byte alone (0 to 0) can go without one: its answer tells the etag.

A ticket ends after 60 seconds, or at the attempt's `endsAt` when that is sooner.

At most 4 tickets are open at once, and at most 2 for the videos of one person
(who made the version). A used or ended ticket no longer counts. Above that the
answer is `busy`: wait and ask again. When many ask at the same moment,
`makeTicket` can also throw. Nothing was saved then: wait and ask again in the same
way. Neither means that the file is bad.

`deleteEnded` runs every hour (`convex/crons.ts`) and deletes ended tickets that
nobody used.

## The answers

The ticket alone says which piece. A cookie, a `Range` header or anything after
the `?` changes nothing. A piece is at most 8 MiB (`READ_BYTES`).

| Status | When                                                                 |
| ------ | -------------------------------------------------------------------- |
| `206`  | The piece, with `Content-Range` and `ETag`                           |
| `404`  | No good ticket, a piece that isn't allowed, or the file isn't there  |
| `412`  | The file has another etag                                            |
| `416`  | The piece isn't wholly inside the file. `Content-Range` has the size |
| `503`  | The bucket gave an error                                             |

A `404` also comes when the site can't reach the backend. Next.js leaves out
`Content-Length`, so a reader has to count the bytes.

Every answer has `Cache-Control: private, no-store` and
`X-Content-Type-Options: nosniff`. A ticket is used up by its first good try,
also when the site then gives no piece, whatever the status.

The local bucket (`make dev`) answers `503`, not `416`, for a piece that starts
exactly at the end of the file, so also for every first piece of an empty file.
