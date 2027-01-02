# Opening a required task

Each row of Your required tasks (`/admin?screen=tasks`,
`src/app/admin/required-tasks.tsx`) is a link to one task at its own address,
`/admin?screen=task&id=<assignmentId>`. Both screens open for everybody signed
in and are in no section.

- **The next one** is the first open required task without a `misfit`, in the order of the
  list: the soonest due date first. It keeps its place there and has the page's
  only red button. With no such task there is no
  red button. The button only opens the task: nothing starts on the list.
- **The task's page** (`src/app/admin/required-task.tsx`) reads
  `onboarding.mine` and finds the task by its id. An id that isn't in that answer
  gets "This task isn't on your list.", whether it is somebody else's or made up.
  The page draws the title (`h1`) and the way back.

## Received or agreed

A paper of the kind `sign` can ask for one of two things: that the person agrees to it,
or only that they received it. `onboarding.mine` and `onboarding.forPerson` say which
for each task, in `act`:

- `agreed`: "Read and sign", then "Agreed and signed".
- `received`: "Open it, then sign that you received it", then "Received". These are the
  words of the kind `acknowledge`.
- `null`: the version has no such record, or the task isn't a paper. The words of its
  kind stay.

`act` belongs to the version the person got, so a later edition doesn't change it. For a
person's task, pick words with `readsAs` in `required-tasks.tsx`, never from `kind` alone.

## Adding the page for a kind

Add one line to `TASK_PAGES` in `required-task.tsx`:

```ts
video: VideoPage,
```

A page that takes a prop that isn't in `TaskPageProps` gets a small wrapper there:
`VideoPage` gives `RequiredVideoTask` its `start`.

- The page gets `TaskPageProps`, from `required-task.tsx`. `Task` is one row of
  `onboarding.mine` and is exported from `required-tasks.tsx`. Anything more the
  page asks for itself, by `task.assignmentId`. `back` is the way to the list, for
  a page that ends with a button to it. `next` is the first other open task that fits
  and has a page, the soonest due date first, or null. `onOpen` goes to it, or to any other screen.
- Its headings start at `h2`.
- It stays on screen when its task goes from open to ended, so it shows its own
  end. It also opens for a task that had ended before. A query that only
  answers for an open task, such as `onboardingVideos.get`, throws after that
  and takes the whole screen with it: pass it `"skip"` unless `task.state` is
  `"open"`.
- It never opens for a task with a `misfit`. That shows the list's line and state.
- When an open paper gets a `misfit` while its page is on screen, the page goes, with
  all that was typed in it. Above the line it then says "You can't sign this here now.
  You didn't sign it here, and nothing you filled in for signing was saved." When the
  task fits again, the page opens fresh.
- A paper without its page has a button to the list under its state.
- A kind without a line shows the task's line, its state and "This task can't be
  opened here yet. Need help? Ask the office."
