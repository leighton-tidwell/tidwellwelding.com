# The console while somebody is held at their required tasks

When `people.me` answers `locked: true`, the console shows that person only their
required tasks. Today the server answers `false` for everybody, so nobody sees
this. Nothing in the address, the browser's storage or the settings turns it on
or off, and an owner or developer never gets it, whatever the server says.

The frame is not the protection. It only shows less: what an account may read or
change is decided by the server, on every call.

## What is there

- **The frame** (`src/app/admin/locked-side.tsx`, drawn by `AdminShell`). On a
  desktop the sidebar holds the shop's name, one row, "Required tasks", and Sign
  out at its foot. On a phone the bar holds "Shop admin" and Sign out. There is no
  menu, account menu or profile. The first link on the page skips to the tasks.
- **The screens.** Only the list (`screen=tasks`) and one task (`screen=task`)
  open. Any other address shows the list, and the address is put right. No other
  screen is mounted, so none asks the server for its data.
- **The list** has other words over it: "Finish these to start", or "One task
  before the admin opens". The rest is as in
  [Opening a required task](onboarding-open-a-task.md).
- **The clock** (`src/app/admin/locked-clock.tsx`), for those who hold
  `time.own`. It is on the list, not on a task's page.

The page inside keeps its state when `locked` changes: a task that is open keeps
its typed text and the focus. If the focus was in the menu, the frame or the clock,
which come and go, it moves to the page title.

## When the last task ends

`locked` turning `false` while the list or a task is on screen, with no task left
open, shows "You're all set" in its place
(`src/app/admin/locked-finished.tsx`), and the normal menu comes back around it.

- The words say whether the person did the last task or somebody else closed it,
  and whether they are still clocked in. Ending a task clocks nobody in or out.
- The row of blocks is there only when the person did every task of the round,
  and there was more than one.
- The button goes to Time, or for an account without Time to the screen the admin
  opens on for them. With no section open to them there is no button.
- It is shown once. It is gone after any other screen, and after a reload.
- A task with a page of its own (`TASK_PAGES`) keeps that page, so it can show its
  own end. The opening is only said to a screen reader there.

If tasks are still open when `locked` turns `false`, the normal list shows, also
once those end.

## When a new task closes the console

On any other screen the list takes its place, with a note over it: "You have a new
required task. Finish it and the rest of the admin opens again." If something typed
was lost with that screen, also a reason it asked for, it adds "What you
were typing was not saved." What was already being sent is not called lost, except
a file still uploading: closing its form stops it. On the list or a task that
screen stays, and only a screen reader hears "You have a new required task." The
note does show there if the console had opened on that same screen just before,
such as over "You're all set".

`src/app/admin/use-lock-change.ts` holds both turns.

## The clock

Somebody can be clocked in when this starts, so they can still end their shift.

| `timeClock.myDay` says | Shown                                                          |
| ---------------------- | -------------------------------------------------------------- |
| shop time              | "You're clocked in", Clock out                                 |
| on a job               | "You're clocked in on a job", Switch to shop time, Clock out   |
| on a break             | "You're on a break", Clock out                                 |
| not clocked in         | Nothing, or "You're clocked out." when that just happened here |
| it can't be read       | "We can't see if you're clocked in.", Try again                |

Until `timeClock.myDay` has answered, nothing shows, except the words about a
punch or its location that is still on its way. Once the server's lock is there,
it will refuse "Switch to shop time" until `timeClock.switchTo` is let in.

There is no way to clock in, start a break or pick a job. If the list itself
doesn't load, the clock stays under the error.

It sends punches as the Time screen does, with the same code (`use-punch.ts`):
one at a time, with the location added afterwards. After two seconds it says
"Not saved yet. Keep this page open.", also with no connection or under a clock
that can't be read. Convex holds the press and sends it by itself, so nobody has
to press again. A refusal shows the server's reason after "Not clocked out." or
"Not switched."
