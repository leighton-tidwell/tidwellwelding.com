# PR previews

Online previews are paused. No label or workflow builds one, and the `deploy-environment` label does nothing. Test on the local stack instead.

## Test a PR on your machine

Check out the branch, then run these in its folder. [local-stack.md](local-stack.md) explains the stack, its ports and its data.

1. `make install` installs the dependencies and the test browsers.
2. `make dev` starts the whole site and prints its URL. Leave it running.
3. `make seed`, in a second terminal, loads the accounts and the demo data.
4. Open `/admin` at that URL and sign in as `owner@tidwellwelding.test` with `local-only-password`. The other roles have accounts too, with the same password.

- **On a phone size, or as another role:** `make screenshot URL=/admin ADMIN=1 AS=employee VIEWPORT=phone` saves a picture of a page.
- **Every check that CI runs:** `make ci`. `make e2e` runs only the browser tests. Stop `make dev` before either one: the tests start their own web server on the same port.
- **What the data covers:** the top of `local/seed-data.mjs` lists it. When a feature adds a state, add it to the seed in the same PR.
- **What is made up:** chat, the estimator and email answer with fixed replies, and nothing is sent.

If `make seed` says that the owner can't sign in, or `make dev` stops with "Schema validation failed", run `make reset`. It wipes the local data and seeds again.

## Keys

GitHub Actions secrets. GitHub never shows a value again after it's set.

| Key                          | Where it lives           | What uses it                                                                                   |
| ---------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------- |
| `PROD_CONVEX_DEPLOY_KEY`     | Environment `production` | The `deploy` job of `deploy-production.yml`: checks sign-ins, deploys Convex and assigns roles |
| `PROD_CLOUDFLARE_API_TOKEN`  | Environment `production` | The same job: deploys the Worker                                                               |
| `PROD_CLOUDFLARE_ACCOUNT_ID` | Environment `production` | The same job: says which Cloudflare account                                                    |
| `CONVEX_PREVIEW_DEPLOY_KEY`  | Repository secret        | Nothing while previews are paused. It creates and seeds the `pr-N` Convex deployments          |
| `PREVIEW_ADMIN_KEY`          | Repository secret        | Nothing while previews are paused. It is the `?key=` that opens `/admin` on a preview          |
| `PREVIEW_OWNER_PASSWORD`     | Repository secret        | Nothing while previews are paused. It is the password of the seeded owner on a preview         |

The `deploy` job stops before it changes anything if one of the three `PROD_` keys is missing. It also stops if its commit is no longer the newest one on `main`; the run for the newest commit deploys. It also stops if the consent wording is not the reviewed one that `scripts/check-consent-wording.mjs` names.

## What stays in the repo

`scripts/preview-config.mjs` writes the Worker config of a preview, `make seed-preview` seeds its Convex backend, and `scripts/test-wording.mjs --keep` puts the made-up consent wording into its checkout. No workflow runs them now.

If `make seed-preview` says that the owner can't sign in, delete that `pr-N` deployment in the Convex dashboard and make a new one.

## Cloudflare Workers Builds stays off

`deploy-production.yml` is the only thing that deploys production. Cloudflare's own Git integration (Workers Builds) used to do that too, on every merge, and it uploaded a version of the production Worker for every branch. It is disconnected from the `tidwellwelding` Worker. Don't reconnect it.
