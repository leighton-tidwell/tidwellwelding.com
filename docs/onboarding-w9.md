# The W-9 as a required task

## The task and its switch

Being built. One required task, of kind `taxform`, asks a contractor to fill in and sign Form W-9 on this site. Nobody can fill one in yet: the switch below is off, no public function turns it on, no screen opens the form, and nothing calls the functions that sign one.

- **The switch** for W-9s is `w9On`, in the one `signSettings` row. No row, no value, or anything but `true` means off. `w9CanBeSigned` (`convex/lib/signSwitches.ts`) reads it. It guards giving the task, each step of signing and finishing the task: each asks `w9CanBeSigned`, in the same mutation that acts on the answer. It also decides whether `w9` counts as missing among the [starter tasks](onboarding-starter-tasks.md).
- **Making it.** Only the internal function `w9Task:make` makes the task. It takes the account to make it under, and the official blank form's key in Convex file storage, where documents are kept, with its size and SHA-256. It refuses any other SHA-256 than the official form's, revision March 2024. It compares the value it is given and doesn't open the file, so work that value out from the stored file itself and check the place and size first: a second run can't correct them. The key is the file's storage ID, exactly as Convex gives it. Run `make` within a day of storing the file: until then the file looks abandoned, and the daily cleanup deletes it. The task is for contractors and has one version: the blank form, never anybody's answers. It is on the list at once, also while the switch is off. A second run with the right SHA-256 and an account that exists changes nothing and answers `made: false`; any other is refused. The audit line names no person, because nobody is signed in.
- **Changing it.** `makeTask`, `addVersion` and `markReplaced` refuse this kind, and `renameTask` refuses it like any document. `retireTask` refuses it too, so it can't be removed. With the switch off nobody can be given one or finish one.
- **Giving it** goes through `onboarding.assign`, like any task. Somebody who has it open is skipped, also while the switch is off. Otherwise, while it is off, the call is refused and nothing else in it is given either. It is refused too for an employee, for an owner or developer whose work type isn't set, and for somebody who already signed one: they will update it instead. After it was waived, it can be given again.
- **Ending it.** It ends as `done` or `waived`, never as signed on paper or declined. `finishAssignment` marks it done only while the switch is on. A task that is already open stays open when it goes off.

## The signing records

`convex/taxForms.ts` keeps what the server knows of each signing. Our own web server will call it for the signed-in person; it doesn't yet. The answers, the taxpayer number and anything about the readable form never go to Convex.

- **Who may call it.** Anybody can reach a Convex function, so each one first compares `serverKey` with `W9_SERVER_KEY`, a setting on the Convex deployment of at least 32 characters. While that isn't set, or is shorter, every call is refused.
- **An attempt** (`taxFormAttempts`) is one try. `start` makes it when the form is checked: `ready`, for 30 minutes. A new check takes the place of one where signing hasn't begun. `begin` makes it `pending`, for 5 minutes, and gives the record ID, version and time to put on the form; a new check is refused meanwhile. `finish` makes it `committed`, or `failed` when it refuses. A `ready` or `pending` one whose time is up counts as `expired`, also before the row says so.
- **A signed form** (`taxForms`) is one row: the name, SHA-256 and wrapped key of the encrypted file, the version of the wording agreed to, the signing time from `begin`, and the same facts about the signer as for a signed document. It doesn't keep the name as typed, only whether it differs from the account's. Only `finish` adds rows, and nothing changes or removes one. It saves the row, finishes the task and ends the attempt together, or does none of it.
- **What can be signed** is the person's open W-9 task, or, once they signed one, a newer version, which leaves the onboarding records alone. The switch has to be on, the wording has to be checked (`convex/lib/consent.ts`), and the form has to fit the person's work type. `state`, `start`, `begin` and `finish` each ask all of this again. If the task, the last signed version or the wording is another one than at the check, `begin` and `finish` refuse, and the form has to be checked again.
- **Limits.** 20 checks in each fixed window of 15 minutes, and 3 signed forms in 24 hours, for each person. `begin` asks for the password again, and wrong ones count towards the same limits as everywhere else.
- **The wording.** `begin` also takes the version of the wording the person was shown, and answers `consentChanged` if another one counts by then.
- **Answers.** What a person can run into is returned, not thrown, because an error would undo the count of a check or a wrong password. `start`, `begin` and `finish` give the reason as a `code`. `state` only says `canSign: false`, and `status` says `unknown` for an attempt that isn't the person's own. `noSignIn` covers every way of not being signed in. A person whom open tasks lock out of the console is still let in here. Asking `finish` again about a saved form answers `committed`, also after signing out.
- **An error from `finish`** saves nothing and leaves the attempt `pending` until its time is up. It comes mostly from file details that `begin` didn't ask for, such as another record's name.
- **The file of a try that didn't end well.** Call `expire` with the record ID before deleting it, and delete it only after the answer is `failed` or `expired`.
- **`state` and `status` change nothing and are mutations all the same,** because our server asks them. A query could still answer for a sign-in that has just ended ([Files](onboarding-lock.md#files)).

## Who may see tax forms

The permission `taxforms.read` belongs to the Owner role only: a developer doesn't have it, no override can grant it to anyone, and nothing uses it yet.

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
