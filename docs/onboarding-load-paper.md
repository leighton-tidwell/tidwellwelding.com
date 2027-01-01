# Loading a paper

`node scripts/load-sign-paper.mjs` loads one paper on the live site, as a draft.
Nobody can sign a draft, and only the people who set up onboarding can look at it
(`docs/onboarding-look-at-paper.md`). What the site checks and saves is in
`docs/onboarding-papers.md`.

## Before you start

- The paper is on the list for the live site in `convex/lib/signPapers.ts`, and that
  list is live. A paper on it has at most 128 KiB and 10 pages. With a bigger one on
  it, no paper can be loaded.
- You have the SHA-256 the owner said yes to, in writing, and the day of that yes.
  Don't work the SHA-256 out from the file.
- The file is named after that SHA-256, with `.pdf`, in a folder on your own computer.
  The folder's path has no spaces and says nothing about the paper.
- The paper's words are in a second file next to it, with the same name and `.json`
  (see "The words" below).
- You have a production deploy key made for this one time, in the Convex dashboard.

## The words

The second file holds exactly these six texts, as the owner approved them:

```json
{
  "title": "Example paper",
  "editionLabel": "1.0",
  "editionDate": "2027-01-02",
  "act": "received",
  "statement": "I received this example paper.",
  "audience": "contractor"
}
```

- `editionDate` is the day printed on the document.
- `act` is `received` or `agreed`.
- `statement` is what the signer reads and signs. Only this one may have more than one
  line, with `\n` between them.
- `audience` can only be `contractor` for now.

The list in `convex/lib/signPapers.ts` has one SHA-256 over all six. This prints it:

```sh
node -e '
  const w = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const list = [w.title, w.editionLabel, w.editionDate, w.act, w.statement, w.audience];
  if (!list.every((text) => typeof text === "string")) throw "A text is missing.";
  console.log(require("crypto").createHash("sha256").update(JSON.stringify(list)).digest("hex"));
' words.json
```

Every character counts. This repo is public: only the SHA-256 goes on the list, and the
file with the words never goes in the repo.

## Run it

Start it in a terminal, from the repo's folder, without arguments:

```sh
node scripts/load-sign-paper.mjs
```

It asks for the file, the SHA-256, the day of the owner's yes (twice, because it can't
be changed once the paper is loaded), your name and whether to store a lost file again.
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

| Reason        | What to look at                                                                |
| ------------- | ------------------------------------------------------------------------------ |
| `bad day`     | The day of the yes isn't a real day, or is still to come                       |
| `bad words`   | The second file isn't there, isn't exactly the six texts, or one can't be used |
| `other words` | The words aren't exactly the ones on the list                                  |
| `published`   | The paper is published, so it can't be loaded again                            |
| `other draft` | The paper is there already, with another day, other words or for another owner |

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
- Convex can refuse newer code than that too: when a stored row has a field that code
  doesn't know, or lacks one it needs. The code that is live then stays up. Fix the
  problem with a new change instead.
- If older code is needed all the same, take the daily cleanup of files out of
  `convex/crons.ts` in that same change. Never run `uploads:deleteAbandoned` by hand on
  older code, least of all with `after: 0`. This way out counts only once it has been
  tried on a local stack.

## Trying it locally

`tests/e2e/load-sign-paper.spec.ts` loads made-up papers on the local stack, one of
them exactly 4 MiB. Only a test paper may be that big. The browser tests' setup first
gives a local backend without `ADMIN_OWNER_ID` an owner account and puts its ID there.
`scripts/lib/load-sign-paper.mjs` does the sending and takes only the live site or a
local one, each with its own key.
