# Checking the offline copy of a W-9 main key

Signed W-9s will be stored encrypted. They open only with a **main key**, and the owner keeps an offline copy of it. This check proves that the copy works, using a made-up form. Do it before the first real W-9, and again before every change to a new main key.

Nothing in the live site makes sealed files or main keys yet. Until it does, there is nothing to check.

## What you need

- Your own computer with this repo and Node 26 or newer; `node --version` shows yours. With an older one the check stops before it asks for the key. Nothing else to install, and the check needs no account or internet connection.
- The sealed made-up form and its wrapped key: two separate files, made with the main key you want to test. A form sealed with another main key proves nothing about this one.
- The details it was sealed with: person, record, version, form revision and kind of copy (`full` or `hidden`). One wrong character and it doesn't open.
- The made-up form as it was before sealing, if you have it. If not, leave out `--original` and its file name.
- Your offline copy of the main key: 64 characters, only `0` to `9` and `a` to `f`.

## Run it

In a terminal, in the folder of this repo, with your own file names and details. Put quotes around a file name with spaces. On Windows, put it all on one line without the `\`.

```
node tax/restore.mjs --sealed form.sealed --wrapped-key form.key \
  --person PERSON-ID --record RECORD-ID --version 1 \
  --revision 2024-03 --kind full --original made-up-form.pdf
```

It asks for the main key by its number, for example `Main key number 1:`. **Wait until you see that question.** If you see another message instead, don't type the key: correct the command and run it again. A key typed too early shows on the screen and can stay in the terminal's history.

Check that the number is the key you want to test. Then type or paste **that** key and press Enter. Nothing appears while you type; that is on purpose. Spaces don't matter, and you can use more than one line: press Enter after each. `Not 64 characters yet.` means it waits for the rest.

After the answer it says `Press Ctrl+C to leave.` Until you do, everything you type stays hidden. **Press Ctrl+C only when you are done typing or pasting.** To stop earlier, press Ctrl+C too. Ctrl+Z and Ctrl+D do nothing while it waits. To try again, leave first, then run the command again.

**Never put the main key in the command itself**, in a file or in a chat. A command stays in the terminal's history. If it happened, tell the developer, but don't send the key: it has to be replaced. Keep your offline copy of the old key until the developer confirms that every form was moved to the new one. If you pasted the key, copy something else afterwards.

## What it says

| Answer                                                  | Meaning                                                                                                                                                                                                                                         |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OK: the file opened and is the same as the original.`  | Your offline copy of the main key with the number it asked for works.                                                                                                                                                                           |
| `OK: the file opened and is exactly what was sealed.`   | The same, without `--original`.                                                                                                                                                                                                                 |
| `FAILED: the file did not open.`                        | The key, one of the two files or one of the details is wrong. It can't say which. Check the key number and the details, then try again. Still `FAILED`? Don't use this main key, keep the copy, and tell the developer without sending the key. |
| `FAILED: the file opened, but differs from --original.` | The key works, but `--original` is another file.                                                                                                                                                                                                |
| `The file opened, but was not saved.`                   | The key works, and the form matches `--original` if you gave one. Only saving failed: use a new file name in a folder that exists, and check that the disk isn't full.                                                                          |
| `Not checked. This needs Node 26 or newer.`             | Your Node version is too old. Install a newer one and run it again.                                                                                                                                                                             |
| Anything else                                           | Nothing was proven yet. The message says what to correct.                                                                                                                                                                                       |

Don't use a main key for real W-9s until you have seen `OK` with its offline copy.

The opened form is not saved. To save it, add `--write NEW-FILE` with a place outside this repo's folder; the name must not exist yet. Delete that file when you are done.
