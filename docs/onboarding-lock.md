# The onboarding lock

Open onboarding tasks will lock the console for a person until they are done. **There is no lock yet.** Nobody can be locked, and `people.me` answers `locked: false` for everybody. What is here is the rule for who it will be for, a function that asks it about one person, and the split between the calls that will stop for a locked person and the few that will go on.

## Who it will be for

`closesFor` in `convex/lib/onboardingLock.ts` says whether open tasks close the console for a person, and from when. It reads nothing itself: the caller gives it the person, their tasks, the kinds of the starter tasks they are missing (see below), the two switches for signing and the server's time. Whether the lock is on at all is a question of its own, `lockIsOn` in the same file.

Never for an owner, a developer or somebody whose work type is employee. `lockCanCover` answers that part alone, so a caller asks it first and reads the rest only for the others. No work type counts as contractor ([work type](onboarding-work-type.md)).

For the others a task counts while it is open and required and no switch holds it back:

| Kind                      | Counts while                      |
| ------------------------- | --------------------------------- |
| Video                     | Always                            |
| Document, to read or sign | Signing is on                     |
| W-9                       | Signing is on and W-9s are on too |

Only the switches hold a task back. A document that doesn't fit the person's work type and a video that can't be started yet still count, until somebody fixes or closes them.

[Starter tasks](onboarding-starter-tasks.md) are the fixed set that a new contractor has to be given for their role. One that the person was never given, or has only as optional now, counts too, as an open task without a due date. The switches hold it back like any other. One that is still required and has ended doesn't count, however it ended.

"Marked" below means that `onboardedAt` is set on their account ([when that happens](onboarding-due-dates.md#when-somebody-is-marked-as-finished)). Nobody is marked yet.

| The person                                           | Closed                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Has no task that counts                              | No                                                                                             |
| Isn't marked as finished with onboarding yet         | Now, whatever the due dates                                                                    |
| Is marked, and a task that counts has no due date    | Now                                                                                            |
| Is marked, and every task that counts has a due date | From midnight in Granbury after the first of those days ([due dates](onboarding-due-dates.md)) |

A due date that isn't a real day from 2000 to 2100, written as `YYYY-MM-DD`, counts as none. A check that has to know whether somebody is or will be locked, whatever the switches say today, passes `AS_IF_ON`.

## Whether somebody is locked now

`isLockedNow` in `convex/lib/onboardingLockNow.ts` answers this for one person. **Nothing calls it yet.** It asks in this order:

1. `lockIsOn`. With the setting off the answer is no, and nothing else is read.
2. `lockCanCover`, and whether the account is off. The answer is no for somebody the lock can't cover and for an account that is off.
3. The two switches, the starter tasks and all of the person's tasks. They go to `closesFor` with the server's own time: a caller can't pass one.

## Two ways in

Both are in `convex/lib/access.ts`, and today they let the same people in.

| Gate                                                  | Once there is a lock        |
| ----------------------------------------------------- | --------------------------- |
| `requireSession`, `requireAccess`, `requireWidest`    | Will refuse a locked person |
| `requireSessionEvenLocked`, `requireAccessEvenLocked` | Will still let them in      |

`requireAccessEvenLocked` asks for a permission just like `requireAccess`. The rest is the same for both: no session, one that has ended, a deactivated account or no role is refused. Use an "even locked" one only for what a locked person has to be able to do, and only on their own rows. A function that also gives somebody else's row to a person with a permission asks `requireAccess` as well for that.

## What will work for a locked person

| Call                                                                        | For                                                                              |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `people.me`                                                                 | Who is signed in, and `locked`                                                   |
| `people.signedIn`                                                           | Whether the session still counts. Answers `null` or refuses, and changes nothing |
| `auth.logout`                                                               | Signing out                                                                      |
| `onboarding.mine`                                                           | Their own tasks                                                                  |
| `onboarding.start`                                                          | Starting the video of their own open task. It gives no file                      |
| `onboardingMessages.send`                                                   | Telling HR about their own open task                                             |
| `onboardingOpenFile.openFile`                                               | The files of the video of their own task, once they started it                   |
| `onboardingVideos.get`, `onboardingVideos.start`, `onboardingVideos.report` | Their place in the video of their own open task. None of them gives the file     |
| `signing.confirmPassword`                                                   | Giving their password again                                                      |
| `signing.currentConsent`                                                    | Reading the consent wording before they sign                                     |
| `signing.isOn`                                                              | Whether signing is on, before they sign the document of their own open task      |
| `papers.open`                                                               | Getting the document of their own open task to sign                              |
| `papers.sign`                                                               | Signing the document of their own open task                                      |
| `papers.openSigned`                                                         | Getting the finished copy of what they signed themselves                         |
| `timeClock.myDay`                                                           | What is running on their clock, and their hours today and this week (`time.own`) |
| `timeClock.clockOut`, `timeClock.addPunchLocation`                          | Clocking out, and adding where they made their own punch (`time.own`)            |

`papers.open`, `papers.sign` and `papers.openSigned` are actions, so their internal steps use the gate, through helpers in `convex/lib/signing.ts`:

- `papers.open`: `papers.find` and `papers.release`, both through `requirePaper`.
- `papers.sign`: `papers.prepare`, through `prepareSignature`, and `signing.recordSignature`, through `saveSignature`. Nothing else calls `recordSignature`.
- `papers.openSigned`: `signedCopyOpens.locate` and `signedCopyOpens.releaseCopy`, both through `requireSignedCopy`. For somebody else's copy it uses `requireAccess` too, so the lock will stop that.

A test in `convex/lib/access.test.ts` finds these functions in the code, and the helpers they go through. It fails as soon as another function uses an "even locked" gate or `findSession`, itself or through a helper, until somebody adds that function to the test's list. The test can't check this page, so add a new call here too.

Every other call that needs a session uses the first kind of gate, so the lock will stop it, `timeClock.clockIn` for example.

## Files

`POST /admin/resources/session` gives the browser a cookie for files once `people.signedIn` says the session counts. The cookie only says who is asking. Every request for a file still asks the database, through `resources.openFile`. That is a mutation although it changes nothing, and has to stay one. For the video of a person's own task it asks `onboardingOpenFile.openFile`, which is a mutation in the same way. The other calls of the server that check a session, for uploads and PDFs, are mutations too. `convex/freshChecks.test.ts` fails when an action or a route asks a query that isn't in its list.

`people.me` takes a number, `asked`, so that an open page can ask again. It isn't read, and no page sends it yet.

`resources.openFile` and `resources.looseFiles` use `requireSession`, so the lock will stop both. `onboardingOpenFile.openFile` still gives a locked person the video, captions and cover of their own started task ([onboarding-video-opening.md](onboarding-video-opening.md)). The document of a task to sign doesn't come this way: `papers.open` hands over the file itself. Deleting files that nothing needs happens after the cookie is given. If the database refuses that, the person still has their cookie and the files wait for the next time.
