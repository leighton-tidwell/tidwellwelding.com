# Giving from the page of a document

`docs/onboarding-papers-screen.md` describes the page itself, and
`docs/onboarding-give-paper.md` what giving checks. The code is in
`src/app/admin/paper-give.tsx`.

People with `onboarding.give.anyone` get "Give to someone" on a published document
that is in use, also while others have it. The list has the people from `paperGiving.people`,
also you, if you can have it, marked "(you)". Somebody who has the document open or signed
it stands in the list as "Has it already" and can't be picked. After "Give to someone"
the page asks `paperGiving.person` for the account and shows its email, age and inviter
in the question, with a warning when it was made less than 14 days ago. Then
`paperGiving.give` gets the password of whoever is signed in.

The page has no rule of its own for who can get it. `mayGiveAnyone` of
`paperState.document` says whether there is a list, and `paperGiving.people` who is in it.
If a document is in use and not withdrawn but has no list, people with the permission
and the two accounts that run signing read "It can't be given right now". Without the
permission, when `runsSigning` is `nobody`, the page says to check the owner's account.

Only the accounts that run signing get "Give again" under "Who has it". Others use the list.
The button is for somebody else whose task was closed, when
`mayGive` of their entry says so. After a refusal the account that can't decide about it
reads who can. Nobody is offered that for their own document.

A question goes away as soon as its answer can't be yes any more, because the list and the
document change by themselves. When no answer comes, the page can't know whether they got
it. The part that asked then shows no button to give it until "Look again" was pressed.
Whoever went back before the answer reads a notice where they are now when it wasn't given,
or when no answer came.
