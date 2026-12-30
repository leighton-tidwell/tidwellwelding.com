# Reading and signing a paper

`src/app/admin/read-and-sign.tsx` is the page for a paper to sign, or to sign for as
received. So far it has the page a signed or closed paper ends on, not the steps before
that, and nothing opens it yet.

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

When someone else closes the task while the page is open, the page says
"This task was closed while you had it open. You didn't sign it here, and what you
typed wasn't saved.", how the task ended, and the way back to the list. Someone who
comes later sees only the last two.
