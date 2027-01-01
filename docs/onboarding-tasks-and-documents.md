# The Videos page

The page where the people who run onboarding see the videos from Resources,
whether each is ready to give, and which default lists it is on. They can stop
using one here, and those who may give videos can bring it back. Documents can
be stopped and brought back here too, and nowhere else. It is in
`src/app/admin/task-list.tsx`. What the server does is in
[Roles, permissions and jobs](admin-rbac-jobs.md#required-onboarding).

Saving a video in Resources puts it here. Videos from before that get here
through a job that is
[run once by hand](admin-rbac-jobs.md#required-onboarding). A video can't be
given as required until the server has
[read its files](onboarding-video-files.md), which it doesn't do yet, except
[by hand](onboarding-video-files.md#reading-one-file-by-hand). This page has no
button to give one: that is on [Give tasks](onboarding-give-tasks.md).

- **Who gets there.** `/admin?screen=task-list` needs `onboarding.manage`. The
  way there is the row "Videos" under "Set up", on Onboarding and in Settings
  ([The Onboarding page](onboarding-default-lists.md)), and the way back leads
  to Onboarding. Anyone else gets their opening screen. The console only decides
  what to show: `onboarding.tasks`, `retireTask` and `unretireTask` each check
  `onboarding.manage` themselves.
- **Groups.** "Ready to give", "Not ready yet", "Documents", and "No longer in
  use", which starts closed. Only Documents is always there: its first row leads
  to the documents to sign: the published ones with who has each and, for the
  two accounts that run signing, the ones that wait to be published
  ([The pages for documents to sign](onboarding-papers-screen.md)).
- **Ready or not** is the `state` the server gives with each video
  ([Files of a video task](onboarding-video-files.md)). A video that isn't ready
  says why: the file hasn't been checked yet, it is being checked, or we can't
  use all of its files. While reading is switched off, a video hasn't been checked
  yet unless its files were
  [read by hand](onboarding-video-files.md#reading-one-file-by-hand): all of
  them, or one that failed.
- **What a video's row says.** Its title, its length, and, while it is in use,
  on how many default lists it is. The length is the one the server read. Until
  there is one it is what a browser gave (`onboardingVersions.seconds`), or none
  if we can't use all of its files.
- **Default lists.** Counted are the lists `onboarding.usualLists` gives this
  person, so "On none of your lists" doesn't rule out a list of somebody else.
  Opened, the row has a link to each. Somebody who gets no list at all isn't
  told how many there are. Names and files are changed in Resources.
- **What a document's row says.** The title, what someone does with it, and who
  it is for. The words come from the task's kind: `sign` says "Read and sign",
  `acknowledge` "Open it, then sign that you received it", and the W-9 "Fill in
  and sign". A paper of the kind `sign` that is only received says "Read and
  sign" here too. When the server doesn't know who it is for, the row says that
  we can't tell. The server gives no edition yet, so no row has one.
- **Stop using it** takes it off nobody's list. It only can't be given to anyone
  new. **Bring it back** gives it to nobody by itself, but a task on a
  [default list](onboarding-default-list.md) is given with that list again. Both
  ask first. The question goes away when the task does, or when somebody else has
  stopped it or brought it back. While a change is on its way to the server, the
  other rows' buttons wait.
- **A document to sign** is brought back only by the two accounts that run signing
  (`runsSigning` of `people.me`), and the server checks that too. Everybody else
  sees who can, instead of the button, and can still stop using it.
- **A video** is brought back only by an owner or somebody who manages Resources
  (`resources.manage`), the same people who can give one. The server checks that
  too (`mayGiveVideos`). Everybody else sees "Only somebody who manages Resources
  can bring this video back." instead of the button, and can still stop using it.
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
  brought back either. The server marks it with `deleted`, and its row says so
  instead of having a button
  ([The files of a video that is a task](onboarding-task-files.md)).
- **After a change** the row moves to its other group. The focus goes with it: to
  the row that is in use now, or to "No longer in use". A refusal shows the
  server's own words above the button, and nothing moves.
- **A video that gets ready while its row is open**, or the other way round,
  changes group by itself. The row stays open, and the focus, an open question, a
  change on its way and a refusal stay with it.

Not here: publishing a document, which is done on its own page
(`docs/onboarding-publish-page.md`).
