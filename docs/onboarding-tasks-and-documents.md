# Tasks and documents

The page where the people who run onboarding see every video and document for
it, stop using one, and bring it back. It is in `src/app/admin/task-list.tsx`.
What the server does is in
[Roles, permissions and jobs](admin-rbac-jobs.md#required-onboarding).

Saving a video in Resources puts it here; one from before that shows after its
next save. A video can't be given to anyone yet.

- **Who gets there.** `/admin?screen=task-list` needs `onboarding.manage`, and
  so does the link to it on People. It belongs to the People section, so it
  also needs `users.read`; its way back leads there. Anyone else gets their
  opening screen. The console only decides what to show: `onboarding.tasks`,
  `retireTask` and `unretireTask` each check `onboarding.manage` themselves.
- **Groups.** Videos, Documents, "Not in use yet", and "No longer in use", which
  starts closed. Only the W-9 can be under "Not in use yet": it can't be stopped
  once it is in use, so one that isn't in use never was. A group with nothing in
  it isn't drawn.
- **What a row says.** The title; "Video" with its length, or what someone does
  with the document, with its edition; and who a document is for. A document to
  agree to says "Read and sign", one to receive "Open it, then sign that you
  received it", and the W-9 "Fill in and sign".
  What the server doesn't know is left out,
  except who a document is for: then the row says that we can't tell. A video
  whose length is missing says, once opened, that it can't be finished. This is
  the length a browser gave (`onboardingVersions.seconds`), not the measured one
  that finishing needs, so a row with a length doesn't prove that the video can
  be finished. The server gives no edition yet, so no row has one. A video in
  use says, once opened, that its name and files are changed in Resources.
- **Stop using it** takes it off nobody's list. It only can't be given to anyone
  new. **Bring it back** gives it to nobody by itself. Both ask first, and the
  question goes away with its row.
- **Start using it** is the W-9's own button. It gives the W-9 to nobody by
  itself, and asks first too. The server refuses while either of
  [its two switches](onboarding-w9.md) is off. Once in use, the W-9 is under
  Documents, and its row says, once opened, that it can't be taken out of use.
- **A replaced document** can't be brought back. Its row names the newest one in
  its place.
- **After a change** the row moves to its other group. The focus goes with it: to
  the row that is in use now, or to "No longer in use". A refusal shows the
  server's own words above the button, and nothing moves.

Not here yet: publishing a document, and which usual lists hold a task. A video
in Resources is renamed there.
