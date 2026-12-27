# The W-9 on the site

How a contractor gives the business a Form W-9. Each part has its own section
here.

## The form page

`/admin/w9` asks the questions on the official form, has the server fill in the
PDF, and shows it to be checked. Signing isn't built yet, and no task opens the
page yet. Until the server answers `state` with `canSign: true`, the page says
"W-9s can't be signed right now. Tell the owner."

It isn't a Next page. `src/app/admin/w9/route.ts` returns a whole document
(`html.ts`), because a Next page would also load the scripts that every page of
the site shares. The browser may load `public/admin/w9.js` and `w9.css` for it
and nothing else, and may only ask for addresses under `/admin/w9/`. So the page
can't use the admin's components: `w9.css` repeats the colors of
`src/app/admin/tokens.css`, and a change to one of those has to be made in
`w9.css` too.

The two calls send the admin sign-in in the `Authorization` header:

| Call                     | Sends                                               | Gets                                                                                                               |
| ------------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/w9/state`    | nothing                                             | `{ canSign: false }`, `{ canSign: true, test: false }` or `{ canSign: true, test: true, people: [{ id, label }] }` |
| `POST /admin/w9/preview` | `{ answers, taxNumber }`, or `{ person }` in a test | the unsigned PDF with a `W9-Proof` header, or status 422 with `{ box, message }`                                   |

`answers` is `W9Answers` in `tax/w9-form.ts`. `box` is one of its keys,
`taxNumber`, `business.code` or `business.text`. The message is shown at that
box, or under the button if that box isn't shown. Any other answer, also a
PDF without that header, shows "That didn't work. Nothing was saved. Try again."

- **Only `test: false` brings the real form.** With `test: true` there is only a
  list of made-up people, no box to type in, and TEST stays at the top. Any other
  answer counts as off.
- **Answers are kept only in the page's memory** and sent only in the body of
  `preview`. They are never in the address or in the browser's storage. Leaving
  or reloading the page loses them, and the page says so.
- **A check belongs to the answers it was made from.** Nothing can be changed
  while a check runs or is shown. "Change my answers" throws the check away and
  keeps the answers, with the number as dots. After 30 minutes the page does the
  same by itself.
- The PDF opens in the browser's own viewer, in a new tab, and the page asks the
  person to close that tab once they have read it. A browser without a viewer
  saves the file, and the page asks them to delete it.

To see the real form locally, answer `state` and `preview` in your own browser,
as `tests/e2e/w9.spec.ts` does, and type only made-up answers.
