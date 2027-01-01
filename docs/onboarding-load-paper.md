# Loading a test paper

Every real document is uploaded ([Uploading a paper](onboarding-upload-paper.md)). Loading
is only for the made-up papers of the local seed and browser tests, on a local backend.

`paperLoading.loadPaper` takes only the papers on `TEST_PAPERS` in
`convex/lib/signPapers.ts`, and only on a local backend. Anywhere else it refuses all of
them. It saves a paper the way an upload does, as a draft in `signDrafts`, without
cleaning it: a test paper may have 4 MiB and 150 pages, more than an upload. Nothing can
change or throw away a draft that was loaded.

`tests/e2e/load-sign-paper.spec.ts` loads made-up papers on the local stack, one of them
exactly 4 MiB. The browser tests' setup first gives a local backend without
`ADMIN_OWNER_ID` an owner account and puts its ID there. `scripts/lib/load-sign-paper.mjs`
does the sending, with the local backend's own key.

## What it answers

`accepted`, also when the paper was there already, or `refused`. Then the newest row in
`signLoads` has the reason, and nothing else changed. What it checks is in "Where a file
is kept" in [Opening and signing a paper](onboarding-papers.md).

| Reason            | What to look at                                                            |
| ----------------- | -------------------------------------------------------------------------- |
| `unknown site`    | This isn't a local backend                                                 |
| `not on the list` | It isn't a test paper                                                      |
| `wrong size`      | The file isn't the one that was named, or the script found none to send    |
| `bad day`         | The day of the yes isn't a real day, or is still to come                   |
| `bad words`       | The words aren't exactly the six texts, or one can't be used               |
| `other words`     | The words aren't exactly the ones on the list                              |
| `published`       | The paper is published, so it can't be loaded again                        |
| `other draft`     | It is there already, with another day, other words or for another owner    |
| `file gone`       | The draft is there, but not its file. `storeLostFileAgain` stores it again |
