# Files of a video task

A video task has a video and can have captions and a cover. They are in the
private `RESOURCES` bucket. `GET /admin/resources/read` gives the backend one
exact piece of one of them, for a ticket that works once.

`readFile` in `convex/lib/readFile.ts` asks for the pieces, and `convex/fileJobs.ts`
runs it. That is switched off: while `filesAreRead` in `convex/lib/filesAreRead.ts`
says `false`, no file is put in line and no read starts, so every request is refused.
The one exception is a file that somebody [reads by hand](#reading-one-file-by-hand).

## Reading a file

`readFile` runs in an action, for one attempt to read one part of a version. It asks
for the first byte, and the answer has the etag and size. A file above the limit for
uploads ends here. Captions and a cover need no more. For a video, `videoLength` then
asks for the pieces it needs and works out the length:
[Which videos have a length](onboarding-video-length.md).

A request is broken off after 30 seconds, its body included, or at the attempt's end
when that is sooner. The reader follows no
redirect, reads no body unless the headers are right, and counts the bytes. A piece
that breaks off after `206` is thrown away. While too many tickets are open, the
reader waits.

It gives the etag, the size and a video's length, or one of the reasons below. It
gives `null` when a ticket is `refused` ([Making one](#making-one)): the attempt isn't
the one going on, or the file may not be read any more. When making a ticket throws
five times in a row, `readFile` throws too.

| Reason                | What it means                                                                |
| --------------------- | ---------------------------------------------------------------------------- |
| `missing`             | `404`. That alone doesn't mean that the file is gone                         |
| `timeout`             | A request took more than 30 seconds, or was still going at the attempt's end |
| `empty`               | The file has no bytes                                                        |
| `overLimit`           | The file is larger than an upload may be                                     |
| `changedWhileReading` | The etag isn't the one the first answer had                                  |
| `notSetUp`            | This backend has no site to ask (see the next part)                          |
| `badAnswer`           | No answer, or its status, headers or bytes aren't right                      |
| `noResult`            | The attempt reached its end time without a result                            |

`readFile` never gives `noResult`: `endLate` saves it, or `startOne` for a file read by
hand. Like `timeout`, it says nothing about the file.

A video can also get one of the reasons on the page about its length.

## Whose turn it is

`convex/lib/fileAttempts.ts` decides which files are read when. A file gets its one row
in `onboardingFiles` when it is first put in line. The row also says who asked for the
read. A file without a row counts as `waiting`.

- **Asked for**: `askToReadFiles` (`convex/lib/onboardingFiles.ts`) is called when a
  save in Resources makes a new version of a video. A save that leaves its name and
  files as they are doesn't call it. [Giving the video](onboarding-giving-videos.md)
  calls it too, also when it isn't ready and nothing is given. Whoever saves or gives
  the video is the one who asked. For a task that `resourceTasks:makeMissing` makes, it is
  the person who added the video. The call only plans the job `lineUp`, one for all
  videos that are given together. When each of their files is read, in line, being
  read, or `failed` and can't be asked for again now, it plans nothing.
- **In line**: `putInLine` starts a new run and sets `inLineSince`, the time from which
  the file can be read. A run that left the line before its first try goes on instead.
  `putInLine` does nothing for a file that is read, in line or being read, whoever
  asks, or for one that may not be read. A file in line holds no place.
- **Being read**: `startReads` goes through the files that are due, the oldest first,
  and gives each one it starts an attempt of at most 5 minutes. A file that may not be
  read any more leaves the line.
- **Ended**: `endRead` saves the result, frees the place and deletes the attempt's
  tickets. It changes nothing for an attempt that isn't the one going on, or from its
  end time on. `endLate` ends an attempt that reached its end time.
- **Tried again**: after `missing`, `timeout`, `badAnswer`, `changedWhileReading` or
  `noResult`, the file is in line again in the same run, 1 minute after the first try
  and 10 minutes after the second. After the third it is `failed`, with the last
  reason. Any other reason makes it `failed` at once.
- **Not read**: a file that left the line, or whose read gave `null`, stays `waiting`
  and isn't in line. It is read only when it is asked for again.

A file may be read while its task isn't retired, its resource still has it, and it
isn't withdrawn. That is checked when it is put in line, when its attempt starts, and
for each ticket. The key always comes from the saved version.

A `failed` file can be asked for again an hour later, with three runs in all. That is
only for the reasons above that are tried again, and for `notSetUp`.

At most 4 files are read at once, and at most 2 for one person, the one who asked.
Somebody who has 2 doesn't hold up those behind them. When a read is never ended, its
place is free from its end time on.

`limitFileRead` in `convex/rateLimits.ts` spreads out what is asked for. A file above
the first number gets a later time in line.

|            | At once | After that  | Most with a later time |
| ---------- | ------- | ----------- | ---------------------- |
| One person | 30      | 60 an hour  | 120                    |
| In all     | 60      | 120 an hour | 240                    |

When no later time is left either, the video is saved or given all the same.
Nothing changes for the file then, and it can be asked for again later.

## What the list of tasks says

`onboarding.tasks` gives the state of each video's newest version, from `videoStateOf`
in `convex/lib/onboardingFiles.ts`:

| State        | What it means                                                                 |
| ------------ | ----------------------------------------------------------------------------- |
| `ready`      | All its files are read, and its length is known                               |
| `failed`     | At least one file is `failed`, also while others wait                         |
| `checking`   | Neither of those, and at least one file is in line or being read              |
| `notChecked` | Neither of those, and nothing is planned: never asked for, or out of the line |

`filesStateOf` alone decides on `ready` and `failed`. While reading is switched off, a
video that is neither is always `notChecked`, also with a file still in line.

`lengthMs` is the length the server read, or `null` without one. It only needs the video
itself, so it can be there while the captions or cover wait, or when one of them failed.

`deleted` is `true` for a video that was deleted in Resources, and left out for any other
([A task whose video is gone](onboarding-task-files.md#a-task-whose-video-is-gone)).

## The jobs

`convex/fileJobs.ts` has five internal functions:

- `lineUp` calls `putInLine` for each file of the versions it gets, and plans a
  `startNext` for each time from which one can be read. It stops at the first file the
  limits have no place for.
- `startNext` calls `endLate` and `startReads`, and plans a `read` for each attempt. It
  is planned for each time a read can start: when a file is due, when a read ended, and
  at the end time of each attempt. It also runs every hour (`convex/crons.ts`). With
  nothing to do, it plans nothing.
- `read` runs `readFile` and gives the result to `end`. Without facts it also logs why:
  one of the reasons above, or `refused` after `null`. When it throws, nothing is
  saved, and the attempt ends at its end time.
- `end` calls `endRead` and plans the next `startNext`.
- `tryOne` is only run by hand, see below.

## Reading one file by hand

`fileJobs:tryOne` reads one file of one video while reading is switched off, to see
whether a real read works:

```sh
npx convex run --prod fileJobs:tryOne '{"resourceId":"<id>","part":"file"}'
```

`<id>` is the video's `_id` in `resources`, not the one of its task. `part` is `file`
(the video), `captions` or `cover`. It takes the current version of the video's task.
The read counts for the person who added the video, or for whoever asked for it when the
file is already in line. The switch is the only thing it passes over: the checks, limits,
attempts and tickets are the same as for every read. It starts no other file, also not
one in line.

It answers `Started`, with the time by which the read ends, or `Not started`, with the
reason. The result is in the file's row in `onboardingFiles`, whose `key` is the one the
video has for that part in `resources`. While a failed read can still be tried again in
the same run, the row doesn't say why it failed. The log of `fileJobs:read` always does,
unless the read threw or never ended.

Nothing tries again by itself. To try again, run the same command:

- After a failed try that can be tried again, once the pause of 1 or 10 minutes is over.
  The answer says from when. The run goes on with its next attempt.
- After a try that never ended, from its end time and the same pause on.
- After `refused`, at once, if the file may be read. That is a new run.
- When the limits gave a later time, from then on. The file stays in line until then.
- Once the file is `failed`, by the rules for asking again above. For most reasons about
  the file itself, that is never.

With reading switched on, it always refuses.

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
for a version or part that is gone, for a document's version, for a file that may not
be read any more, or for an attempt that isn't the one going on.

## Making one

`makeTicket` in `convex/lib/fileTickets.ts` is for an action. It gives the ticket
only to its caller, and `saveTicket` in `convex/fileReads.ts` saves the hash. The
ticket stays in memory and goes out in one request header, never in an address, a
log, an error, a row or the arguments of a scheduled function.

The answer is `refused` unless all of this is so:

- The version is a video's, and [the file may be read](#whose-turn-it-is). A replaced,
  deleted or withdrawn file gets none, nor does one of a retired task.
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
