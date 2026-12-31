# Files of a video task

A video task has a video and can have captions and a cover. They are in the
private `RESOURCES` bucket. `GET /admin/resources/read` gives the backend one
exact piece of one of them, for a ticket that works once.

Nothing makes a ticket yet, so every request is refused.

## The ticket

A ticket is 64 small hex characters, sent as `Authorization: Bearer <ticket>`.
`fileReadTickets` keeps its SHA-256 hash, when it ends, the version, the part
(`file`, `captions` or `cover`), the first and last byte, and the etag the file
must have. Without an etag, any will do. The row also has a run and an attempt,
which nothing reads yet.

`takeReadTicket` in `convex/fileReads.ts` deletes the ticket's row and gives the
piece in one step. An unknown, used or ended ticket gives nothing. So does one
for a version or part that is gone, or for a document's version.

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
