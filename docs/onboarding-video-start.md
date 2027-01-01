# Starting a video task

Part of [Required onboarding](admin-rbac-jobs.md#required-onboarding). It is about the task of a video in Resources: which version of the video a person does, when that is fixed, and how long that video is.

**Nobody can start or finish one yet, unless its files were read by hand.** The server doesn't read the files of a video so far, except [by hand](onboarding-video-files.md#reading-one-file-by-hand), so no other video counts as ready or has a length that counts. Nobody can be given another one as required yet either, and the page that calls `onboarding.start` ([onboarding-videos.md](onboarding-videos.md)) can't start a video whose files weren't all read.

## Which version a person does

A video in Resources gets a new version each time its name, video, captions or cover changes. For one person's task:

- **Until they start it**, it follows the video. The first start takes the version of that moment, also when the task was given with an older one or was retired since.
- **From the first start on**, it stays on that version: the same name, video, captions and cover. A newer version changes nothing for them, also after they finish.
- **A task that was watched before there was a start time** counts as started, also when nothing was watched yet but the player was opened. It stays on the version it has. `isStarted` (`convex/lib/onboardingAssign.ts`) is the only place that decides this.

A document, the W-9 and a video that isn't in Resources keep the version they were given with. `onboarding.start` refuses them.

## `onboarding.start`

The page calls it with the assignment when the person starts the task. It answers with the version they do (`versionId`).

- It is only for the caller's own open task of a video in Resources. Anything else gets the same answer: "That task is not open for you." It uses the check that also lets in a person whom open tasks lock.
- Once the video is deleted in Resources, a task that isn't started gets that same answer. A started one goes on: its person can still start it again, play it and open its files.
- The first start saves the version and the server's time (`startedAt`) together, and writes `onboarding.started` to `auditLog`, with the person and the ids of the assignment, task and version.
- While the task is open, a later start gives the same version, checks no files and saves nothing. So the page can call it each time until the task has ended.
- Opening or reading the list starts nothing.
- After it, the player calls `onboardingVideos.start`, which refuses a task that isn't started.

## What the first start needs

Every file of the version has to be read by the server first: the video, and the captions and cover if it has them. `onboardingFiles` has a row for each file, found by its key, with a `state`:

| State     | What it means                                                                                        | What the person sees                                  |
| --------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `ready`   | Read. The row has the fingerprint the storage gives (`etag`), the size and, for a video, the length. | The task starts                                       |
| `waiting` | Not read yet. No row, or a ready one with any of those missing, counts as this too.                  | "This video was just updated. Try again in a minute." |
| `failed`  | It can't be used, or couldn't be read. `reason` is one of a fixed list of codes.                     | "This video can't be started yet. Tell HR."           |

One failed file is enough for the last sentence, also while others wait. `filesStateOf` (`convex/lib/onboardingFiles.ts`) is the only check on this. A start only looks: it doesn't ask for a file to be read. The `etag` is kept without the quotes that a header puts around it.

## How long the video is

The length that counts is the one in the `ready` row of the version's own video, the same row that lets it be started. `lengthOf` (`convex/lib/onboardingFiles.ts`) is the only way to read it, and shares its check with `filesStateOf`. A length that isn't a whole number of milliseconds above 0 counts as missing.

- `onboardingVideos.get`, `start` and `report` and `onboarding.mine` all use it. No function there takes a length, and the one a browser gave (`onboardingVersions.seconds`) never decides whether a video is finished.
- While that row isn't `ready`, or misses its `etag`, size or length, a video that was started keeps its progress, but it can't be finished. Once the row is `ready`, what was watched counts. Its file only opens while the row is `ready` with an `etag` and a size ([onboarding-video-opening.md](onboarding-video-opening.md)).
- Only the video's row matters here. Captions or a cover that are read again don't stop anybody from finishing.
- Versions with the same video have the same length. A new video has its own row, so somebody who stays on an older version keeps the length of the video they watch.
- A video is finished by the place the player reports, as far as the server's clock allows that place. What a player has to do is in [Required onboarding](admin-rbac-jobs.md#required-onboarding), under "Watching a video".

## The lists of a person's tasks

`onboarding.mine` shows the name and length of the version that counts: the newest one for an open video in Resources that isn't started, and their own for everything else. `onboarding.forPerson`, somebody else's view of the list, has the same names and no length. While the server has no length, `onboarding.mine` shows the one a browser gave. Neither says whether the files are read, or why not.
