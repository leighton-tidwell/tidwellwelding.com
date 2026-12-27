<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# tidwellwelding.com

Next.js 16 on Cloudflare Workers (OpenNext), Convex backend. A merge to `main` starts the production deploy, which waits for the owner's approval in GitHub Actions when the `production` environment requires it. The change isn't live until that run is green.

## Commands

`make` lists every command. Run `make ci` before opening a PR: it is exactly what CI runs.

`make dev` runs the full stack locally in Docker with seed data and fakes for the paid APIs; see `docs/local-stack.md`. A broken `make dev` is a blocking bug.

PR previews are opt-in and never automatic: the `deploy-environment` label builds one, and "Run workflow" on **PR preview** rebuilds it. Pushes don't. Each is seeded and has its own Convex backend. `docs/previews.md` covers how to build one and log in.

## Rules

- Production deploys only through `.github/workflows/deploy-production.yml`. Never build or deploy prod by hand.
- Server secrets live on the Convex deployment. Don't read or write `.env*` files.
- Business details (name, email, phone, address) come from `src/lib/business.ts`. Never re-type them.
- Test, seed and screenshot data is made up. This repo is public: never copy a customer's name, contact, PO or part number from production.
- Every lint suppression or config exception says why, in a comment next to it.
- A new unit test must fail against `main` and pass against your change; `make fail-first` checks it.
- Before review, run the `code-review` skill (`.claude/skills/code-review/`); it checks the diff against `CODING_STANDARDS.md`.
- Commits: `.gitmessage` is the format — a one-line conventional subject, then four sentences or fewer of prose covering why, what and how, then a `Refs:`/`Closes:` line. `make install` wires it up for `git commit`, but `-m` and `-F` bypass it — read it and follow it.
- PRs: use the template, attach proof (`make screenshot` for UI, command output for backend), and claim only checks you ran. `gh pr create --body` does not pick the template up on its own — read it and follow it.
- The chat prompt in `convex/chat.ts` holds an intentional easter egg. Leave it.

## Where things live

| Path                 | What                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| `src/app/(site)/`    | Public pages                                                                                    |
| `src/app/admin/`     | Admin console: jobs, quotes, invoices, packing slips, customers, people, time, resources, login |
| `src/components/ds/` | Design-system components                                                                        |
| `src/lib/`           | Shared helpers and business facts                                                               |
| `convex/`            | Backend schema and functions, with their tests beside them                                      |
| `tax/`               | Filling in and sealing W-9s, for the later tax site. Never import it from `src/` or `convex/`   |
| `tests/e2e/`         | Playwright specs                                                                                |
| `scripts/`           | Build and deploy guards, PR checks                                                              |
| `docs/`              | Specs and how-tos. Update them in the same PR as the code.                                      |
