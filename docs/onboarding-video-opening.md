# Opening the files of a video task

How a person's own video task opens its files. What a task, a version and an assignment are is in [admin-rbac-jobs.md](admin-rbac-jobs.md).

`/admin/resources/task/<assignment>/<part>?tab=<tab>` answers with the video (`file`), its `captions` or its `cover`. The page of a video task ([onboarding-videos.md](onboarding-videos.md)) asks for the video and the cover.

- **Who**: only the person the task was given to, signed in, once they have started it, while it is open or done. Nobody else, whatever their role.
- **Which file**: the one in the version they started. A later change to the video in Resources doesn't change it, and when the video is deleted there, this one still opens ([onboarding-task-files.md](onboarding-task-files.md#a-started-task-keeps-its-files)). The address names no version and no file.
- **When it is checked**: the site's server asks `onboardingOpenFile.openFile` on every request, so for every piece of a video. That is a mutation although it changes nothing, and has to stay one ([onboarding-lock.md](onboarding-lock.md#files)). Someone who signs out, or whose task is waived, gets no further piece.
- **What is sent**: only the file as it was saved. `openFile` says which etag (the bucket's fingerprint of a file) and size it has to have. The bucket gets the etag as a condition on every read, and the server compares the size before it sends a byte.
- **Where the etag and size come from**: the file's row in `onboardingFiles`, only while it is `ready` and has both. Otherwise `openFile` returns `null` for both, and the bucket isn't asked. [Starting a video task](onboarding-video-start.md) explains that table, and what has to be there before anybody can start.

`onboardingOpenFile.openFile` is the only public function in the `convex/onboarding*.ts` files that returns where a file is kept. The site's server calls it with the person's own sign-in and passes on neither that nor the etag. The size goes out in the headers. Where a file is kept opens nothing by itself, because the bucket is private. A test in `convex/onboarding.test.ts` names it, and fails for a second one in those files.

## Answers

| Answer                           | When                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------ |
| 200, 206                         | The whole file, or the piece asked for.                                                    |
| 404 "Not found"                  | No access, no such task or no such part. It never says which.                              |
| 416                              | The piece starts after the end of the file.                                                |
| 409 "This file can't be opened." | They may open it, but the file isn't `ready`, is missing, or isn't the one that was saved. |
| 500 "This file can't be opened." | They may open it, but the bucket gives an error.                                           |

The 409 and the 500 each write a log line of their own, with the assignment's ID and nothing about the file. If the bucket breaks off halfway, the answer breaks off too, with one fixed error that doesn't name the file. Neither browsers nor Cloudflare keep a copy of any of these answers (`no-store`). When the site can't reach the database, the answer is a 500 with nothing in it, as at `/admin/resources/<id>/<part>`.
