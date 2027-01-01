# Reading and signing a paper

`src/app/admin/read-and-sign.tsx` is the page for a task of the kind `sign`: a paper to
agree to, or one that is only received. How a task gets its page:
`docs/onboarding-open-a-task.md`.

A task of the kind `acknowledge` has no page yet. The server doesn't open one:
`papers.open` takes only a task of the kind `sign`.

## The steps

1. **To sign here, agree to this first.** It shows the wording from
   `signing.currentConsent`, with an empty box to tick. New wording clears the
   tick and brings the person back here.
2. **Read and add your name.** It has a box for the name. Once the file has come, it
   also shows the statement with an empty box to tick (`src/app/admin/name-step.tsx`). A
   document that changed clears the tick.
3. **Check it, then sign.** It asks for the password and shows once more what gets
   signed (`src/app/admin/check-step.tsx`): the document's title, edition and date,
   what the person says, the name and email on their account, and the name they typed.
   It also says that they sign electronically, on this phone or computer. An account
   without a name shows "no name".
   A name that differs from the one on the account is pointed out, not refused. The
   name and email come from `people.me`, so a change to the account shows at once.
   Until they are there, nothing can be signed.

Step 2 has a link to the person's profile, to correct their name there. Someone who is
locked can't open their profile, so they don't get the link. Going there clears the
steps.

The step isn't in the address. A reload starts again at step 1, and the browser's
Back button leaves the page.

Every step says "Prefer paper? Ask the office." That is text only and sends nothing.

Without a connection, the page of an open paper says "You're offline. What you typed
stays here."

## "I don't want to sign"

Every step ends with this button (`src/app/admin/wont-sign.tsx`). It opens a box for an
optional text, and "Tell the office" sends the answer, with the text if there is one,
through `onboardingMessages.send` ([Messages about a required task](onboarding-messages.md)).
That signs nothing and closes nothing.

- Once it is sent, "You told the office you don't want to sign." stands in place of the
  button, with the time from the server. It comes from `sent` in `onboarding.mine`, so
  it is there after a reload too, and also once the message was marked handled. The
  page sends it once for a task.
- The note takes the focus from the box it was sent with. Somebody who has gone on by
  then, such as to their password, keeps the focus and what they typed there, and a
  status message says the note's first sentence to a screen reader.
- The steps stay as they are, and the person can still sign.
- What they typed stays after an error and on another step. Pressing the button again
  closes the box and clears it, and so does a reload.
- While a signature is on its way, nothing is sent.
- Nobody gets an email or a text about it. The account that decides sees it on the
  document's page.

## The paper

Open and Download stand next to every step. Each press calls `papers.open`, which
counts it, so nothing calls it before a press (`src/app/admin/use-pdf.ts`).

- **Open** makes the new tab right at the press, before it asks the server, because
  a browser blocks a tab that comes later. When the tab is blocked, the server isn't
  asked.
- The file's address works in this browser only. It ends when the next file comes,
  or when the page closes.
- The page says when the site sent the file, by the server's clock (`releasedAt`). It
  doesn't say that anybody read it.
- When the server refuses, the page shows the server's own sentence and keeps what the
  person ticked and typed. If the paper turns out to be signed by then, such as in
  another tab, the page shows "Signed" or "Received".

## Signing

One press on the red button does two calls: `signing.confirmPassword`, then
`papers.sign`. The password box goes as soon as the password is accepted. When an
earlier try already had it accepted, only the second call is made. The second gets what
was on the page: the tidy name, the file's and the statement's SHA-256, agreed or
received, and the wording agreed to. While they run, no other press counts. After 2
seconds the page says "Waiting for confirmation. Keep this page open." Then it shows
"Signed" or "Received", with the time from the server.

"Received" is for a paper that is only received. The task's `act` says so
([Opening a required task](onboarding-open-a-task.md)), so it is the same right after
signing, after a reload and in the list.

- Signing and a press on Open or Download wait for each other. The server counts a
  password only for the file it sent last, so after each such press the page asks for
  the password again, in an empty box that hides it.
- Signing out, leaving or closing the tab while the signature is on its way asks first.
  Before that press nothing asks, since nothing is saved yet. Only signing out and
  closing the tab also ask while "Tell the office" is being sent.

After every error, the page first asks the server for the task again
(`src/app/admin/signed-now.ts`), because this try or one in another tab may have signed
it. If it is signed, the page shows "Signed" or "Received". It asks with a request of
its own: the answers the page already holds can be older than the signature.

When it isn't signed, nothing typed is lost but a password that the server accepted
or refused. The table is in `sign-paper.ts`. Its test looks for most of these sentences
in the server's files, so rewording one of those there fails it.

| The server says                                                         | The page                                         |
| ----------------------------------------------------------------------- | ------------------------------------------------ |
| The password is wrong or no longer counts, or there were too many tries | Says so at the password box                      |
| Something about the name                                                | Goes to step 2, at the name                      |
| The document or its statement has changed                               | Goes to step 2. It has to be opened and ticked   |
| The document's file has changed                                         | Stays on step 3 and says to tell the office      |
| The consent wording has changed                                         | Goes to step 1. It has to be ticked              |
| The task isn't open                                                     | Says that the task was closed meanwhile          |
| Something went wrong                                                    | "Not signed yet." It can be pressed again        |
| Anything else                                                           | Shows the server's sentence above the red button |
| No answer                                                               | Says to press again: that never signs twice      |

After "No answer" to `papers.sign`, or "Something went wrong", the first try can still be
running. From then on the page doesn't say "No signature was saved.", "Nothing was signed."
or "Nothing is signed until you press the button below." It doesn't say so either when
the task couldn't be read again after `papers.sign` was called. If only the password call
got no answer, nothing was sent to sign, and the last sentence stays.

After such an unclear answer, the page also leaves "Nothing was signed." out of the
server's own reasons. It says to open the document again to see whether it was signed,
with a button to the list. When the task couldn't be read again, it says the same after
"Something went wrong" and after the answer that the task isn't open.

## Signed

The same page shows right after signing and whenever the person comes back to it.

- **Your signed copy** (`src/app/admin/signed-copy.tsx`) has Open and Download. The
  server makes the copy after the signature, so it can answer that it isn't ready. The
  page then says so, and the person can press again. It asks only on a press, because
  the server limits how often one person can ask.
- When the server says why there is no copy, such as too many openings or a file that has
  changed, the page shows that sentence. For any other error it says that the signature
  is saved, and to try again or ask HR for a copy.
- **Next task** goes to the first other open task that fits and has a page. Without one,
  only the way back to the list is there.

## When the paper closes

What the person ticked and typed is held by the open steps only, never in the
browser's storage. When someone else closes the task, the steps go. The page then says
"This task was closed while you had it open. You didn't sign it here, and nothing
you filled in for signing was saved.", how the task ended, and the way back to the list.
Someone who comes later sees only the last two.

When the paper no longer fits the person's work type, `required-task.tsx` takes the whole
page away and says so. A password check that is still running then ends without a call to
`papers.sign`.
