# Giving somebody a video

Part of [Required onboarding](admin-rbac-jobs.md#required-onboarding). It is about `onboarding.assign` for a video in Resources: who can give which one, required or optional, and what happens when the person has it already. `onboardingGroups.giveToPeople` gives to several people by the same rules, and can set a [due date](onboarding-due-dates.md#setting-a-due-date). A video on a default list is also given with that list, or later from it, and one they have open as optional becomes required then. Then the caller's own right isn't asked, but to give it later they have to see the video in Resources ([giving the default list](onboarding-default-list.md)).

**No video can be given as required yet, unless its files were read by hand.** The server doesn't read a video's files so far ([Files of a video task](onboarding-video-files.md)), except [by hand](onboarding-video-files.md#reading-one-file-by-hand). Until all of them are read, a video to be required comes back in `notReady`, as `waiting`, or as `failed` when one couldn't be read. An optional one doesn't wait for its files, but no screen gives one as optional. The page [Give tasks](onboarding-give-tasks.md) gives videos as required, and says "Not ready yet" at each that isn't.

## What to send

`onboarding.assign` takes `taskIds`, and optionally `resources`: a list of videos, each with

- `resourceId`: the video in Resources.
- `required`: leave it out or send `true` for required, `false` for optional.

Both lists together hold 1 to 50. A video can be in `taskIds` too, by its task, and is required then. Only a video can be optional.

## What comes back

- `given`: how many are new.
- `madeRequired`: how many open optional videos are required now. Left out when there are none.
- `notReady`: the videos that can't be required yet, each with `taskId`, `title` and `state`. `waiting` means the server hasn't read all its files, `failed` that one couldn't be read. Left out when there are none. When it is there, nothing in the call was given or made required.

## What is checked, in this order

1. **The caller and the person.** The same as for every task: `onboarding.manage`, somebody below the caller or the caller (a developer, or with `onboarding.give.anyone`: anyone; for a video to yourself, see 5), and an account that isn't off.
2. **The number**, 1 to 50.
3. **Whether the caller sees each video**, by the rule Resources uses (`canSee` in `convex/lib/resourceAccess.ts`): they manage resources, or it is shared with their role or with them. One they can't see, one that was deleted and one that was never there get the same answer: "That video isn't there. Untick it.", or by its task "That task doesn't exist." It comes before anything else is said about it.
4. **What it is.** A PDF or a link is refused. So is a video without a task, which saving it in Resources again makes.
5. **Whether the caller may give it** (`requireMayGiveVideo`), required or optional: they have the permission `resources.manage` or the role owner. Otherwise: "Clip can only be given by somebody who manages Resources. Untick it." Giving yourself one also needs `onboarding.give.anyone`. Otherwise: "You can't give Clip to yourself. Untick it." A video task that isn't in Resources is refused here too, before both.
6. **The same task twice**, also once in each list.
7. **What the person has open** (see below), then the rest of what every task needs, such as being in use.
8. **Whether each video to be required is ready**: the server has read all its files (`filesStateOf`). An optional one can be given while its files wait, or when one couldn't be read.

Steps 1 to 6 are done for the whole call first. Then each task goes through 7 and 8, one after the other. When one is refused in 1 to 7, the call ends with an error and nothing in it is saved, also when a video before it wasn't ready. A video that isn't ready is no error but an answer, `notReady`: its files are asked for (`askToReadFiles`), and that has to stay saved. The same goes for an open video in the list that is skipped and isn't started. Nothing else is saved.

`assignVersion`, for other server code, gives one task and checks all of this itself. It refuses any task that is open already, and a video to be required that isn't ready: "Clip isn't ready yet. Untick it." That is an error, so its files aren't asked for. `assignTasks` asks for them, and tells its caller which tasks were given, which were made required and which aren't ready. Other server code that gives videos in its own way asks `requireMayGiveVideo` too, except for a default list.

`paperGiving.give` gives only a document to sign. For a video the caller can't see, one that was deleted and a task that was never there, its answer is the same: "That task doesn't exist."

## When the person has it already

| What they have          | Asked for   | What happens                                            |
| ----------------------- | ----------- | ------------------------------------------------------- |
| Open, required          | Either      | Skipped. It stays required.                             |
| Open, optional          | As optional | Skipped                                                 |
| Open, optional          | As required | The same task becomes required, see below.              |
| Done, or closed by hand | Either      | Given again as a new task. The old one stays as it was. |

An open required video is skipped before its files are looked at. It never becomes optional.

An open optional one that is asked for as required goes through every check above again. It keeps who gave it and when. It gets the due date of the call, which `onboarding.assign` never has, and its place on Your required tasks goes by that date ([what the person sees](onboarding-due-dates.md#what-the-person-sees)). If the person has started it, they keep the version they started, and that version has to be ready and not withdrawn. If not, the current one has to be.

## What is saved

- One row in `onboardingAssignments` for each new task. `required` is only saved for an optional video, as `false`; a row without it is required.
- One `onboarding.assigned` row in `auditLog` for each, with `required: false` for an optional video.
- For an open optional video that becomes required, no new row: `required` is taken off the one it has, `requiredSince` is set to the time of the call, and `dueOn` is set to the date of the call or taken off. `auditLog` gets one `onboarding.madeRequired` row, with the assignment, the task, the version that was checked and the due date if there is one. When a [default list](onboarding-default-list.md#what-is-saved) did it, the row says so.
- `askToReadFiles` is called once for all videos together, so the server can read their files. It gets the current version of each video that is newly given, and of each open one that is skipped and isn't started, so giving it again is how to ask again. With an answer with `notReady` nothing is given, and it gets the versions that aren't ready instead of the newly given ones. It does nothing while reading is switched off ([Files of a video task](onboarding-video-files.md)).

Giving a video doesn't share it: the person can't open it in Resources because of it. Once they have started it, its files open [through the task](onboarding-video-opening.md).

## What an optional one changes

- `onboarding.mine` and `onboarding.forPerson` give `required` for every task: `false` for an optional video, `true` for everything else.
- The card over the person's first screen doesn't name or count an optional video. On Your required tasks an open one is in a list of its own, "Optional videos", below the required ones and outside their count. Once it has ended it isn't shown.
- While one is open, the person's own Profile has a card "Optional videos" that says how many there are. While it loads or when it fails, the card isn't there. It opens Your required tasks at that list (`/admin?screen=tasks&id=optional-videos`), with the focus on its heading, unless the person has moved the focus on while the list loaded. Somebody with only optional videos open needs it: the card over their first screen doesn't lead there for them.
- An optional video that becomes required counts on Your required tasks from that moment, like a task given then. If no other required task is open at that moment, the count starts again with it, without the ones that ended before. If one is open, the video joins that count, which can have finished tasks in it. For that, `givenAt` in `onboarding.mine` is `requiredSince` when the task has one. `onboarding.forPerson` still says when it was first given.
- An open optional video doesn't hold back [the mark](onboarding-due-dates.md#when-somebody-is-marked-as-finished) that somebody finished their onboarding, and ending one never sets it.
