# Publishing from the page of a document

`docs/onboarding-papers-screen.md` describes the page itself, and
`docs/onboarding-publish-paper.md` what publishing checks. The code is in
`src/app/admin/paper-publish.tsx`.

Below the files the page of a paper that waits has two boxes to tick and "Publish", for as
long as `paperPublishing.canPublish` says `open` for its file. Otherwise it says why not,
and both files can still be looked at.

"Publish" can always be pressed. As long as a file wasn't opened or downloaded, or a box
isn't ticked, it lists what is missing and sends nothing. Then it asks for the person's own
password. The question stays open until the server has answered. A password that isn't taken
is asked for again, and the ticks stay.

After `changed` and `lookAgain` the page gets both files again, and neither the opened
files nor the ticks count any more. When no answer comes, the page can't know whether it is
published. Its head no longer says "Not published yet", and it only leads to the list.

After `draftWording` a note says why in place of the boxes. After `already` the document no
longer waits, so the page says that it can't be shown. The list shows it under "Published".
An error in the server's own words, such as too many tries, is shown above the button. The
ticks stay, and it can be tried again.

When the server says that the file can't be used, its card says so in place of the files, and
nothing on the page tries again. Whoever goes back while it is on its way stays where they
went. They read a notice there when it was not published, or when no answer came. When their
session ends meanwhile, nothing opens and nothing is said, because somebody else may sign in
there.
