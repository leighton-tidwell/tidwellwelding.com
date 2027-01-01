# The onboarding lock

Open onboarding tasks lock the console for a person until they are done, but only while the lock setting is on. **The setting is off, and nothing sets it.** So nobody is locked, and `people.me` answers `locked: false` for everybody. This page says who the lock is for, how one function answers that about one person, which calls it stops, which few go on, and who may set a person with required tasks to On payroll meanwhile.

## Who it is for

`closesFor` in `convex/lib/onboardingLock.ts` says whether open tasks close the console for a person, and from when. It reads nothing itself: the caller gives it the person, their tasks, the kinds of the starter tasks they are missing (see below), the switch for W-9s and the server's time. Whether the lock is on at all is a question of its own, `lockIsOn` in the same file.

Never for an owner, a developer or somebody whose work type is employee. `lockCanCover` answers that part alone, so a caller asks it first and reads the rest only for the others. No work type counts as contractor ([work type](onboarding-work-type.md)).

For the others a task counts while it is open and required and the switch for W-9s doesn't hold it back:

| Kind                      | Counts while |
| ------------------------- | ------------ |
| Video                     | Always       |
| Document, to read or sign | Always       |
| W-9                       | W-9s are on  |

Nothing else holds a task back. A document that doesn't fit the person's work type and a video that can't be started yet still count, until somebody fixes or closes them.

[Starter tasks](onboarding-starter-tasks.md) are the fixed set that a new contractor has to be given for their role. One that the person was never given, or has only as optional now, counts too, as an open task without a due date. The switch holds back the W-9 here too. One that is still required and has ended doesn't count, however it ended.

