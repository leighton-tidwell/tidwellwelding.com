# Files of a video task

A video task has a video and can have captions and a cover. They are in the
private `RESOURCES` bucket. `GET /admin/resources/read` gives the backend one
exact piece of one of them, for a ticket that works once.

`readFile` in `convex/lib/readFile.ts` asks for the pieces. Nothing calls it yet, so
every request is refused.

## Reading a file

`readFile` runs in an action, for one attempt to read one part of a version. It asks
for the first byte, and the answer has the etag and size. A file above the limit for
uploads ends here. Captions and a cover need no more. For a video, `videoLength` then
asks for the pieces it needs and works out the length:
[Which videos have a length](onboarding-video-length.md).

A request is broken off after 30 seconds, its body included. The reader follows no
redirect, reads no body unless the headers are right, and counts the bytes. A piece
that breaks off after `206` is thrown away. While too many tickets are open, the
reader waits.

It gives the etag, the size and a video's length, or one of the reasons below. It
gives `null` when a ticket is `refused` ([Making one](#making-one)): the attempt isn't
the one going on, or the resource no longer has this file. When making a ticket throws
five times in a row, `readFile` throws too.

| Reason                | What it means                                           |
| --------------------- | ------------------------------------------------------- |
| `missing`             | `404`. That alone doesn't mean that the file is gone    |
| `timeout`             | A request took more than 30 seconds                     |
| `empty`               | The file has no bytes                                   |
| `overLimit`           | The file is larger than an upload may be                |
| `changedWhileReading` | The etag isn't the one the first answer had             |
| `notSetUp`            | This backend has no site to ask (see the next part)     |
| `badAnswer`           | No answer, or its status, headers or bytes aren't right |

A video can also get one of the reasons on the page about its length.

## Whose turn it is

`convex/lib/fileAttempts.ts` decides which files are read when. Nothing calls its
`putInLine`, `startReads` or `endRead` yet. Each file has one row in
`onboardingFiles`, which also says who asked for the read.

- **In line**: `putInLine` starts a new run and sets `inLineSince`. It does nothing
  for a file that is read, in line or being read, whoever asks. A file in line holds
  no place.
- **Being read**: `startReads` goes through the line, the oldest first, and gives each
  file it starts an attempt of at most 5 minutes. A file that its resource no longer
  has leaves the line.
- **Ended**: `endRead` saves the result, frees the place and deletes the attempt's
  tickets. It changes nothing for an attempt that isn't the one going on, or from its
  end time on.
- **Not read**: a file that left the line, whose read gave `null`, or whose attempt
  reached its end time stays `waiting` and isn't in line. `putInLine` puts it in line
  again, in a new run. It does the same for a `failed` file.

At most 4 files are read at once, and at most 2 for one person, the one who asked.
Somebody who has 2 doesn't hold up those behind them. When a read is never ended, its
place is free from its end time on.

## Which site it asks

`siteWithFiles` in `convex/lib/siteAddress.ts` says which. The live backend, known by
its own address (`CONVEX_CLOUD_URL`, set by Convex, and `LIVE_URL` in
`convex/lib/signPapers.ts`), always asks the live site. If the live backend gets
another address, change `LIVE_URL` too. Until then it follows the rules for other
backends below.

Any other backend asks the site in its `ADMIN_SITE_URL`, never the live site or a name
under it. That address has to be `https`, or `http` on `localhost`, without a user
name, a path or a query, and with a port only on `localhost`. Without a good one, the
answer is always `notSetUp`.

With `make dev` the backend runs in Docker, where `localhost` isn't your computer. It
can't reach the site there, so the answer is `badAnswer`.

## The ticket

A ticket is 64 small hex characters, sent as `Authorization: Bearer <ticket>`.
`fileReadTickets` keeps its SHA-256 hash, when it ends, the version, the part
(`file`, `captions` or `cover`), the first and last byte, and the etag the file
must have. Without an etag, any will do. The row also has the run and the attempt it
was made for: a run is one job of reading a file, and an attempt is one try in that
run.

`takeReadTicket` in `convex/fileReads.ts` deletes the ticket's row and gives the
piece in one step. An unknown, used or ended ticket gives nothing. So does one
for a version or part that is gone, for a document's version, for a file that its
resource no longer has, or for an attempt that isn't the one going on.

## Making one

`makeTicket` in `convex/lib/fileTickets.ts` is for an action. It gives the ticket
only to its caller, and `saveTicket` in `convex/fileReads.ts` saves the hash. The
ticket stays in memory and goes out in one request header, never in an address, a
log, an error, a row or the arguments of a scheduled function.

The answer is `refused` unless all of this is so:

- The version is a video's, and its resource still has this file. A replaced or
  deleted file gets none.
- The file's row in `onboardingFiles` is `waiting`, has this run and this attempt,
  says who asked, and its `endsAt`, when the attempt ends, isn't reached. A file with
  no row gets no ticket.
- The piece is 8 MiB or less, with an etag, without the quotes a header has. Only
  the first byte alone (0 to 0) can go without one: its answer tells the etag.

A ticket ends after 60 seconds, or at the attempt's `endsAt` when that is sooner.

At most 4 tickets are open at once, and at most 2 for one person, the one who asked
for the read. A used or ended ticket no longer counts. Above that the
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
| `503`  | The bucket failed before the response started                        |

A `404` also comes when the site can't reach the backend. Next.js leaves out
`Content-Length`, so a reader has to count the bytes.

Every answer has `Cache-Control: private, no-store` and
`X-Content-Type-Options: nosniff`. A ticket is used up by its first good try,
also when the site then gives no piece, whatever the status.

The local bucket (`make dev`) answers `503`, not `416`, for a piece that starts
exactly at the end of the file, so also for every first piece of an empty file.
