# Finance Tracker

A self-hosted personal finance tracker (PocketSmith-style) that pulls live ASB data through
[Akahu](https://developers.akahu.nz), runs on your PC, and works on your phone as a PWA.

The full plan and the build phases are in [FINANCE_TRACKER_PLAN.md](FINANCE_TRACKER_PLAN.md).
**Current status: Phase 2 (transactions, categories, rules).**

## Stack

TypeScript everywhere · Fastify 5 · SQLite (better-sqlite3) + Drizzle ORM · React 19 + Vite 7 ·
Tailwind CSS 4 + shadcn/ui · TanStack Query · Zod · Vitest · ESLint + Prettier · npm workspaces.

```
apps/server     Fastify API, DB, Akahu client + sync, rules engine. Serves the built web app in production.
apps/web        React + Vite front end
packages/shared Zod schemas + types shared by server and web
data/           SQLite database (gitignored)
```

## Prerequisites (Windows)

- Node.js 22 LTS or newer (`node --version`)
- Git

`better-sqlite3` ships prebuilt Windows binaries, so you don't need Visual Studio build tools.

## First-time setup

Run these in PowerShell from the repo root:

```powershell
npm install
```

```powershell
Copy-Item .env.example .env
```

Then edit `.env`:

- `SESSION_SECRET`: generate one with
  `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.
  You need it for production mode. Dev mode falls back to an insecure default.
- `AKAHU_APP_TOKEN` / `AKAHU_USER_TOKEN`: from your Akahu personal app at my.akahu.nz. Sync is
  disabled until both are set (restart the server after editing `.env`).

The database file (`data/finance.db`) is created and migrated automatically when the server first
starts.

## Development

```powershell
npm run dev
```

- Web app (with hot reload): http://localhost:5173
- API: http://localhost:3000/api/health. Vite proxies `/api` to it, so the web app on :5173 just
  calls `/api/...`.

Edits to the server restart it automatically (`tsx watch`).

## Production (one process, one port)

```powershell
npm run build
```

```powershell
npm start
```

This opens http://localhost:3000. Fastify serves both `/api/*` and the built React app, and any
other path falls back to `index.html` for client-side routing. `npm start` sets
`NODE_ENV=production` and refuses to start without a real `SESSION_SECRET`.

By default the server only listens on `127.0.0.1`. Phase 3 covers phone access through
`tailscale serve` and starting on boot with pm2.

## Scripts (run from repo root)

| Script                                    | What it does                                                       |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `npm run dev`                             | Server + web in watch mode                                         |
| `npm run build`                           | Build web (`apps/web/dist`) then server (`apps/server/dist`)       |
| `npm start`                               | Run the production build on `PORT` (default 3000)                  |
| `npm test` / `npm run test:watch`         | Vitest across all packages                                         |
| `npm run typecheck`                       | `tsc` in every workspace                                           |
| `npm run lint`                            | ESLint                                                             |
| `npm run format` / `npm run format:check` | Prettier                                                           |
| `npm run db:generate`                     | Create a new Drizzle migration from `apps/server/src/db/schema.ts` |
| `npm run db:migrate`                      | Apply migrations manually (the server also does it at startup)     |
| `npm run sync` (`-- --refresh`)           | Run one Akahu sync from the command line                           |

## Akahu sync

Sync runs three ways: the **Sync now** button, the built-in schedule (`SYNC_CRON`, every 2 hours
by default, NZ time; `off` disables it), or `npm run sync`. Only one sync can run at a time, even
across the server and the CLI. A second one gets "already running".

How it works:

- **The first sync is a backfill** of `SYNC_BACKFILL_DAYS` (default 730, the most a personal Akahu
  app gets). Later syncs are **incremental**. They re-fetch from `SYNC_OVERLAP_DAYS` (default 14)
  before the last successful sync, which catches transactions the bank edits after posting.
- **Settled transactions are upserted by Akahu `_id`**, so re-syncing never creates duplicates.
  Sync never overwrites user-owned fields (`notes`, `is_transfer`, and categories from Phase 2).
- **Deletions:** Akahu sometimes replaces a bank-edited transaction with a new `_id`. Any settled
  transaction inside the fetched window that Akahu no longer returns is removed. If Akahu returns
  an empty list while local data exists for that window, nothing is removed, as a safety guard.
- **Pending transactions** have no `_id` upstream, so the pending set is replaced on every sync.
  Notes on a pending transaction are lost when it settles.
- **All data is fetched first and then written in one DB transaction**, so a failed sync never leaves
  partial data. Every run is recorded in `sync_log`.
- **Bad tokens or an expired ASB connection** are recorded as `AKAHU_AUTH`, and the app shows a
  reconnect banner. Local data is kept.
- **Refresh:** Akahu pulls from ASB about once a day on its own. `npm run sync -- --refresh` (or
  `POST /api/sync {"refresh": true}`) asks Akahu for a fresh pull first, at most once per 15
  minutes. The pull happens in the background on Akahu's side, so the new data appears on the
  _next_ sync.

API: `POST /api/sync` (200, or 502 with the failed log entry, or 409 when a sync is already
running), `GET /api/sync/status`, `GET /api/accounts`.

Money is stored as integer cents. `posted_on` holds the NZ calendar date.

## Transactions, categories and rules

The app has four tabs (bottom navigation): **Home**, **Transactions**, **Categories** and **Rules**.

- **Transactions:** an infinite-scrolling list grouped by day.
  - Search covers description, merchant and notes.
  - Filters cover account, category (a parent includes its sub-categories, or choose "Uncategorised"), date range, money in or out, amount range, pending and tag. Filters are stored in the URL, so links like `/transactions?categoryId=none` work.
  - Tap a transaction to change its category, add notes, add tags, mark it as a transfer, or **Create rule…** from it.
  - **Select** turns on bulk editing: set a category, mark transfers, or add or remove a tag.
- **Categories:** a two-level tree, seeded once with an NZ household set: Income, Housing, Utilities, Food & drink, Transport, Health, Shopping, Lifestyle, Family & education, Financial, and Transfers. You can create, rename, recolour and move categories.
  - **Delete** leaves the category's transactions uncategorised. It's blocked while the category has sub-categories.
  - **Merge** moves transactions, rules and sub-categories into another category, then deletes the source.
- **Tags:** free-form labels that cut across categories, like "Queenstown trip" or "Tax deductible".
  - Toggle tags (or create a new one) in a transaction's edit sheet.
  - Manage them (rename, recolour, delete) in the **Tags** section at the bottom of the Categories tab.
  - Names are unique regardless of case.
  - Deleting a tag only removes the label; the transactions are kept.
  - Tags on a _pending_ transaction are lost when it settles, because Akahu gives pending items no stable id.
- **Rules:** "if description / merchant / either contains / is exactly / matches regex X, optionally only money in or out within an amount range, then category Y".
  - Rules run top to bottom and the first match wins. Reorder them with the arrows.
  - The editor shows a live preview of what a rule matches.
  - **Apply rules to existing transactions** shows a dry-run list of every change before you confirm.

How a transaction gets its category (`category_source`):

1. **manual**: you picked it. Nothing automatic ever changes it. Choosing "Automatic" in the
   edit sheet hands it back to rules.
2. **rule**: the first matching active rule.
3. **akahu**: otherwise, Akahu's own merchant enrichment, mapped onto the seeded categories by
   their stable `system_key` (see `apps/server/src/categorise/akahu-map.ts`).
4. Otherwise it's uncategorised.

New and changed transactions are categorised during each sync. Creating or editing a rule doesn't
change existing transactions until you apply rules. Deleting a rule re-categorises the
transactions it had matched.

API: `GET/PATCH /api/transactions[/:id]` (cursor-paginated, filterable),
`POST /api/transactions/bulk` (with `addTagIds` / `removeTagIds`),
`GET/POST/PATCH/DELETE /api/tags[/:id]`, `GET/POST/PATCH/DELETE /api/categories[/:id]`,
`POST /api/categories/:id/merge`, `GET/POST/PATCH/DELETE /api/rules[/:id]`,
`POST /api/rules/reorder`, `POST /api/rules/preview`, `POST /api/rules/apply` (`dryRun` defaults to
true).

## Database changes

1. Edit `apps/server/src/db/schema.ts`.
2. Run `npm run db:generate`. This writes SQL to `apps/server/drizzle/`. Commit it.
3. Restart the server, which applies pending migrations at startup.

## Adding shadcn/ui components

`apps/web/components.json` is already configured. From `apps/web`:

```powershell
npx shadcn@latest add input
```

## Security notes

- `.env` and `data/` are gitignored. Never commit them.
- Akahu tokens stay on the server and are never sent to the browser.
- Request logs redact `Authorization`, `Cookie` and `X-Akahu-Id` headers.
- Auth, CSRF and security headers come in Phase 3. Until then, keep `HOST=127.0.0.1`.
