# The W-9 as a required task

## The task and its switches

Being built. One required task, of kind `taxform`, asks a contractor to fill in and sign Form W-9 on this site. Nobody can fill one in yet: both switches below are off, no public function turns one on, no screen opens the form, and no public function finishes the task.

- **Two switches** sit in the one `signSettings` row: `signingOn` for signing documents here and `w9On` for W-9s. No row, no value, or anything but `true` means off. `w9CanBeSigned` (`convex/lib/signSwitches.ts`) needs both. Bringing the task into use, giving it and finishing it each ask it, in the same mutation that acts on the answer.
- **Making it.** Only the internal function `w9Task:make` makes the task. It takes the account to make it under, and the official blank form's key in the signing bucket, the place meant for documents, which isn't set up yet, with its size and SHA-256. It refuses any other SHA-256 than the official form's, revision March 2024. It compares the value it is given and doesn't open the file, so work that value out from the stored file itself and check the place and size first: a second run can't correct them. The task is for contractors, starts out of use and has one version: the blank form, never anybody's answers. A second run with the right SHA-256 and an account that exists changes nothing and answers `made: false`; any other is refused. The audit line names no person, because nobody is signed in.
- **Changing it.** `makeTask`, `addVersion` and `markReplaced` refuse this kind, and `renameTask` refuses it like any document. `unretireTask` brings it into use only while both switches are on. Once in use, it can't be retired: turning W-9s off stops it instead.
- **Giving it** goes through `onboarding.assign`, like any task. Somebody who has it open is skipped, also while a switch is off. Otherwise, while a switch is off, the call is refused and nothing else in it is given either. It is refused too for an employee, for an owner or developer whose work type isn't set, and for somebody who already signed one: they will update it instead. After it was waived, it can be given again.
- **Ending it.** It ends as `done` or `waived`, never as signed on paper or declined. `finishAssignment` marks it done only while both switches are on. A task that is already open stays open when a switch goes off.

## Who may see tax forms

The permission `taxforms.read` belongs to the Owner role only: a developer doesn't have it, no override can grant it to anyone, and nothing uses it yet.
