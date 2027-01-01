# Giving from the page of a document

`docs/onboarding-papers-screen.md` describes the page itself, and
`docs/onboarding-give-paper.md` what giving checks. The code is in
`src/app/admin/paper-give.tsx`.

The two accounts get "Give to someone" on a published document that is in use, also while
others have it. The list has the people from `paperGiving.people`, without the one who is
signed in. Somebody who has the document open or signed it stands in the list as "Has it
already" and can't be picked. After "Give to someone" the page asks `paperGiving.person`
for the account and shows its email, age and inviter in the question, with a warning when
it was made less than 14 days ago. Then `paperGiving.give` gets the password of whoever is
signed in.

The page has no rule of its own for who can get it. `mayGiveAnyone` of
`paperState.document` says whether there is a list, and `paperGiving.people` who is in it.
Without a list the same place says that it can't be given right now. Owners and developers
read there that nobody can give it while `runsSigning` is `nobody`.

Under "Who has it", each person whose task was closed can be given it again, when
`mayGive` of their entry says so. After a refusal the account that can't decide about it
reads who can. Nobody is offered that for their own document.

A question goes away as soon as its answer can't be yes any more, because the list and the
document change by themselves. When no answer comes, the page can't know whether they got
it. The part that asked then shows no button to give it until "Look again" was pressed.
Whoever went back before the answer reads a notice where they are now when it wasn't given,
or when no answer came.
