# Password resets and accounts that are off

How somebody else's account gets a new password, and how it is turned off and on again. It is done on the person's page in People. When nobody can sign in there, the command line can make a reset link's code and turn an account on. For everything else about people, see [admin-rbac-jobs.md](admin-rbac-jobs.md).

## Who may do what

| Action                                | Needs                             | Function                            |
| ------------------------------------- | --------------------------------- | ----------------------------------- |
| Send the invite again                 | `users.invite`                    | `people:sendLink`                   |
| Send a password reset                 | `users.invite` and `users.manage` | `people:sendLink`                   |
| Turn an account off (Deactivate)      | `users.manage`                    | `people:setActive`, `active: false` |
| Turn an account on again (Reactivate) | `users.manage`                    | `accounts:turnOn`                   |

The permission is all it takes, besides your own password in the cases below. The other account's role doesn't matter, and neither does `ADMIN_OWNER_ID`. Nobody can do any of these to their own account. The rule is in `convex/lib/accountRules.ts`, and the server and the page both use it.

Changing a role and saving a deny are different from a reset, off and on: they still need a higher role than the other person's (a developer: anyone else), and `ADMIN_OWNER_ID` still protects one account there.

## When it asks for your own password

| Change                                                                   | It asks when                                                          |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| A reset, off or on                                                       | The other account has the same role as you or a higher one            |
| A new invite, an invite sent again, or a role change                     | The role is the same as yours or higher, or is HR, owner or developer |
| Saving a grant                                                           | It is for `users.invite` or `users.manage`                            |
| Removing a deny, or saving one that ends sooner than the one it replaces | It is for `users.invite` or `users.manage`                            |

Everything else on a person's page asks nothing. The check is `ownPasswordRefusal` in `convex/accounts.ts`, and it comes after every other refusal. Each try counts in the same limits as in other places that ask for the password again. A wrong password, or one past the limit, changes and sends nothing: the function answers `{password: "wrong"}` or `{password: "limited", retryAt}`, and the page says so at the box. Without a password the server refuses in words, so a page that was opened before it had the box says to reload.

## What each one does

**A reset** emails a link to the account's own address. Until somebody uses it, nothing changes: the old password and open sign-ins keep working. Using it saves the new password, signs the account out everywhere and ends its other links.

**Off** signs the account out at once and ends every link it has. Nobody can sign in to it.

**On** takes the old password away in the same step and emails a link to choose a new one. An account that never had a password gets its invite instead. If the email doesn't go out, the account is still on, without a password. The page says so, and the link can be sent again.

When somebody leaves for good, turn the account off first, then lower their role. That works while the account is off, and it keeps the account small if it is ever turned on again.

## Links

A reset works for 24 hours and an invite for 72. Each works once, and only as long as the account's password is the one it had when the link was made. Sending an invite again ends the older ones. A new reset leaves older resets working until one of them is used. A role change ends an open reset, but not an invite. Turning off the account that sent a reset ends it too, but not the invites that account sent. If that happens to an account that was just turned back on, it has no password and no link: its page says so, and somebody has to send another reset. A link of an account that is off gets the same answer as one that was never made.

| Limit                                   | How many        |
| --------------------------------------- | --------------- |
| Links to one person, whoever sends them | 1 in 15 minutes |
| Links to one person, whoever sends them | 5 in 24 hours   |
| Links one sender sends, to all people   | 20 in 24 hours  |

Invites count too. Past a limit nothing is sent, and a new invite makes no account. An email that surely didn't go out counts for nothing. Turning an account on doesn't wait for the 15 minutes, but its link counts in both daily limits. At a daily limit the account still turns on, and the page says that no link was sent. Somebody who can send resets also sees when they can send one. The command line has no limit, and its links don't count.

`people:invite`, `people:sendLink` and `accounts:turnOn` answer with `email`, and each email's answer goes to `auditLog` as `user.invite.email` or `user.reset.email`, with `after.outcome` and the id of the link's row in `after.link`:

| Answer    | What it means                                                 | The link                          |
| --------- | ------------------------------------------------------------- | --------------------------------- |
| `sent`    | Resend took the email, also in test mode (`RESEND_TEST_MODE`) | Works, and counts in the limits   |
| `refused` | The email surely didn't go out                                | Is burned, and counts for nothing |
| `unsure`  | Nobody can tell                                               | Works, and counts in the limits   |

`accounts:turnOn` can also answer `limited`: a daily limit was reached, so no link was made.

The row from before the email (`user.invite`, `user.invite.send` or `user.reset.send`) only says that a link was made. If no answer follows it, nobody knows whether the email went out. Links from the command line are printed, not emailed, so they get no answer.

## Notices

For an HR, owner or developer account, an email goes out when a link was used to set a new password, when the account is turned off, and when it is turned on. It goes to the account itself and to every active owner and developer. It says which account, what happened and when, and to call the office if that isn't right. It never has a link. One that fails is tried twice more, 1 minute later and then 10 minutes after that, and never undoes the change. Without `RESEND_API_KEY` none is sent, and in test mode (`RESEND_TEST_MODE`) all go to Resend's test address.

## From the command line

For when nobody who could do it in the console can sign in. Add `--prod` for production. Both print the code that goes after `/admin/set-password?token=`. Treat it like a password.

| Command                                                      | What it does                                                                                                                |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `npx convex run auth:issuePasswordReset '{"userId":"<id>"}'` | Takes the password away and signs the account out **at once**, unlike a reset from the page. Refuses an account that is off |
| `npx convex run auth:restoreAccount '{"userId":"<id>"}'`     | Turns an account on, without its old password. Refuses an account that is on                                                |

If somebody else may be using an account:

1. Shut them out: turn the account off, or run `auth:issuePasswordReset` for it.
2. Turn on the accounts that were turned off meanwhile, on the page or with `auth:restoreAccount`. If the page says no link was sent, use `auth:issuePasswordReset`.
3. Look at what that account did in `auditLog`: new accounts, roles it changed, invites that are still open, single permissions it gave, and resets it sent. Undo what isn't right.

## Going back to an older version

The new fields in `setupTokens` (`passwordSetAt`, `sentBy`, `notSent`) are optional, so older code can run with them. But they have to stay in `convex/schema.ts`: Convex refuses a schema that doesn't know a field some row already has. Undoing the whole change takes these fields out too, so put them back before you deploy.
