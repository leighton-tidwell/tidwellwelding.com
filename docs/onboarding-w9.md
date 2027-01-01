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

## The form page

`/admin/w9` is where a contractor fills in, reads and signs the official form,
and saves the signed copy. The W-9's row in "Your required tasks" opens it in
the same tab, for an open W-9 and for a signed one. It has to be the same tab,
because only that tab knows the sign-in.

It isn't a Next page. `src/app/admin/w9/route.ts` returns a whole document
(`html.ts`), because a Next page would also load the scripts that every page of
the site shares. The browser may load `public/admin/w9.js` and `w9.css` for it
and nothing else, and may only ask for addresses under `/admin/w9/`. So the page
can't use the admin's components: `w9.css` repeats the colors of
`src/app/admin/tokens.css`, and a change to one of those has to be made in
`w9.css` too.

The steps:

1. **The questions.** The form is for one person: in their own name, or for an
   LLC that they own alone and that is taxed as part of their own taxes. For
   anything else, for somebody who isn't a U.S. person and for somebody without
   a number yet, the page stops and gives the office's phone number.
2. **The check.** The person opens the filled-in form and shows the number
   before they can go on. They can save and print it too. That file is named
   "W-9 not signed.pdf".
3. **Signing.** They agree to sign electronically, read the certification of the
   official form, type their name and password, and press "Sign and send my
   W-9". The certification in `html.ts` is the form's own text, word for word. A
   new revision of the form means a new text there.
4. **Done.** The date and "Save my copy". The site gives the copy once. Later
   the page shows only the date and "Send a new W-9".

The calls send the admin sign-in in the `Authorization` header:

| Call                     | Sends                                                                     | Gets                                                                            |
| ------------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `GET /admin/w9/state`    | nothing                                                                   | `{ canSign, consent, signed, attempt }`                                         |
| `POST /admin/w9/preview` | `{ answers, taxNumber }`                                                  | the unsigned PDF with the headers `W9-Proof` and `W9-Attempt`, or a refusal     |
| `POST /admin/w9/sign`    | the same, and `{ attemptId, proof, typedName, password, consentVersion }` | the signed PDF, or a refusal                                                    |
| `POST /admin/w9/status`  | `{ attemptId }`                                                           | `{ status }`: `ready`, `pending`, `committed`, `failed`, `expired` or `unknown` |

`answers` is `W9Answers` in `tax/w9-form.ts`. A refusal is `{ code }`, or
`{ box, message }` with one of the keys of `answers` or `taxNumber` as `box`. The
page shows that message at the box. It has its own words for every code.

- **Answers are kept only in the page's memory.** They are never in the address
  or in the browser's storage. Leaving or reloading the page loses them, and the
  page says so.
- **What is signed is what was checked.** Nothing can be changed while a check
  runs or is shown, and signing sends the checked answers again. "Change my
  answers" throws the check away and keeps the answers.
- **An old form asks for the number again.** The other answers stay.
- **"Nothing was saved" is only said when that is sure.** After a lost answer to
  `sign`, the page asks `status`. Until the answer is `failed` or `expired`,
  nobody can start again there. With `ready` the same W-9 can be sent again.
- A browser that can't show a PDF saves the file instead of opening it.

To see the page locally without the server's part, answer the calls in your own
browser, as `tests/e2e/w9.spec.ts` does, and type only made-up answers.
