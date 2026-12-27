# PR previews

A preview is a throwaway copy of the site for one PR: its own Worker, `tidwellwelding-pr-N.<account>.workers.dev`, and its own isolated Convex deployment, `pr-N`. It never reads or writes production data. Preview Workers live in their own Cloudflare account, apart from the live site. All previews share one bucket in that account for the files of Resources, `tidwell-resources-preview`, which holds only test files and deletes them after 30 days; `scripts/preview-config.mjs` swaps it in. `.github/workflows/pr-preview.yml` builds it; GitHub Actions is the only thing that deploys.

## Make one

Previews are opt-in, and nothing builds one automatically.

- **First build:** add the `deploy-environment` label to the PR.
- **Rebuild:** Actions → **PR preview** → **Run workflow**, and enter the PR number. Or run `gh workflow run pr-preview.yml -f pr=N`. Starting a preview this way also adds the label.
- **Pushes do not rebuild it.** The PR comment names the commit the preview shows. Rebuild when you want the latest.
- **Teardown:** closing or merging the PR, or removing the label, deletes the Worker. If the teardown run fails, the Worker may still be up and the PR comment is not updated. Re-run the job, or delete the Worker in the preview Cloudflare account.

Only branches in this repo get previews. The build holds deploy secrets, so it refuses a PR from a fork.

## Log in

The workflow posts the preview URL on the PR. Then:

1. Open `<preview-url>/admin?key=<PREVIEW_ADMIN_KEY>`. Without the key, `/admin` is a 404, just as in production. The key is the same on every preview, so bookmark it.
2. Sign in as `owner@tidwellwelding.test` with `PREVIEW_OWNER_PASSWORD`.

Both values are GitHub Actions secrets, and GitHub never shows a secret again after it's set. Keep the real values in the password manager.

## What's in it

The first build seeds the preview with `local/seed.mjs`, the same script as `make seed` locally. It loads the owner account and the demo data in `local/seed-data.mjs`: customers, invoices, quote requests and packing slips that cover every state the admin console can show. The top of that file lists what's covered. When a feature adds a state, add it to the seed in the same PR. A rebuild finds the owner and skips seeding, so it adds no duplicate rows. It still checks that the owner can sign in. After a deploy, the workflow waits until the preview answers from the new build 20 times in a row, then starts the e2e run. Each build's e2e run also adds its own `e2e-*` accounts, with a random password per run, and test rows.

The preview has no AI or email keys, so chat, the estimator and outgoing email don't work there.

## Secrets

| Secret                                                          | What it does                                                                                                                               |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `CONVEX_PREVIEW_DEPLOY_KEY`                                     | Creates and seeds the `pr-N` Convex deployments. It can't reach production.                                                                |
| `CLOUDFLARE_PREVIEW_API_TOKEN`, `CLOUDFLARE_PREVIEW_ACCOUNT_ID` | Deploy and delete the preview Worker in the preview account. The token needs no R2 access: binding the shared bucket takes no right on it. |
| `PREVIEW_ADMIN_KEY`                                             | The `?key=` that opens `/admin` on every preview.                                                                                          |
| `PREVIEW_OWNER_PASSWORD`                                        | The seeded owner's password on every preview.                                                                                              |

These are repository secrets, and none of them reaches the live site. The live keys exist only in the GitHub environment `production`, under `PROD_` names, and only the `deploy` job of `deploy-production.yml` uses them. Never name that environment in a preview workflow, and never reuse a live key or password as a preview secret.

The preview password is a secret, not the committed local one, because the repo is public. The `?key=` gate covers only the `/admin` page. The preview's Convex URL is in its public JavaScript, so anyone who finds a preview can call `auth:login` directly. With a committed password, any preview would be open to anyone who read the repo.

**Changing the password, or a seed that stopped partway:** the owner already exists, so the next build skips seeding, finds the owner can't sign in, and fails with a message saying so. To reset it, delete the `pr-N` deployment in the Convex dashboard and run the workflow again. That gives a fresh, reseeded backend.

**"Schema validation failed" on a rebuild:** the preview was seeded under an older schema than the branch now has. Reset it the same way. Convex prints the row it refuses, and this log is public, so delete the `pr-N` deployment **before** you rebuild a preview first built from code without #123: its sign-ins may still hold the token.

## Cloudflare Workers Builds stays off

This workflow is the only thing that builds previews, and `deploy-production.yml` is the only thing that deploys production. Cloudflare's own Git integration (Workers Builds) used to do both on every push: it uploaded a preview of the production Worker for every branch, wired to the production database, and deployed production a second time on every merge. It is disconnected from the `tidwellwelding` Worker. Don't reconnect it.