"Marked" below means that `onboardedAt` is set on their account ([when that happens](onboarding-due-dates.md#when-somebody-is-marked-as-finished)). Nobody is marked yet.

| The person                                           | Closed                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Has no task that counts                              | No                                                                                             |
| Isn't marked as finished with onboarding yet         | Now, whatever the due dates                                                                    |
| Is marked, and a task that counts has no due date    | Now                                                                                            |
| Is marked, and every task that counts has a due date | From midnight in Granbury after the first of those days ([due dates](onboarding-due-dates.md)) |

A due date that isn't a real day from 2000 to 2100, written as `YYYY-MM-DD`, counts as none. A check that has to know whether somebody is or will be locked, whatever the switch says today, passes `AS_IF_ON`. `isLockedNowOrLater` does ([below](#setting-somebody-to-on-payroll)).

## Whether somebody is locked now

`isLockedNow` in `convex/lib/onboardingLockNow.ts` answers this for one person. `requireSession` and `people.me` ask it on every call, and the time clock when the answer matters ([below](#on-the-time-clock)), so a finished task counts from the next call on. At midnight, when a due date has passed, a call that saves something is refused at once. A question asked again with the same arguments can still get its earlier answer from Convex for some seconds (eight in one try on the local stack). An open page gets no new answer until it asks again or something it shows changes. `isLockedNow` asks in this order:

1. `lockIsOn`. With the setting off the answer is no, and nothing else is read.
2. `lockCanCover`, and whether the account is off. The answer is no for somebody the lock can't cover and for an account that is off.
3. The switch for W-9s, the starter tasks and all of the person's tasks. They go to `closesFor` with the server's own time: a caller can't pass one.

The caller gives it the person's account as it is stored now. A mutation that changed the account reads it again before it asks.

## Setting somebody to On payroll

While the setting is on, `people.setWorkType` refuses On payroll for a person with a required task to do, unless the caller is the account whose id is in `ADMIN_OWNER_ID` and is an owner (`mayDecideRefusal` in `convex/lib/onboardingClose.ts`). Without that id nobody may. A developer and another owner are refused like HR: "Only the owner can set this person to On payroll, because they still have required tasks." Nothing is saved then. Whoever may not set this person's work type at all is told that first.

Nobody sets On payroll for an owner or developer while the setting is on, whatever their tasks: "An owner or developer can't be set to On payroll while the onboarding lock is on. Change their role first." After that the rule above decides.

`isLockedNowOrLater`, next to `isLockedNow`, says whether the person has such a task. It differs in three ways:

- The switch for W-9s counts as on, so it doesn't read it. An open W-9 counts, and so does one of their starter tasks that they were never given as required.
- A due date that is still ahead counts like one that has passed.
- It also answers for an account that is off.

With the setting off, and for a change to Contractor, `people.setWorkType` works as it does without the lock. So does On payroll for an employee, manager or HR with no such task.

## Two ways in

Both are in `convex/lib/access.ts`. With the setting off they let the same people in.

| Gate                                                  | A locked person                                                                                     |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `requireSession`, `requireAccess`, `requireWidest`    | Is refused with `LOCKED_MESSAGE` (`convex/lib/onboardingLock.ts`), before any permission is checked |
| `requireSessionEvenLocked`, `requireAccessEvenLocked` | Is let in                                                                                           |

`requireAccessEvenLocked` asks for a permission just like `requireAccess`. The rest is the same for both: no session, one that has ended, a deactivated account or no role is refused. Use an "even locked" one only for what a locked person has to be able to do, and only on their own rows. A function that also gives somebody else's row to a person with a permission asks `requireAccess` as well for that. `liveSession` isn't a gate: it only finds the session and its active account, and asks neither for a role nor about the lock. `convex/taxForms.ts` uses it, because it returns its refusals instead of throwing them, and checks the role itself before anything can be signed.

## What works for a locked person

| Call                                                                                       | For                                                                              |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `people.me`                                                                                | Who is signed in, and `locked`                                                   |
| `people.signedIn`                                                                          | Whether the session still counts. Answers `null` or refuses, and changes nothing |
| `auth.logout`                                                                              | Signing out                                                                      |
| `onboarding.mine`                                                                          | Their own tasks                                                                  |
| `onboarding.start`                                                                         | Starting the video of their own open task. It gives no file                      |
| `onboardingMessages.send`                                                                  | Telling HR about their own open task                                             |
| `onboardingOpenFile.openFile`                                                              | The files of the video of their own task, once they started it                   |
| `onboardingVideos.get`, `onboardingVideos.start`, `onboardingVideos.report`                | Their place in the video of their own open task. None of them gives the file     |
| `signing.confirmPassword`                                                                  | Giving their password again                                                      |
| `signing.currentConsent`                                                                   | Reading the consent wording before they sign                                     |
| `papers.open`                                                                              | Getting the document of their own open task to sign                              |
| `papers.sign`                                                                              | Signing the document of their own open task                                      |
| `papers.openSigned`                                                                        | Getting the finished copy of what they signed themselves                         |
| `taxForms.state`, `taxForms.start`, `taxForms.begin`, `taxForms.finish`, `taxForms.status` | Signing their own W-9. Each needs our server's key too                           |
| `timeClock.myDay`                                                                          | What is running on their clock, and their hours today and this week (`time.own`) |
| `timeClock.switchTo`                                                                       | Leaving a job for shop time (`time.own`). The rest is refused, see below         |
| `timeClock.clockOut`, `timeClock.addPunchLocation`                                         | Clocking out, and adding where they made their own punch (`time.own`)            |

`papers.open`, `papers.sign` and `papers.openSigned` are actions, so their internal steps use the gate, through helpers in `convex/lib/signing.ts`:

- `papers.open`: `papers.find` and `papers.release`, both through `requirePaper`.
- `papers.sign`: `papers.prepare`, through `prepareSignature`, and `signing.recordSignature`, through `saveSignature`. Nothing else calls `recordSignature`.
- `papers.openSigned`: `signedCopyOpens.locate` and `signedCopyOpens.releaseCopy`, both through `requireSignedCopy`. For somebody else's copy it uses `requireAccess` too, so the lock stops that.

### On the time clock

`timeClock.clockIn`, `timeClock.switchTo` and `timeClock.myDay` let a locked person in and then ask `isLockedNow` themselves. `clockIn` asks on every call. `switchTo` asks for every job, also the one that is running, and for starting or ending a break. It doesn't ask for shop time or a break that is running already, or for leaving a job for shop time. `myDay` asks only on a break, for `resume`. `timeClock.clockOut` and `timeClock.addPunchLocation` never ask it, so clocking out works whatever the lock says. A locked person:

- can't clock in. Somebody who is on the clock already is told that first.
- can't start or switch to a job. That is refused before anything about the job is read.
- can leave a job for shop time.
- can't start a break, come back from one or go back to work. Clocking out from a break works.
- gets shop time as `myDay.resume`, never a job.

`timeClock.myJobs`, the list of jobs to choose from, is refused.

### The tests

`convex/lockGate.test.ts` calls every public function that takes a session as a locked person, and expects `LOCKED_MESSAGE` from all of them except the ones it names. `people.myProfile` and `resources.openFile` answer `null` for a locked person, as they do without a session. A new function is in that walk by itself. `convex/timeClockLock.test.ts` covers the time clock, `src/app/admin/resources/lock.test.ts` the file routes, and `convex/workTypeLock.test.ts` who may set On payroll.

`convex/lib/access.test.ts` finds the functions in the table above, and `timeClock.clockIn`, in the code, and the helpers they go through. It fails as soon as another function uses an "even locked" gate, `liveSession` or `findSession`, itself or through a helper, until somebody adds that function to the test's list. The same goes for another file that reads the `adminSessions` table, takes in all of `lib/access.ts`, or calls a function without writing out which one. The test can't check this page, so add a new call here too. It doesn't find:

- a function called by its name as plain text, for example through `makeFunctionReference` or `anyApi`
- a call through a value typed `any`
- what calls a default export. It does find the export itself
- a function in the list that starts to do more

## Files

`POST /admin/resources/session` gives the browser a cookie for files once `people.signedIn` says the session counts. The cookie only says who is asking. Every request for a file with that cookie still asks the database, through `resources.openFile`. That is a mutation although it changes nothing, and has to stay one. For the video of a person's own task it asks `onboardingOpenFile.openFile`, which is a mutation in the same way. `GET /admin/resources/read` takes no cookie: it asks `fileReads.takeReadTicket`, with a ticket that works once ([Files of a video task](onboarding-video-files.md)). The other calls of the server that check a session, for uploads and PDFs, are mutations too. `convex/freshChecks.test.ts` fails when an action or a route asks a query that isn't in its list.

`people.me` takes a number, `asked`, so that an open page can ask again. It isn't read, and no page sends it yet.

`resources.openFile` and `resources.looseFiles` use `requireSession`, so the lock stops both. `onboardingOpenFile.openFile` still gives a locked person the video, captions and cover of their own started task ([onboarding-video-opening.md](onboarding-video-opening.md)). The document of a task to sign doesn't come this way: `papers.open` hands over the file itself. Deleting files that nothing needs happens after the cookie is given. If the database refuses that, the person still has their cookie and the files wait for the next time.
