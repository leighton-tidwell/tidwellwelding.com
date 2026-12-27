# Tasks and documents

The page where the people who run onboarding see every video and document that
can be put on someone's list, rename a video, stop using one, and bring it back.
It is in `src/app/admin/task-list.tsx`. What the server does is in
[Roles, permissions and jobs](admin-rbac-jobs.md#required-onboarding).

- **Who gets there.** `/admin?screen=task-list` needs `onboarding.manage`, and
  so does the link to it on People. It belongs to the People section, so it
  also needs `users.read`; its way back leads there. Anyone else gets their
  opening screen. The console only decides what to show: `onboarding.tasks`,
  `renameTask`, `retireTask` and `unretireTask` each check `onboarding.manage`
  themselves.
- **Groups.** Videos, Documents, and "No longer in use", which starts closed. A
  group with nothing in it isn't drawn.
- **What a row says.** The title; "Video" with its length, or "Read and sign"
  with the document's edition; and who a document is for. Both kinds of document
  say "Read and sign" here. What the server doesn't know is left out,
  except who a document is for: then the row says that we can't tell. A video
  whose length is missing says, once opened, that it can't be finished. This is
  the length a browser gave (`onboardingVersions.seconds`), not the measured one
  that finishing needs, so a row with a length doesn't prove that the video can
  be finished. The server gives no edition yet, so no row has one.
- **Rename** is there for a video in use. It changes the title for the people who
  run onboarding only. Whoever is given the video sees the title of the version
  they got, which a rename doesn't change, also when they get it afterwards. A
  document's title changes only when a new edition is published. A refusal shows
  the server's own words under the box, and what was typed stays. The box says at
  once when a title is too long. Cancel asks first once something was typed.
  Save with nothing changed closes the box and sends nothing. What was typed
  while a save ran stays in the box, which then says so.
- **Stop using it** takes it off nobody's list. It only can't be given to anyone
  new. **Bring it back** gives it to nobody by itself. Both ask first, and the
  question goes away with its row.
- **A replaced document** can't be brought back. Its row names the newest one in
  its place.
- **After stopping or bringing back** the row moves to its other group. The focus
  goes with it: to the row that is in use again, or to "No longer in use". A
  refusal shows the server's own words above the buttons, and nothing moves.
  After a rename the row stays in its group, and the focus goes back to Rename,
  unless the person has gone on to something else.

Not here yet: publishing a document, and which usual lists hold a task.
