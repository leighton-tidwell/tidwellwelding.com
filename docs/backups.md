# Encrypted backups

`backup/` holds the format for an encrypted copy of the whole database and its stored files. Nothing uses it yet: the command that makes a backup comes next.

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
