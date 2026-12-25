# Local stack

`make dev` runs everything on your machine. Docker runs two containers (`compose.yaml`), and Next runs on the host with hot reload.

| Piece    | What it is                                                                                                                               |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `convex` | Self-hosted Convex backend. `make up` pushes `convex/` to it, and `make dev` keeps it in sync as you edit.                               |
| `fakes`  | `local/fakes.mjs`: stand-ins for Anthropic and Resend. Chat, the estimator and email work end to end with fixed replies and no API keys. |
| Next     | `next dev`, pointed at the local backend. `make dev` prints its URL.                                                                     |

- **Data:** `make seed` loads the owner account `owner@tidwellwelding.test` / `local-only-password`, one account per other role (`developer@`, `hr@`, `manager@`, `employee@tidwellwelding.test`, same password; the employee reports to the manager), a second employee `helper@tidwellwelding.test` who reports to nobody, two more employees `fitter@` and `trainee@tidwellwelding.test` who report to the manager (same password), plus demo customers, invoices, quote requests and packing slips that cover every state the admin console shows, and three Resources links (video and PDF resources are added by hand) (`local/seed-data.mjs`). Ferris Fabrication has three contacts, a primary-contact change and a separate billing contact, Brazos Ranch Supply an inactive contact, and Beth Carrow is archived. One Ferris invoice had its amount paid lowered and one invoice is void, so their History shows a reason. One job at the marina is archived with its proposal, invoice, packing slip and hours; its quote was archived before that. One junk quote request is archived too. Owner and developer see dollars on a customer's page; HR and the manager see contacts and history without them; the employee gets no Customers section. There is at least one job per status, with crews, past crew, a scope of work and a point of contact, plus quotes, proposals and invoices on some of them ("Practice field gates" has a proposal with its own terms, one milestone paid, one sent and one not billed); the shop's default terms for new proposals are set; every role account has jobs on its list. `make reset` wipes everything and seeds again. If `make up` or `make dev` stops with "Schema validation failed", the local rows were seeded under an older schema: run `make reset`.
- **Resource files:** `next dev` keeps the R2 bucket on disk in `.wrangler`, so videos and PDFs added by hand stay on your machine. `make reset` does not empty it.
- **Email:** sent mail lands in the Resend fake, and `GET http://127.0.0.1:$FAKES_PORT/emails` lists it. `tests/e2e/quote.spec.ts` reads it there. Invite and reset links in those emails point at this worktree's web server (`ADMIN_SITE_URL`, set by `make up`).
- **Config:** backend env vars are in `local/convex.env`. They're all harmless local defaults, with no real secrets.
- **Ports:** each git worktree gets its own port block and compose project, so agents can run stacks side by side. Run `make -p | grep _PORT` to see them, or override one with `make dev WEB_PORT=3000`.
- **"Schema validation failed" from `make up`:** a stored row is older than the schema, such as a sign-in from before tokens were stored as a hash. `make reset` wipes the local data and seeds it again.
- **Logs:** `make logs` shows backend, fakes and web-server output.

`.env.local` is not needed. The harness exports the local URLs, and those override anything in it.
