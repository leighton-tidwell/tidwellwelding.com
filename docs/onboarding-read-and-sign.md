# Reading and signing a paper

`src/app/admin/read-and-sign.tsx` is the page for a paper to sign, or to sign for as
received. So far it has the first two steps, the page a signed or closed paper ends on,
and nothing opens it yet.

## The steps

1. **To sign here, agree to this first.** It shows the wording from
   `signing.currentConsent`, with an empty box to tick. New wording clears the
   tick and brings the person back here.
2. **Read and add your name.** Once the file has come, it shows the statement with
   an empty box to tick, and a box for the name (`src/app/admin/name-step.tsx`). A
   document that changed clears the tick.
3. **Check it, then sign.** Only its heading so far.

Step 2 has a link to the person's profile, to correct their name there. Someone who is
locked can't open their profile, so they don't get the link. Going there clears the
steps.

The step isn't in the address. A reload starts again at step 1, and the browser's
Back button leaves the page.

Every step says "Prefer paper or don't want to sign? Ask the owner." That is text
only and sends nothing.

## The paper

Open and Download stand next to every step. Each press calls `papers.open`, which
counts it, so nothing calls it before a press (`src/app/admin/use-pdf.ts`).

- **Open** makes the new tab right at the press, before it asks the server, because
  a browser blocks a tab that comes later. When the tab is blocked, the server isn't
  asked.
- The file's address works in this browser only. It ends with the next press, or when
  the page closes.
- The page says when the site sent the file, by the server's clock (`releasedAt`). It
  doesn't say that anybody read it.
- When the server refuses, the page shows the server's own sentence and keeps what the
  person ticked and typed. If the paper turns out to be signed by then, such as in
  another tab, the page shows "Signed".

## While signing is paused

`signing.isOn` tells the page of a paper to sign whether signing is on, for the person's
own open task only. A paper to sign for as received doesn't ask.

- Off as they arrive: "Signing here is paused." stands in place of the steps. The
  document still opens.
- Turned off later: the same, with "Not signed. Nothing was recorded." once they have
  ticked something or gone on. Turned on again, they are back at their step.
- A signed paper shows "Signed", whatever the switch says.

## Signed

The same page shows right after signing and whenever the person comes back to it.

- **Your signed copy** (`src/app/admin/signed-copy.tsx`) has Open and Download. The
  server makes the copy after the signature, so it can answer that it isn't ready. The
  page then says so, and the person can press again. It asks only on a press, because
  the server counts every ask.
- When the server says why there is no copy, such as too many openings or a file that has
  changed, the page shows that sentence. For any other error it says that the signature
  is saved, and to try again or ask HR for a copy.
- **Next task** goes to the first other open task that fits and has a page. Without one,
  only the way back to the list is there.

## When the paper closes

What the person ticked and typed is held by the open steps only, never in the
browser's storage. When someone else closes the task, the steps go. The page then says
"This task was closed while you had it open. You didn't sign it here, and what you
typed wasn't saved.", how the task ended, and the way back to the list. Someone who
comes later sees only the last two.
