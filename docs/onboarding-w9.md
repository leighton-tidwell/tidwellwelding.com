# The W-9 as a required task

## The task and its switch

Being built. One required task, of kind `taxform`, asks a contractor to fill in and sign Form W-9 on this site. Nobody can fill one in yet: the switch below is off, no public function turns it on, no screen opens the form, and no public function finishes the task.

- **The switch** for W-9s is `w9On`, in the one `signSettings` row. No row, no value, or anything but `true` means off. `w9CanBeSigned` (`convex/lib/signSwitches.ts`) reads it. It guards giving the task and finishing it: both ask `w9CanBeSigned`, in the same mutation that acts on the answer. It also decides whether `w9` counts as missing among the [starter tasks](onboarding-starter-tasks.md).
- **Making it.** Only the internal function `w9Task:make` makes the task. It takes the account to make it under, and the official blank form's key in Convex file storage, where documents are kept, with its size and SHA-256. It refuses any other SHA-256 than the official form's, revision March 2024. It compares the value it is given and doesn't open the file, so work that value out from the stored file itself and check the place and size first: a second run can't correct them. The key is the file's storage ID, exactly as Convex gives it. Run `make` within a day of storing the file: until then the file looks abandoned, and the daily cleanup deletes it. The task is for contractors and has one version: the blank form, never anybody's answers. It is on the list at once, also while the switch is off. A second run with the right SHA-256 and an account that exists changes nothing and answers `made: false`; any other is refused. The audit line names no person, because nobody is signed in.
- **Changing it.** `makeTask`, `addVersion` and `markReplaced` refuse this kind, and `renameTask` refuses it like any document. `retireTask` refuses it too, so it can't be removed. With the switch off nobody can be given one or finish one.
- **Giving it** goes through `onboarding.assign`, like any task. Somebody who has it open is skipped, also while the switch is off. Otherwise, while it is off, the call is refused and nothing else in it is given either. It is refused too for an employee, for an owner or developer whose work type isn't set, and for somebody who already signed one: they will update it instead. After it was waived, it can be given again.
- **Ending it.** It ends as `done` or `waived`, never as signed on paper or declined. `finishAssignment` marks it done only while the switch is on. A task that is already open stays open when it goes off.

## Who may see tax forms

The permission `taxforms.read` belongs to the Owner role only: a developer doesn't have it, no override can grant it to anyone, and nothing uses it yet.

## The finished PDFs

`tax/w9-finished.ts` makes the files from the answers, the tax number and the
signature. It only makes them: nothing calls it yet, and it stores and sends
nothing.

- **Only individuals:** people who sign for themselves, sole proprietors, and the
  only owner of an LLC that is taxed as part of their own taxes. Such an owner's
  name goes on line 1 and the LLC's on line 2. Any other kind on line 3a is
  refused, and line 3b and the codes on line 4 stay empty. The form page below
  still asks for them.
- **`makeUnsignedW9`** gives the filled-in form with an empty signature line, for
  the person to read. The same answers and number always give the same bytes, so
  a later fill can be compared with what the person saw.
- **`makeSignedW9`** fills in the blank form again. It adds the typed name, the
  date and the Central time on the signature line, and one more page with the
  certification, the name and the time.
- **The typed name** is checked with `requireTypedName`, as on a paper. It also
  has to fit on the line, in letters that the font has. Otherwise it is refused,
  never cut.
- **A text that contains the tax number** is refused, also when the digits have
  spaces or other characters between them.
- **Errors** name the box, never what was typed in it.
- **`test: true`** prints TEST across every page. Only production leaves it out.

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
