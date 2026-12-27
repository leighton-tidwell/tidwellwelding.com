# Opening a required task

Each row of Your required tasks (`/admin?screen=tasks`,
`src/app/admin/required-tasks.tsx`) is a link to one task at its own address,
`/admin?screen=task&id=<assignmentId>`. Both screens open for everybody signed
in and are in no section.

- **The next one** is the first open task without a `misfit`. It keeps its place
  in the list and has the page's only red button. With no such task there is no
  red button. The button only opens the task: nothing starts on the list.
- **The task's page** (`src/app/admin/required-task.tsx`) reads
  `onboarding.mine` and finds the task by its id. An id that isn't in that answer
  gets "This task isn't on your list.", whether it is somebody else's or made up.
  The page draws the title (`h1`) and the way back.

## Adding the page for a kind

Add one line to `TASK_PAGES` in `required-task.tsx`:

```ts
video: RequiredVideoTask,
```

- The page gets `{ token: string; task: Task }`. `Task` is one row of
  `onboarding.mine` and is exported from `required-tasks.tsx`. Anything more the
  page asks for itself, by `task.assignmentId`.
- Its headings start at `h2`.
- It stays on screen when its task goes from open to ended, so it shows its own
  end. It also opens for a task that had ended before. A query that only
  answers for an open task, such as `onboardingVideos.get`, throws after that
  and takes the whole screen with it: pass it `"skip"` unless `task.state` is
  `"open"`.
- It never opens for a task with a `misfit`. That shows the list's line and state.
- A kind without a line shows the task's line, its state and "This task can't be
  opened here yet. Need help? Ask the office."
- Right after the console opens with no task left, a task without its own page
  shows "You're all set" instead: see
  [the locked frame](onboarding-locked-frame.md).
