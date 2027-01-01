# Tasks and documents

The page where the people who run onboarding see every video and document for
it, stop using one, and bring it back. It is in `src/app/admin/task-list.tsx`.
What the server does is in
[Roles, permissions and jobs](admin-rbac-jobs.md#required-onboarding).

Saving a video in Resources puts it here. Videos from before that get here
through a job that is
[run once by hand](admin-rbac-jobs.md#required-onboarding). A video can't be
given as required until the server has
[read its files](onboarding-video-files.md), which it doesn't do yet.

- **Who gets there.** `/admin?screen=task-list` needs `onboarding.manage`, and
  so does the link to it on People. Its way back leads there, so it also needs
  `users.read`. In the menu it is part of Onboarding. Anyone else gets their
  opening screen. The console only decides what to show: `onboarding.tasks`,
  `retireTask` and `unretireTask` each check `onboarding.manage` themselves.
- **Documents for signing.** A row at the top leads to the documents to sign: the ones
  that wait to be published, and the published ones with who has each
  ([The pages for documents to sign](onboarding-papers-screen.md)).
- **Groups.** Videos, Documents, and "No longer in use", which starts closed. A
  group with nothing in it isn't drawn.
- **What a row says.** The title; "Video" with its length, or what someone does
  with the document, with its edition; and who a document is for. The words come
  from the task's kind: `sign` says "Read and sign", `acknowledge` "Open it, then
  sign that you received it", and the W-9 "Fill in and sign". A paper of the kind
  `sign` that is only received says "Read and sign" here too.
  What the server doesn't know is left out,
  except who a document is for: then the row says that we can't tell. A video
  whose length is missing says, once opened, that it can't be finished. This is
  the length a browser gave (`onboardingVersions.seconds`), not the measured one
  that finishing needs, so a row with a length doesn't prove that the video can
  be finished. The server gives no edition yet, so no row has one. A video in
  use says, once opened, that its name and files are changed in Resources.
- **Stop using it** takes it off nobody's list. It only can't be given to anyone
  new. **Bring it back** gives it to nobody by itself, but a task on a
  [default list](onboarding-default-list.md) is given with that list again. Both
  ask first, and the question goes away with its row.
- **A document to sign** is brought back only by the two accounts that run signing.
  The others with `onboarding.manage` have the button too; the server refuses and
  says why. They can still stop using it.
- **The W-9** is a plain row under Documents, for contractors only, once
  [its task is made](onboarding-w9.md). There is nothing to open and no button,
  and the server refuses to remove it. The row doesn't say whether a W-9 can be
  given or signed.
- **A starter task** other than the W-9 has the button, but the server refuses to
  stop using it
  ([Starter tasks](onboarding-starter-tasks.md#what-cant-be-done-to-a-starter-task)).
- **A replaced document** can't be brought back. Its row names the newest one in
  its place. A document whose file was withdrawn can't be brought back either
  (`docs/onboarding-withdraw-paper.md`).
- **A video deleted in Resources** is under "No longer in use" and can't be
  brought back either. Its row still has "Bring it back"; the server refuses and
  says why ([The files of a video that is a task](onboarding-task-files.md)).
- **After a change** the row moves to its other group. The focus goes with it: to
  the row that is in use now, or to "No longer in use". A refusal shows the
  server's own words above the button, and nothing moves.

Not here: publishing a document, which is done on its own page
(`docs/onboarding-publish-page.md`). Not here yet: which usual lists hold a task. A video in
Resources is renamed there.
