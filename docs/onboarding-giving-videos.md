# Giving somebody a video

Part of [Required onboarding](admin-rbac-jobs.md#required-onboarding). It is about `onboarding.assign` for a video in Resources: who can give which one, required or optional, and what happens when the person has it already.

**No video can be given yet.** `requireVideosCanBeGiven` (`convex/lib/videosCanBeGiven.ts`) refuses every one: "Videos can't be given yet. Untick them." It is asked last, right before one would be saved. Everything below is built and is what happens once that refusal is gone. No screen gives tasks yet.

## What to send

`onboarding.assign` takes `taskIds`, and optionally `resources`: a list of videos, each with

- `resourceId`: the video in Resources.
- `required`: leave it out or send `true` for required, `false` for optional.

Both lists together hold 1 to 50. A video can be in `taskIds` too, by its task, and is required then. Only a video can be optional. The answer, `given`, is how many are new.

## What is checked, in this order

1. **The caller and the person.** The same as for every task: `onboarding.manage`, somebody below the caller (a developer: anyone) or the caller, and an account that isn't off.
2. **The number**, 1 to 50.
3. **Whether the caller sees each video**, by the rule Resources uses (`canSee` in `convex/lib/resourceAccess.ts`): they manage resources, or it is shared with their role or with them. One they can't see, one that was deleted and one that was never there get the same answer: "That video isn't there. Untick it.", or by its task "That task doesn't exist." It comes before anything else is said about it.
4. **What it is.** A PDF or a link is refused. So is a video without a task, which saving it in Resources again makes, and a video task that isn't in Resources.
5. **Whether the caller may give it** (`requireMayGiveVideo`), required or optional: they have the permission `resources.manage` or the role owner. Otherwise: "Clip can only be given by somebody who manages Resources. Untick it." Nobody gives one to themselves, whatever their role: "You can't give Clip to yourself. Untick it."
6. **The same task twice**, also once in each list.
7. **What the person has open** (see below), then the rest of what every task needs, such as being in use.

When one is refused, nothing in the call is saved. `assignVersion`, for other server code, gives one task and checks all of this itself, except that it refuses any task that is open already. Other server code that gives videos in its own way asks `requireMayGiveVideo` too.

`paperGiving.give` gives only a document to sign. For a video the caller can't see, one that was deleted and a task that was never there, its answer is the same: "That task doesn't exist."

## When the person has it already

| What they have          | Asked for   | What happens                                            |
| ----------------------- | ----------- | ------------------------------------------------------- |
| Open, required          | Either      | Skipped. It stays required.                             |
| Open, optional          | As optional | Skipped                                                 |
| Open, optional          | As required | Refused. Untick it, or close the open one first.        |
| Done, or closed by hand | Either      | Given again as a new task. The old one stays as it was. |

## What is saved

- One row in `onboardingAssignments` for each new task. `required` is only saved for an optional video, as `false`; a row without it is required.
- One `onboarding.assigned` row in `auditLog` for each, with `required: false` for an optional video.
- `askToReadFiles` is called for the video's current version, so the server can read its files. Skipping an open one that isn't started calls it too, so giving it again is how to ask again. It does nothing yet ([Starting a video task](onboarding-video-start.md)).

Giving a video doesn't share it: the person can't open it in Resources because of it. Once they have started it, its files open [through the task](onboarding-video-opening.md).

## What an optional one changes

- `onboarding.mine` and `onboarding.forPerson` give `required` for every task: `false` for an optional video, `true` for everything else. No screen shows it yet.
- An open optional video doesn't hold back [the mark](onboarding-due-dates.md#when-somebody-is-marked-as-finished) that somebody finished their onboarding, and ending one never sets it.
