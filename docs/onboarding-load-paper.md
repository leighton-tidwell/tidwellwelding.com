# Loading a paper

`node scripts/load-sign-paper.mjs` loads one paper on the live site, as a draft.
Nobody can see or sign a draft. What the site checks and saves is in
`docs/onboarding-papers.md`.

## Before you start

- The paper is on the list for the live site in `convex/lib/signPapers.ts`, and that
  list is live.
- You have the SHA-256 the owner said yes to, in writing. Don't work it out from the
  file.
- The file is named after that SHA-256, with `.pdf`, in a folder on your own computer.
  The folder's path has no spaces and says nothing about the paper.
- You have a production deploy key made for this one time, in the Convex dashboard.

## Run it

Start it in a terminal, from the repo's folder, without arguments:

```sh
node scripts/load-sign-paper.mjs
```

It asks for the file, the SHA-256, your name and whether to store a lost file again.
Leave the last one empty. Then it shows the site and asks for the key. Check the site,
then paste the key: it isn't shown.

It doesn't start in CI, with a setting that starts with `NODE_`, with an argument or
without a real terminal. It always goes to the live site, whatever the settings on
your computer say.

Afterwards, whatever the answer was: clear the clipboard and delete the key in the
dashboard.

## What it says

| Answer            | What it means                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------- |
| `Accepted.`       | The paper is there. It is also the answer when it was there already                         |
| `Refused.`        | Nothing changed. The newest row in `signLoads`, in the dashboard, has the reason            |
| `No clear answer` | The paper may or may not be loaded. Run it once more: a second time never stores it twice   |
| `Stopped: ...`    | It didn't send anything, so there is no row in `signLoads`. The line says what to put right |

After two tries without a clear answer: stop, delete the key, and look at `signLoads`.

When the file isn't there, is a link, is over 4 MiB or has another SHA-256, the script
sends no file at all, only the try. The reason is then `wrong size`.

## A lost file

The reason `file gone` means that a draft is there, but storage no longer has its file.
Find out first why it is gone. Only then run it again and type `yes` at "Store a lost
file again?".

## Stopping, and going back

- The fastest stop is deleting the key.
- To stop loading a paper, take it off the list for the live site (`REAL_PAPERS`), or
  empty that list. Never do it by reverting code.
- To block a paper that was loaded, withdraw it: `docs/onboarding-withdraw-paper.md`.
- Once a paper is loaded, the live site never goes back to code older than what was
  live at the first load. That code has everything that keeps the paper's file. Nobody
  deploys older code by hand.
- When publishing papers goes live, that becomes the oldest code to go back to.
- If older code is needed all the same, take the daily cleanup of files out of
  `convex/crons.ts` in that same change. Never run `uploads:deleteAbandoned` by hand on
  older code, least of all with `after: 0`. This way out counts only once it has been
  tried on a local stack.

## Trying it locally

`tests/e2e/load-sign-paper.spec.ts` loads made-up papers on the local stack, one of
them exactly 4 MiB. The browser tests' setup first gives a local backend without
`ADMIN_OWNER_ID` an owner account and puts its ID there.
`scripts/lib/load-sign-paper.mjs` does the sending and takes only the live site or a
local one, each with its own key.
