# Which videos have a length

`videoLength` in `convex/lib/videoLength.ts` works out how long a video plays, from the
index of the file (`moov`). It decodes no pictures or sound. `readFile` gives it the
bytes: [Files of a video task](onboarding-video-files.md).

The answer is a length in milliseconds, or one reason.

## What it takes

- An MP4 file with one index and its media in the same file. The index can be at the
  start or the end.
- One picture track, in H.264 (`avc1`, `avc3`) or H.265 (`hvc1`, `hev1`).
- No sound track, or one in AAC (`mp4a`).
- Other tracks only with text, times or data that players don't show as pictures or
  play.
- No edit list, or one with one part at normal speed. An empty start of up to half a
  second can come before that part.
- A length of 10 seconds to 60 minutes.

The headers and the tables of a track have to agree to within half a second. So do the
movie's header and the longest track; another track can be shorter. The length is the
longest that any of them gives, and at most half a second after the end of what plays.

## The reasons

| Reason        | What it means                                                                      |
| ------------- | ---------------------------------------------------------------------------------- |
| `notMp4`      | It doesn't start as an MP4 video, or doesn't have one index and media              |
| `unsupported` | It has a format, track or part that isn't in the list above                        |
| `damaged`     | A box or table is missing, is there twice, doesn't fit or isn't in place           |
| `unclear`     | Its parts or sound settings don't give one length, or the edit list isn't as above |
| `tooShort`    | Less than 10 seconds                                                               |
| `tooLong`     | More than 60 minutes                                                               |
| `tooLarge`    | The file exceeds at least one limit below                                          |
| `overLimit`   | The file is larger than an upload may be                                           |
| `empty`       | The file has no bytes                                                              |
| `badAnswer`   | The size isn't a whole number, or a piece has another number of bytes              |

A file in fragments, as some recorders and live streams make them, is `unsupported`.

The limits, over one file:

| What                         | At most |
| ---------------------------- | ------- |
| The index                    | 8 MiB   |
| Bytes read                   | 10 MiB  |
| Pieces read                  | 24      |
| Parts at the top of the file | 32      |
| Tracks                       | 16      |
