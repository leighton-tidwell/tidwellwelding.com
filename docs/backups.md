# Encrypted backups

`backup/backup.mts` makes one encrypted copy of the whole database and its stored files, and checks it. It runs on the owner's Mac, by hand. Nothing in the site uses it, and it refuses the live site before January 1, 2027 (UTC).

Each backup is a **set**: a new folder with three files.

| File             | What                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| `export.zip.age` | Convex's own export with all tables and stored files, locked                                   |
| `list.json.age`  | The list, locked: date, rows for each table, and size and SHA-256 of the export and every file |
| `complete.json`  | Written last: date, key fingerprint, and size and SHA-256 of the two locked files              |

A folder without `complete.json` is not a backup. The scripts never change or remove a set, so a run that fails leaves the earlier ones as they were.

The files are locked in the [age](https://age-encryption.org) format, so the normal `age` program opens them too, from [version 1.3.0](https://github.com/FiloSottile/age#post-quantum-keys) on.

## The key

The key has two halves. The **public half** only locks. It is saved in `.tsws-backup/key.json` in the home folder of the computer that makes the backups. The **secret half** opens them, and is only on paper: nobody can open a backup without it.

Both are of age's post-quantum type, which is made to withstand future quantum computers as well. The secret half has 77 characters and starts with `AGE-SECRET-KEY-PQ-1`. A key of the older type, `AGE-SECRET-KEY-1`, is refused.

You need this repo, Node 26 or newer and one `pnpm install --frozen-lockfile`. Then, in a terminal in the folder of this repo:

```
node backup/backup.mts new-key
```

First turn off everything that records or shares the screen or the terminal, such as `script` or a video call. The command shows the secret key once, in four rows. Write it down with its fingerprint, then type it back from the paper. Only then is the public half saved. Nothing shows while you type; spaces and small letters don't matter. To try the paper again later: `node backup/backup.mts prove-key`.

**Never put the secret key in a command, a file or a chat.** Wait until the command asks for the secret key before you type it. After the answer it says `Press Ctrl+C to leave.` Until you do, everything you type stays hidden.

`new-key` never replaces a saved key. For a new one, move `key.json` away first, and keep the old paper for as long as a set needs it: `check` shows which key locked a set.

## Make a backup

```
node backup/backup.mts make --place FOLDER --live DEPLOYMENT
```

- `FOLDER` must exist, and can't be inside a git repository. There is no default.
- `DEPLOYMENT` is the name of the live deployment, in the form `happy-otter-123`. Convex's command uses the sign-in that `npx convex login` saved on this computer.
- Without `--live` it takes the local database in `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY`, and only at `localhost`, `127.0.0.1` or `[::1]`.

Compare the fingerprint it shows with the one on paper. Convex's command writes its export as a plain file. That file goes to a small disk in the computer's memory, which is removed at the end, also after a failure. It holds 1 GB, so a larger export fails. If a run was cut off and left that disk behind, the next run says so. Restart the computer: that removes it.

`OK` means that the export was whole, and that the locked copy in that folder was read back and is the same. It doesn't mean that a sync service has uploaded it. Write down the SHA-256 it shows, in a log that is kept somewhere else.

## Check a copy

```
node backup/backup.mts check --set FOLDER/set-... --sha256 SHA-256
```

This finds a missing, damaged or swapped file and needs no secret key. `--sha256` is the number from your log. Without it, only damage is found: anybody with the public half can make a set that looks right. With `--open` it also asks for the secret key, opens the set in memory and compares everything in it with the list.

The commands end with 0 for `OK`, 1 when something is wrong with the export, the set or the key, and 2 when the command was not done or not finished: the message says which.

## Not in a backup

Convex's export has every table and stored file, also those of its components. It does [not have](https://docs.convex.dev/database/backup-restore) the code, the environment variables or functions that were waiting to run. The code is in this repo. The files under Resources and the onboarding videos are in a private Cloudflare bucket, so they aren't in a backup.
