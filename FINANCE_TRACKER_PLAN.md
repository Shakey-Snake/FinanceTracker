# Personal Finance Tracker (PocketSmith-style) — Plan & Build Instructions

Self-hosted on your PC, live ASB data via Akahu, usable from your phone.

---

## 1. Goals

- Pull live ASB accounts and transactions via **Akahu** (personal app).
- Categorise transactions automatically (rules + Akahu enrichment), with manual override.
- Budgeting, recurring bills, and a forward-looking cash-flow forecast (PocketSmith's core idea).
- Runs on your PC (`localhost`), reachable securely from your phone as an installable PWA.
- All data stays local. No third-party cloud storage besides Akahu itself.

## 2. Non-goals (for v1)

- Multi-user / sharing, native iOS/Android apps, investment tracking, bill payments or money movement (Akahu personal apps are read-focused; this app never moves money).

---

## 3. Recommended Stack

| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript** (everywhere) | One language, shared types between API and UI |
| Runtime | **Node.js 22 LTS** | Stable, easy on Windows |
| Backend | **Fastify** | Fast, small, good schema validation (Zod) |
| Database | **SQLite** via **Drizzle ORM** | Zero-admin, single file, trivial backups, plenty for personal data |
| Scheduler | **node-cron** (in-process) | Periodic Akahu sync, no extra services |
| Frontend | **React + Vite + TypeScript** | Fast dev, simple static build |
| UI | **Tailwind CSS + shadcn/ui** | Clean, mobile-friendly components |
| Charts | **Recharts** | Simple, good for budgets/trends |
| Data fetching | **TanStack Query** | Caching, refetch, offline-friendly |
| Mobile | **PWA** (manifest + service worker) | Install to home screen, no app store |
| Remote access | **Tailscale** (recommended) | Private, encrypted, gives HTTPS, no port forwarding |
| Auth | Single-user **passkey or PIN + session cookie** | Protects data on LAN/tailnet |
| Tests | **Vitest** (+ Playwright later) | Same toolchain as Vite |
| Process mgmt | **pm2** or Windows Task Scheduler | Auto-start on boot |

Single deployable: the Fastify server serves both the `/api` routes and the built React app, so you run **one process on one port** (e.g. `3000`).

### Why Tailscale (and not just the LAN IP)

- On `http://192.168.x.x` a phone browser will not treat the site as a secure context, so **PWA install, service workers and passkeys will not work**. `localhost` is exempt, your phone's LAN IP is not.
- Tailscale + `tailscale serve` gives you a real HTTPS URL (`https://your-pc.your-tailnet.ts.net`) that works at home **and** away from home, only on your own devices.
- Fallback if you don't want Tailscale: LAN-only access over HTTP (works as a plain website, no PWA install) or a locally-trusted cert via `mkcert`.

---

## 4. Akahu Integration Notes

> Verify details against the current docs at https://developers.akahu.nz before relying on them.

- Use your **Personal App** credentials: an **App Token** and a **User Token** from the Akahu developer dashboard (my.akahu.nz). Personal apps are meant for accessing your own accounts.
- Base URL: `https://api.akahu.io/v1`
- Auth headers on each request:
  - `Authorization: Bearer <USER_TOKEN>`
  - `X-Akahu-Id: <APP_TOKEN>`
- Endpoints we expect to use:
  - `GET /accounts` — accounts and balances
  - `GET /transactions` — settled transactions (cursor-paginated, date-range filterable)
  - `GET /transactions/pending` — pending transactions
  - `POST /refresh` / `POST /refresh/{id}` — ask Akahu to re-pull from the bank
- Transactions include an `_id`, date, description, amount, running balance and Akahu's enrichment (merchant, category). Use `_id` as the idempotency key for upserts.
- Respect rate limits and refresh cooldowns; do **not** hammer the refresh endpoint. Default sync interval: every 1–4 hours, plus a manual "Sync now" button.
- **Secrets**: tokens live only in `.env` on the server. They are never sent to the browser, never committed to git (`.gitignore` the `.env`).
- Akahu data is read-only for our purposes. Handle ASB reconnection/expiry gracefully (show a "reconnect in Akahu" banner when the API returns auth errors).

---

## 5. Architecture

```
Phone (PWA)  ──HTTPS (Tailscale)──┐
Desktop browser ──localhost:3000──┤
                                  ▼
                    ┌───────────────────────────┐
                    │ Fastify server (Node/TS)  │
                    │  • /api  REST (Zod)       │
                    │  • serves built React app │
                    │  • auth/session           │
                    │  • node-cron sync job     │
                    └──────┬──────────────┬─────┘
                           │              │
                    SQLite (Drizzle)   Akahu API
                    ./data/finance.db  (HTTPS, read-only)
```

### Suggested repo layout (monorepo)

```
finance-tracker/
├─ apps/
│  ├─ server/        # Fastify, Drizzle, Akahu client, sync, rules engine
│  └─ web/           # React + Vite PWA
├─ packages/
│  └─ shared/        # Zod schemas + shared TS types
├─ data/             # SQLite file + backups (gitignored)
├─ .env.example
├─ package.json      # npm/pnpm workspaces
└─ README.md
```

### Core data model (SQLite)

- `accounts` — id, akahu_id, name, institution, type, balance, currency, last_synced_at, is_hidden
- `transactions` — id, akahu_id (unique), account_id, date, description, amount, balance_after, merchant, akahu_category, category_id, is_pending, is_transfer, notes, raw_json
- `categories` — id, name, parent_id, type (income / expense / transfer), colour, icon
- `category_rules` — id, priority, match_field, match_type (contains / regex / equals), match_value, amount_min/max, category_id
- `tags` + `transaction_tags`
- `budgets` — id, category_id, period (weekly / fortnightly / monthly / yearly), amount, start_date, rollover
- `recurring_events` — id, name, category_id, account_id, amount, rrule/frequency, next_date, end_date, is_income
- `balance_snapshots` — account_id, date, balance (for net worth history)
- `sync_log` — id, started_at, finished_at, status, added, updated, error
- `settings` — key/value (currency, week start, sync interval, etc.)

---

## 6. Feature List

### MVP (Phase 1–3) — must have
1. **Akahu sync**: accounts + transactions (initial backfill, then incremental), pending transactions, manual and scheduled sync, sync history/status.
2. **Account overview**: balances, last-synced time, net position.
3. **Transaction list**: infinite scroll, search, filter (date, account, category, amount, tag), edit category/notes, bulk edit.
4. **Categories**: default NZ-friendly category tree, create/edit/merge, colours.
5. **Rules engine**: "if description contains X → category Y", applied on sync and retroactively, with a preview before applying.
6. **Budgets**: per-category budget (monthly to start), progress bars, over/under for current period.
7. **Mobile-friendly PWA** with auth.

### Phase 4–5 — PocketSmith-style differentiators
8. **Recurring events / bills & income** with auto-detection from transaction history.
9. **Forecast calendar**: projected daily balance 3–12 months ahead from current balance + recurring events + budgets; flags the day you'd go below a threshold.
10. **Transfer detection**: pair matching in/out transactions across your accounts so they don't count as spending.
11. **Splits**: split one transaction across categories.
12. **Net worth** over time (using balance snapshots).
13. **Reports**: spending by category, income vs expense trend, merchant leaderboard, month-over-month comparison.

### Phase 6+ — nice to have
14. Push notifications (large transaction, budget threshold, low-balance forecast).
15. Savings goals.
16. CSV/JSON export and import (e.g. old ASB CSVs for history beyond Akahu's window).
17. Scheduled automatic DB backups (daily copy, keep N).
18. Dark mode, multi-currency display, receipts/attachments.
19. Optional LLM-assisted categorisation of unmatched merchants (opt-in, only description text sent).

---

## 7. Security & Privacy Checklist

- [ ] `.env` for Akahu tokens and session secret; `.gitignore` it.
- [ ] Server binds to `127.0.0.1` by default; expose to phone only through `tailscale serve` (or explicit LAN opt-in).
- [ ] Auth required on every `/api` route (passkey or PIN with rate limiting/lockout).
- [ ] Secure, HttpOnly, SameSite cookies; CSRF protection on mutating routes.
- [ ] Strict CORS (same-origin only), `helmet` headers.
- [ ] No transaction data in logs; redact tokens.
- [ ] Encrypted disk (BitLocker) on the host PC; backups stored encrypted.
- [ ] Never commit `data/`.

---

## 8. Build Phases

| Phase | Deliverable | Done when |
|---|---|---|
| 0 | Repo scaffold, tooling, `.env`, health endpoint, React shell served by Fastify | `npm run dev` shows app on localhost |
| 1 | Akahu client + DB schema + sync (accounts, transactions) | Real ASB data appears in SQLite; re-sync creates no duplicates |
| 2 | Transactions UI + categories + rules engine | Can browse, search, recategorise; rules auto-categorise new data |
| 3 | Budgets + dashboard + auth + PWA + Tailscale access | Works installed on your phone over HTTPS |
| 4 | Recurring events + transfer detection | Bills detected/managed; transfers excluded from spending |
| 5 | Forecast calendar + net worth + reports | Projected balance chart looks sane vs. reality |
| 6 | Notifications, backups, export/import, polish | Daily backups run; alerts fire |

---

## 9. Setup Prerequisites (do these before Phase 1)

1. Install **Node.js 22 LTS** and **Git** on your PC.
2. In the Akahu dashboard, confirm your **ASB connection is active** and copy your **App Token** and **User Token**.
3. Install **Tailscale** on the PC and your phone (can be done at Phase 3).
4. Decide the project folder (e.g. `C:\dev\finance-tracker`).
5. Optional: install VS Code and Claude Code to run the build prompts below.

---

## 10. Next Instructions (copy/paste prompts, one phase at a time)

> Run these in order. Review and test each phase before starting the next. Keep this file in the repo root as the source of truth.

### Prompt 0 — Scaffold
```
Read FINANCE_TRACKER_PLAN.md. Implement Phase 0: create the monorepo
(apps/server, apps/web, packages/shared) with TypeScript, npm workspaces,
Fastify, Drizzle + better-sqlite3, React + Vite + Tailwind + shadcn/ui,
Vitest, ESLint/Prettier. Add .env.example (AKAHU_APP_TOKEN, AKAHU_USER_TOKEN,
SESSION_SECRET, PORT, DB_PATH), .gitignore (env, data/), a /api/health route,
and make Fastify serve the built web app in production. Provide dev and build
scripts and a README with run instructions for Windows.
```

### Prompt 1 — Akahu sync
```
Implement Phase 1. Create a typed Akahu client (accounts, transactions with
cursor pagination, pending transactions, refresh) with retry/backoff and clear
auth-error handling. Create the Drizzle schema for accounts, transactions,
sync_log, settings and balance_snapshots with migrations. Build a sync service:
initial backfill, then incremental sync, upserting by akahu _id, recording
sync_log rows, and storing a daily balance snapshot. Add POST /api/sync, a
node-cron schedule (configurable interval), and a CLI script `npm run sync`.
Write tests using mocked Akahu responses, including idempotency (no duplicates).
```

### Prompt 2 — Transactions, categories, rules
```
Implement Phase 2. Seed a sensible default NZ category tree. Build API + UI for
transactions (infinite scroll, search, filters, edit, bulk edit), categories
(CRUD, merge), and the rules engine (priority-ordered, contains/regex/equals,
optional amount range) applied on sync and retroactively, with a dry-run preview.
Mobile-first responsive layout with bottom navigation.
```

### Prompt 3 — Budgets, dashboard, auth, PWA
```
Implement Phase 3. Add budgets (per category, monthly first, rollover optional)
with progress bars and a dashboard (balances, this-month spend vs budget, recent
transactions, last sync status). Add single-user auth (passkey/WebAuthn or PIN
with rate limiting) with secure session cookies, helmet, and CSRF protection.
Make the web app an installable PWA (manifest, icons, service worker with
read-only offline cache of recent data). Document how to expose it via
`tailscale serve` and how to run the server on boot with pm2.
```

### Prompt 4 — Recurring & transfers
```
Implement Phase 4. Add recurring_events CRUD and auto-detection of recurring
bills/income from transaction history (same merchant, similar amount, regular
interval). Add transfer detection that pairs opposite-amount transactions across
the user's accounts within a few days and marks them is_transfer, excluded from
spending reports, with manual override.
```

### Prompt 5 — Forecast, net worth, reports
```
Implement Phase 5. Build a forecast engine producing projected daily balances
per account and combined, from current balances + recurring events + budget
run-rate, over 3/6/12 months. Add a forecast calendar and chart, a low-balance
threshold warning, a net worth history chart (from balance_snapshots), and
reports: spend by category, income vs expense trend, top merchants, MoM compare.
```

### Prompt 6 — Polish
```
Implement Phase 6 items I choose from: web push notifications, daily SQLite
backups with retention, CSV/JSON export + CSV import, dark mode, split
transactions. Add Playwright smoke tests for the main flows.
```

---

## 11. Open Decisions (answer before or during Phase 0)

1. **Remote access**: Tailscale (recommended) vs LAN-only?
2. **Auth style**: passkey (Face/Touch ID on phone) vs PIN?
3. **Budget periods**: monthly only, or also fortnightly/weekly (matches NZ pay cycles)?
4. **Historic data**: do you want to import older ASB CSVs for history beyond what Akahu returns?
5. **Package manager**: npm (default) or pnpm?
6. **Always-on PC?** If the PC sleeps, the phone can't sync — consider disabling sleep or using Wake-on-LAN.

---

## 12. Risks & Mitigations

| Risk | Mitigation |
|---|---|
| PC off/asleep → phone can't connect | Disable sleep on power; PWA caches last-known data read-only |
| Akahu/ASB connection expires | Detect auth errors, surface a reconnect banner, keep local data intact |
| Akahu rate limits / refresh cooldown | Conservative schedule, back off, manual refresh only when needed |
| Data loss | Daily DB backups + export; keep copy off-machine (encrypted) |
| Duplicate/changed transactions (pending → settled) | Upsert by `_id`; reconcile pending against settled on each sync |
| Incorrect forecasts | Show assumptions; allow editing recurring events; compare forecast vs actual |
