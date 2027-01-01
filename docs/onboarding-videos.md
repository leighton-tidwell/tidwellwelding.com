# Videos in required onboarding

How a person watches a video they have to watch. What a task, a version and an assignment are is in [admin-rbac-jobs.md](admin-rbac-jobs.md).

## Watching a video

`src/app/admin/required-video-task.tsx` is the page of one video task, below its title. It gets the task as a row of `onboarding.mine`, and `onboarding.start` as `start`. `required-task.tsx` opens it ([Opening a required task](onboarding-open-a-task.md)) and passes both. A video can't be given as required until the server has [read its files](onboarding-video-files.md), so far only [by hand](onboarding-video-files.md#reading-one-file-by-hand).

- **Not started**: opening the page starts nothing and asks for no file. "Start video" calls `onboarding.start`, and only after its answer the player comes on the page, asks for the files and plays. If the browser no longer counts the press by then, the person presses play once more.
- **Carrying on**: the same way each time the page is opened. A second start changes nothing, and the video goes on from the saved place.
- **It can't start**: the page shows the server's own words. Without an answer in 10 seconds, or without a connection, it says that the video didn't start. The reason is scrolled into view, and "Start video" works again either way.
- **Finished**: the page stays, says so and links back to the list of required tasks. A finished video can be watched again freely, and nothing is saved then. If the office gives the video again, that is a new task, and this one stays finished.
- **Closed by somebody else**: the page says that the task no longer has to be done.

The files are at `/admin/resources/task/<assignment>/<part>?tab=<tab>`, with `file` or `cover` as the part ([Opening the files of a video task](onboarding-video-opening.md)).

## What the player says

The player is `required-video.tsx`, with `use-required-video.ts` between the browser's video and the rules in `src/lib/required-video.ts`. It says one thing at a time, except that a finished video also keeps "Done. This one is finished." when its file doesn't load:

| Message                               | When                                                                                              | What helps                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------- |
| "Another video or window is playing." | The person started a required video somewhere else.                                               | "Watch it here"                         |
| "We didn't get an answer."            | Saving got no answer, or failed.                                                                  | "Try again"                             |
| "You're offline."                     | The same, and the browser says that there is no connection.                                       | "Try again", once it is back            |
| "This video didn't load."             | The file, the access to it or the server's first answer failed. Also after 10 seconds of nothing. | "Try again"                             |
| "This video can't be played."         | It failed again after "Try again", although the site gave access and answers without a fault.     | The office                              |
| "This video ends too early."          | The file is over a second (a tenth of one under 10 seconds) shorter than what was measured.       | The office                              |
| "Checking…"                           | At the end, until the server says that it is finished.                                            | Waiting                                 |
| "Almost there."                       | The same, after 2 seconds. Another video started first leaves this one not done.                  | Keeping the page open                   |
| The server's own words                | The server says no, for example after the person was signed out.                                  | "Start video", once the server says yes |

When another video or window takes over, saving gets no answer, or the video can't be loaded or played, the message is scrolled into view once. If that takes the focused button, link or slider off the screen, the message gets the focus. When the message goes away by itself, that control gets it back, or Play if the focus was on the message's own button. The server's own words during a video are not scrolled to.

The browser gives the same error for a lost connection and for a file it can't play. At first the player always says "didn't load", because "Try again" also asks for new access. If the file fails again after that, the player asks for one byte of it. An answer, also "not found", means that it can't be played. No answer, or a fault of the server (500 and up), means "didn't load" once more. A file that has loaded in between starts from the beginning of this again.

A browser may load nothing until somebody presses play, for example to save data. That isn't an error, and "Start video" works.

After "This video didn't load.", "Trying again…" stays for at least 0.7 seconds, and until the file and the server's answer have come or failed. If the file fails again, it stays until the answer about that one byte has come, 5 seconds at most. After "We didn't get an answer." or "You're offline." it stays for 0.7 seconds. Then the message comes back until the server has answered.

## Leaving while it plays

The player saves the place when it goes away. Signing out closes the screen before the session ends, so that this is still saved. When the tab closes before the answer has come, the browser sends the same report once more, and the server counts it once.

## What was and wasn't tested

`tests/e2e/required-video.spec.ts` runs in automated Chromium and WebKit against the local stack: a person opens the task, starts it and watches a 6-second video to its end, and the task is done. The video is added the normal way. The rows that give it and say that its file was read are imported, because the site can't make them yet.

The page and the player also ran on a throwaway page with a made-up server and made-up videos, in automated Chromium and WebKit. Keys, clicks and system controls were imitated there. Not tested: real keys and the system's own video controls in Safari and Chrome on a Mac, a real Android phone, a real iPhone and Firefox.
