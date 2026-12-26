# Checking the offline copy of a W-9 main key

Signed W-9s will be stored encrypted. They open only with a **main key**, and the owner keeps an offline copy of it. This check proves that the copy works, using a made-up form. Do it before the first real W-9, and again before every change to a new main key.

Nothing in the live site makes sealed files or main keys yet. Until it does, there is nothing to check.

## What you need

- Your own computer with this repo and the Node version in `.node-version`. No install step, account or internet connection is needed.
- The sealed made-up form and its wrapped key: two separate files.
- The details it was sealed with: person, record, version, form revision and kind of copy (`full` or `hidden`). One wrong character and it doesn't open.
- The made-up form as it was before sealing, if you have it.
- Your offline copy of the main key: 64 characters, only `0` to `9` and `a` to `f`.

## Run it

In a terminal, in the folder of this repo, with your own file names and details:

```
node tax/restore.mjs --sealed form.sealed --wrapped-key form.key \
  --person PERSON-ID --record RECORD-ID --version 1 \
  --revision 2024-03 --kind full --original made-up-form.pdf
```

It asks for the main key by its number, for example `Main key number 1:`. Type or paste **that** key and press Enter. Nothing appears while you type; that is on purpose. Spaces don't matter, but keep it on one line.

**Never put the main key in the command itself**, in a file or in a chat. A command stays in the terminal's history. If it happened, tell the developer: that key has to be replaced. If you pasted the key, copy something else afterwards.

## What it says

| Answer                                                  | Meaning                                                                                                                                 |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `OK: the file opened and is the same as the original.`  | Your offline copy works.                                                                                                                |
| `OK: the file opened and is exactly what was sealed.`   | The same, without `--original`.                                                                                                         |
| `FAILED: the file did not open.`                        | The key, one of the two files or one of the details is wrong. It can't say which. Check the key number and the details, then try again. |
| `FAILED: the file opened, but differs from --original.` | The key works, but `--original` is another file.                                                                                        |
| Anything else                                           | Nothing was proven yet. The message says what to correct.                                                                               |

Don't use a main key for real W-9s until you have seen `OK` with its offline copy.

The opened form is not saved. To save it, add `--write NEW-FILE`; the name must not exist yet. Delete that file when you are done.
