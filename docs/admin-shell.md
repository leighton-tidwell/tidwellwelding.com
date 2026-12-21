# Admin shell

How the `/admin` console is put together, and how to add a screen to it.

The direction is **shop drawing**. Records are laid out like the shop's own
paperwork: a ruled title block of particulars, ledgers with lined-up figures,
and a sticky summary beside the editor. The rules come from the taste
skill (github.com/Leonxlnx/taste-skill, `references/system.md`,
`layout-v4.md` and `motion.md`), used as guidance only:

- **Colour.** Warm neutral greys and one accent. For now the accent is the
  business's brand red, held in `--adm-accent` so it can become a
  per-workspace setting. It means something wherever it appears: the primary
  action, the current section, overdue money and new requests, links and
  focus.
- **Type.** Geist for text, Geist Mono for record numbers and labels, and
  Geist Serif for page titles. All three come from
  Vercel's `geist` package, which loads them through `next/font/local`.
  Weights are 400 and 500. Body text is 16px and nothing is under 13px.
- **Sizing.** Buttons are 44px tall and fields 48px. Radii are tight
  (6/8/10px).
- **Motion.** 150/120/90ms with no bounce. Hover effects apply only to fine
  pointers.

The structure:

- **Sidebar.** A workspace badge, then sections under mono headings (Work,
  Billing, Contacts, Team, Admin). The current section has a short accent bar
  at the rail's edge.
- **List screens.** Each opens with a band of figures (Outstanding, Overdue,
  In draft, Paid), then a ledger whose columns line up under a header.
- **Record screens.** A title block of particulars: who it is for, dates,
  PO and status.
- **Invoice editor.** The form on the left, and a sticky summary panel on
  the right with status, totals and the document's actions. The PDF is
  headed QUOTE with a QUOTE # while the status is Draft, and INVOICE with an
  INVOICE # once it is Sent, Paid or Void (`convex/invoiceKind.ts`). A
  quote prints VALID UNTIL where an invoice prints DUE DATE. That date comes
  from the "Quote valid until" box above the Download PDF button, which shows
  only while the status is Draft. It starts seven days after the Issued date
  shown in the header strip, or seven days from today when that date has
  already passed. The box must hold a date, today or later. The server
  checks a date it is sent the same way and uses the default when it is sent
  none. The date is printed on that PDF and not saved. While the status is
  Draft the header strip shows that date as "Valid until" in place of "Due".
  Nothing else on the PDF changes. The default and the server check live in
  `convex/invoiceKind.ts`, the box's check in `admin-console.tsx`.
- **Dates.** Every date box in the console is a `DateField`
  (`src/app/admin/date-field.tsx`). The rules for what a date may be live
  in `convex/lib/dates.ts`, written with zod and run again by the server
  function that stores the date; `date-field.tsx` itself only spots a
  half-typed date, decides when a problem shows, and moves the focus. A date must be a real calendar day in a
  year from 2000 to 2100. On top of that: a quote's valid-until date and a
  permission override's expiry cannot be in the past, an invoice cannot be
  due before its invoice date, and a job cannot be due before it starts. A
  problem shows under the box, in place of its hint, once the box is left or its
  Save or Download button is pressed, and the first box with a problem
  takes the focus (`useDateGate`). A `<form>` that holds a date box is
  `noValidate`, so the browser's own bubble does not run first. A
  half-typed date counts as a problem, not as an empty box. On invoices,
  jobs and packing slips a date is checked only when it changes, so a
  record saved before these rules can still be saved; the time clock and
  permission overrides check on every save. An invoice's due date cannot be
  left empty. The server accepts a hire date back to 1950; no form sends
  one yet.

## Pieces

| File                       | What                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `src/app/admin/tokens.css` | Design tokens: type scale, 4px spacing, radii, motion, and light and dark colors. Every token is `--adm-*`.      |
| `src/app/admin/admin.css`  | Every console style, built only on those tokens. It re-skins the shared `ds` components inside the console only. |
| `src/app/admin/layout.tsx` | Loads the console's faces (Geist, Geist Mono, Geist Serif) from the `geist` package.                             |
| `src/app/admin/nav.ts`     | The one list of sections. The sidebar and the phone drawer both render from it.                                  |
| `src/app/admin/shell.tsx`  | `AdminShell`, `PageHeader`, `TitleBlock`, `StatStrip`, `Money`, `Stamp`, `StatusMark` and the in-between states. |
| `src/app/admin/figures.ts` | `splitMoney`, `isOverdue` and `formatDay`, the rules behind the figures.                                         |

Everything is scoped under the `.adm` class. The public site's tokens and
components in `globals.css` are not touched, so a console change cannot leak
onto the marketing pages.

## Layout

- **Phone (under 900px):** a top bar with a menu button, the business name
  and Sign out. The menu button slides the sidebar in as a drawer, with the
  same grouped sections as on desktop, so a phone holds as many sections as
  the desktop does. Escape, the backdrop or picking a section closes it, and
  the page behind is inert while it is open.
- **Desktop:** the same element is a full-height sidebar.

There is one nav element, not two, so each section is a single button for
screen readers and for the e2e suite. The current section has
`aria-current="page"` and a short accent bar at the rail's edge.

## Adding a section

1. In `nav.ts`, set the section's `ready: true` and list every permission it
   needs in `needs` (from `convex/lib/permissions.ts`). The console shows a
   section only when the viewer holds all of them. Hiding is a convenience:
   the server checks every call through `requireAccess` regardless. Add the
   role's expected sections to `nav.test.ts`.
2. In `admin-console.tsx`, add the screen's views to `View`, map them in
   `SECTION_OF`, and give the section its landing view in `HOME_OF`.
3. Build the screen from these pieces:
   - `PageHeader`: a title, a meta line, and an optional back link and aside.
   - `TitleBlock` for a record's particulars.
   - `admin-card` sections.
   - `admin-list` / `admin-row` ledgers, with amounts in `Money`.
   - `LoadingState` / `EmptyState` for the in-between states. A screen that
     throws is caught by the shell and shows `ErrorState` with a retry.

The console opens on Invoices when the viewer can see it, otherwise on the
first section in nav order. An account with no open section gets an empty
state that describes the account, not the reader: the console's copy names
the business's state and never says "you".

## Rules the styles keep

- The accent (`--adm-accent`) always means something: the primary action,
  the current section, overdue money, new requests, links and focus. It is
  never decoration.
- There are no labels stacked above headings. Context goes in the meta line
  under the title, or in the title block.
- Money is set by `Money`: a light currency mark, tabular figures and quiet
  cents. The cents shrink only in big figures, so nothing drops under 13px.
- Statuses in progress are small squared tags. A sent invoice past its due
  date reads "overdue" in the accent. Paid and void are stamps, and void
  records stay in their lists, struck through.
- Touch targets are at least 44px on phones. Text contrast is at least 4.5:1
  in both modes; axe checks it in `tests/e2e/admin.spec.ts`. The outline of
  a box, checkbox or quiet button (`--adm-control-edge`) is at least 3:1
  against what is around it in both modes.

## Screenshots

`make screenshot` takes `SCHEME=dark` and `CLICK="Quotes|/Jesse Ward/"`
(buttons to press, in order, by accessible name; `/.../` is a regex) to reach
a console view that has no URL of its own. It reuses one signed-in session, so
a batch of shots does not trip the login rate limit.
