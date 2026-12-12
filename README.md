# Finance Tracker

A self-hosted personal finance tracker (PocketSmith-style) that pulls live ASB data through
[Akahu](https://developers.akahu.nz), runs on your PC, and works on your phone as a PWA.

The full plan and the build phases are in [FINANCE_TRACKER_PLAN.md](FINANCE_TRACKER_PLAN.md).
**Current status: Phase 6 (dark mode, push notifications, browser smoke tests).**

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
- `AKAHU_APP_TOKEN` / `AKAHU_USER_TOKEN`: from your Akahu personal app at my.akahu.nz. These
  are the first person's tokens (restart the server after editing `.env`). Anyone you add later
  connects their own Akahu account in the app instead (see [More than one person](#more-than-one-person)).

Then set the PIN you'll use to unlock the app (6–12 digits, typed hidden):

```powershell
npm run set-pin
```

This sets you up as the first person, called "Me" (rename with
`npm run users -- rename Me <name>`). Run it again any time to change the PIN; that signs you out
on every device.

The database files are created and migrated automatically when the server first starts:
`data/finance.db` holds your finances and `data/finance-users.db` holds who can sign in.

## More than one person

Each person who uses the app has **completely separate finances**: their own bank connection,
accounts, transactions, categories, rules, budgets, notifications and PIN. Nothing is shared.
Under the hood each person has their own database file, so one person's data is never even in a
query that runs for someone else.

Add, change and remove people on the PC:

```powershell
npm run users -- add "Sam"
```

| Command                                   | What it does                                                      |
| ----------------------------------------- | ----------------------------------------------------------------- |
| `npm run users`                           | List everyone, their data file and whether Akahu is connected     |
| `npm run users -- add <name>`             | Add a person (asks for their PIN)                                 |
| `npm run users -- pin <name>`             | Change someone's PIN (signs them out everywhere)                  |
| `npm run users -- rename <name> <new>`    | Rename someone                                                    |
| `npm run users -- akahu <name> [--clear]` | Save (or forget) someone's Akahu tokens from the PC               |
| `npm run users -- remove <name>`          | Remove someone. Their data file is kept, in case it was a mistake |

How it works:

- **Signing in:** once there's more than one person, the sign-in screen asks who you are, then for
  your PIN. Each device remembers the last name used. Wrong-PIN lockouts are per person.
- **Bank connection:** each person needs their own Akahu account and personal app. After signing
  in, they paste its **App ID Token** and **User Access Token** in **Manage → Settings → Account**.
  The app checks them with Akahu, saves them on the PC and syncs straight away. Only the first
  person (whose data is `data/finance.db`) can use the tokens in `.env`. Nobody else ever falls
  back to them, so a new person can't see your bank.
- **Syncing:** the schedule syncs everyone with Akahu connected, one after another.
  `npm run sync` does the same; `npm run sync -- --user Sam` syncs one person.
- **Shared phones:** signing in on a device stops it getting anyone else's notifications, and
  signing out (or **Lock**) clears its offline copy of your data.
- **Files:** everyone after the first person gets `data/finance-user-<n>.db`.
- **Upgrading:** the first time this version starts, your existing PIN, data and signed-in devices
  become the first person's ("Me"), so nobody has to sign in again.

## Try it with demo data

Want to look around before connecting your bank? This runs the built app against a fake Akahu
API with about 7 months of made-up NZ transactions, a few budgets and some rules:

```powershell
npm run demo
```

Open http://localhost:3001 and unlock with `DEMO_PIN` from
[scripts/demo/demo.env](scripts/demo/demo.env). There are two people: **Me** has the demo bank
data, and **Sam** starts empty so you can try connecting Akahu (the demo tokens `app_demo` and
`user_demo` work). The demo uses its own `data/demo*.db` files, so your real data and `.env` are
never touched. To start the demo fresh, stop it, delete `data/demo*.db*`, and run it again.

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

By default the server only listens on `127.0.0.1`. To use it from your phone, see below.

## Use it on your phone (Tailscale)

Phones only treat a site as a secure, installable app over **HTTPS**, and a home LAN address
like `http://192.168.x.x` doesn't count. [Tailscale](https://tailscale.com) gives the PC a private
HTTPS address that works at home and when you're out, and only your own devices can reach it.

1. Install Tailscale on the PC and on your phone, and sign in to both with the same account.
2. In the Tailscale admin console, under **DNS**, turn on **MagicDNS** and **HTTPS Certificates**.
3. With the app running (`npm start`), run this on the PC:

   ```powershell
   tailscale serve --bg 3000
   ```

   It prints your app's address, e.g. `https://your-pc.your-tailnet.ts.net`. `--bg` keeps
   serving after a reboot. Check it with `tailscale serve status`, and stop it with
   `tailscale serve --https=443 off`.

4. On the phone, open that address and unlock with your PIN.
   - **iPhone (Safari):** Share → **Add to Home Screen**.
   - **Android (Chrome):** ⋮ → **Install app**.

Keep `HOST=127.0.0.1`: `tailscale serve` connects to the app from the PC itself, so the app
never needs to listen on your network. The server trusts `X-Forwarded-Proto` only from loopback,
which lets it mark the session cookie `Secure` behind Tailscale.

Don't use `tailscale funnel`: it would put the app on the public internet.

## Start automatically when the PC boots

The phone can only sync while the PC is on and the app is running. Also turn off sleep when
plugged in (Settings → System → Power).

Install it as a background task that starts at boot, before anyone logs in, and restarts the app
if it crashes:

```powershell
npm run build
```

```powershell
npm run service:install
```

Windows asks for administrator rights (a UAC prompt) to register the task. The task itself runs
as you with normal rights, and no password is stored. The script checks that the app is built and
`.env` has a `SESSION_SECRET`, starts the app and waits until it answers. If `npm start` is
already running in a terminal, stop it first (Ctrl+C): the script won't start a second copy on
the same port.

| Command                     | What it does                                                   |
| --------------------------- | -------------------------------------------------------------- |
| `npm run service:status`    | Is the task installed, and is the app answering?               |
| `npm run service:restart`   | Restart the app. Do this after `npm run build` to use new code |
| `npm run service:stop`      | Stop it until the next restart or boot                         |
| `npm run service:uninstall` | Stop it and remove the task. Your data and logs are left alone |

- **Logs:** `data\logs\server.log`. Past 10 MB it starts a new file and keeps one old copy
  (`server.log.1`).
- **If the app crashes,** it restarts after 10 seconds. A clean shutdown stays stopped.
- **In Task Scheduler** it's the task called "Finance Tracker". The scripts are in
  [scripts/service](scripts/service).
- **Tailscale** remembers its `serve` setting across reboots, so the phone address keeps working.

## Security

- **PIN:** stored as a salted scrypt hash, and set only from the PC with `npm run set-pin` or
  `npm run users`. After 5 wrong attempts, that person's sign-in locks for 1 minute, then 2, 4
  and so on, up to 1 hour. An unknown name gets the same answer, in the same time, as a wrong PIN.
- **Separate finances:** each person's data is in its own database file, chosen from their
  session on every request.
- **Akahu tokens** people save in the app are kept in `data/finance-users.db` on the PC, like the
  ones in `.env`. They're never sent back to the browser.
- **Sessions:** a random token in an `HttpOnly`, `SameSite=Strict` cookie (plus `Secure` over
  HTTPS). The database stores only an HMAC of the token, keyed by `SESSION_SECRET`. A session
  expires after 30 days unused, and you re-enter the PIN at least every 90 days. **Lock** on the
  Home screen signs the device out and clears its offline copy.
- **Every `/api` route needs a session** except `/api/health` and the sign-in routes.
- **CSRF:** every request that changes data must send the `x-requested-with: finance-tracker`
  header and a matching `Origin` header.
- **Security headers:** helmet sets them, with a strict Content-Security-Policy (`default-src
'self'`).
- **Offline:** the service worker keeps a read-only copy of recent data, such as balances,
  budgets and the first page of transactions, so the app opens when the PC is off. Changes never
  queue offline.

## Scripts (run from repo root)

| Script                                                               | What it does                                                                                                |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                                        | Server + web in watch mode                                                                                  |
| `npm run build`                                                      | Build web (`apps/web/dist`) then server (`apps/server/dist`)                                                |
| `npm start`                                                          | Run the production build on `PORT` (default 3000)                                                           |
| `npm test` / `npm run test:watch`                                    | Vitest across all packages                                                                                  |
| `npm run typecheck`                                                  | `tsc` in every workspace                                                                                    |
| `npm run lint`                                                       | ESLint                                                                                                      |
| `npm run format` / `npm run format:check`                            | Prettier                                                                                                    |
| `npm run db:generate`                                                | Create a new Drizzle migration from `apps/server/src/db/schema.ts`                                          |
| `npm run db:migrate`                                                 | Apply migrations manually (the server also does it at startup)                                              |
| `npm run sync` (`-- --refresh`, `-- --user <name>`)                  | Sync everyone with Akahu connected (or one person) from the command line                                    |
| `npm run set-pin` (`-- --user <name>`)                               | Set up the first person, or change a PIN (signs them out everywhere)                                        |
| `npm run users`                                                      | List, add, rename and remove people (see [More than one person](#more-than-one-person))                     |
| `npm run demo`                                                       | Build, then run with fake Akahu data on http://localhost:3001                                               |
| `npm run icons`                                                      | Regenerate the app icons in `apps/web/public/icons`                                                         |
| `npm run service:install` (`restart`, `stop`, `status`, `uninstall`) | Run the app in the background from boot (see [Start automatically](#start-automatically-when-the-pc-boots)) |
| `npm run test:e2e`                                                   | Build, then run the browser smoke tests against your real Akahu data                                        |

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

The bottom navigation has five tabs: **Home**, **Transactions**, **Plan** (Budgets, Recurring,
Forecast), **Reports** (spending, trends, net worth) and **Manage** (Categories & tags, Rules, Settings).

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

## Plan: budgets, what-if, recurring and forecast

The **Plan** tab has three sections, **Budgets**, **Recurring** and **Forecast**, plus the
**What if** planner.

- **Budgets:**
  - One monthly budget per expense category. A parent category's budget includes its
    sub-categories.
  - Progress bars turn amber at 85% and red when you're over. The thin line marks how far
    through the month you are.
  - **Roll over** carries unspent money into the next month, and overspending reduces it.
    It counts from the month the budget was set up.
  - Use the arrows to look at other months. Budgets apply to earlier months too, even before
    you set them up, so you can see how past spending compares (at the budget's first amount).
  - **Changing an amount applies from the month you're viewing onwards.** Earlier months keep
    their amounts, so past results and rollover don't change.
- **Budget plans:** keep more than one set of budgets, e.g. "Standard" and "Christmas".
  - Pick a month's plan with **Budget plan** at the top of Plan. Months you haven't picked use
    the default plan.
  - **Manage plans** creates a plan (empty, or a copy of another plan's budgets), renames
    plans, changes the default, and deletes plans other than the default (with their budgets).
  - Rollover only counts months that use the same plan.
  - Your existing budgets became the "Standard" plan.
- **Estimated income:** the month's income so far plus what's still expected. That's your
  recurring income still due, or, if you haven't set any up under Recurring, about your
  average over the last 3 months. It counts money in that's in an income category or
  uncategorised (refunds don't count). It also shows what's left after your budgets.
- **Total budget:** an optional overall monthly limit for all spending, budgeted or not
  (transfers excluded). The card shows spending against it, how much is allocated to
  category budgets, how much is left to allocate (or over-allocated), and bills still due this
  month.
- **What if** (Plan → What if): try changes before saving any. Raise or lower any budget
  (±$50 buttons or type an amount), add a budget for another category (it starts at what you've
  spent there this month), remove one, or change the total budget. It shows before → after for
  allocated, left to allocate, money left in budgets, and each category's remaining. **Apply**
  saves everything from this month onwards; **Reset** discards it.
- **Suggest from my spending** (in What if, or from the empty Budgets page): fills in a monthly
  amount per category from your average net spending over the last 3, 6 or 12 complete months,
  rounded up to $10.
  - It covers categories you spent in during at least half of those months, averaging $20 or more.
  - Categories you already budget for get their suggested new amount. Ones with no spending at
    all are left alone.
  - A budgeted parent category is suggested as a whole.
  - Nothing is saved until you press **Apply**, so you can adjust each one or **Reset**.
- **Month-end estimate** (in What if): spent so far, plus recurring bills still due this month,
  plus your usual day-to-day spending for the days left. "Usual" is your average daily money out
  over the last 90 days, excluding transfers and recurring bills, so bills aren't counted twice.
- **Recurring:** bills and income with how often they happen (weekly, fortnightly, monthly,
  quarterly or yearly), next due date and a per-month equivalent. Pause, end or delete them.
  - **Found in your transactions:** a payee with a regular gap and a similar amount (within
    25%), seen at least 3 times (twice for yearly) and still active, is suggested with **Add** or
    **Dismiss**. Reference numbers are ignored, so "SPOTIFY P1234" and "SPOTIFY P9876" match.
    Frequent card spending, like weekly groceries or fuel, can also show up: dismiss what isn't a
    bill.
  - **Home** shows what's coming up in the next 14 days.

## Forecast (Plan → Forecast)

Projected end-of-day balances for the next 1, 3, 6 or 12 months, for all accounts combined or one
account at a time:

- **How it's calculated:**
  - It starts from each account's balance at the last sync.
  - It adds every active recurring bill and income item on its due dates.
  - It takes off your **usual day-to-day spending** every day. That's your average daily money out
    over the last 90 days, excluding bills and transfers, the same figure the What-if month-end
    estimate uses.
  - Items with no account, and day-to-day spending, come out of your main everyday account.
- **Which accounts are included:** everyday, savings and credit-card accounts. KiwiSaver,
  investments and loans are left out, because they don't fund day-to-day cash flow.
- **Low-balance warning:** set "Warn me below" (default $0). The page shows the first day a
  balance would drop below it and the lowest point, and the chart draws the alert as a dashed
  line.
- **Calendar:** each day's projected balance, with dots for bills and income. Days below the alert
  are tinted. Tap a day to see what's scheduled.
- **Scheduled:** a table of every bill and income item with the balance after that day. This is
  the chart's table view.

To change the forecast, edit your recurring items: add the bills it doesn't know about, and pause
the ones that stopped.

## Reports

Pick a month with the arrows at the top. Transfers between your accounts are never counted.

- **Spent and Income:** the month's totals.
  - Past months are compared with the whole previous month.
  - **This month is compared with the same days of last month**, e.g. 1–3 December vs 1–3
    November, so a part month isn't compared with a full one.
- **Spending by category:** ranked bars, with sub-categories rolled up into their parent. Refunds
  reduce their category's total. Tap a category to open its transactions for that month.
- **Compared with last month:** the biggest changes by category.
- **Top merchants:** where the money went, grouped by payee, with how many times you paid each.
- **Income vs spending:** the last 6 months.
- **Net worth:** weekly, over 6 months, 1 year or 2 years, with each account's current balance.
  - **Bank, card and loan history** is worked back from today's balance by undoing later
    transactions, so it goes as far back as your synced history (up to about 2 years). The
    chart starts where that history begins.
  - **KiwiSaver and investments** move with the market, so they use the balance recorded at each
    daily sync instead.

Every chart has a **Table** button with the same numbers. Chart colours are validated for
colour-blind readers and have separate light and dark-mode steps.

## Dark mode

Manage → Settings → **Appearance**: System (follows your phone or computer), Light or Dark. The
choice is saved on each device. It's applied before the page draws, so dark mode never flashes
light on start. Chart colours have their own dark-mode steps.

## Push notifications

Manage → Settings → **Notifications** → **Turn on for this device**. Each phone or computer
subscribes separately. After every sync, the server checks for:

- **Large purchases:** new money out of at least the amount you set (default $200). It sends up to
  3 alerts, then a summary.
- **Budgets:** once at 85% and once when used up, per budget per month.
- **Low balance:** when the forecast shows a balance dropping below your Forecast alert within 14
  days. It warns once, again if the date gets earlier, and with a weekly reminder while it still
  applies.

Each alert fires once. Tap a notification to open the relevant page. Turn off **Show amounts and
merchants** if you'd rather your lock screen just said "Large purchase". **Send a test** checks
your setup. Nothing is evaluated while no device is subscribed.

**Requirements:**

- Push needs HTTPS: on your phone, use the Tailscale address. On the PC itself, http://localhost
  works.
- **iPhone (iOS 16.4+):** add the app to your Home Screen first, then open it from there to turn
  notifications on.
- If iPhone notifications don't arrive, set `VAPID_SUBJECT=mailto:you@example.com` in `.env` (Apple
  wants a real contact) and restart.

Messages travel through your browser maker's push service (Google, Apple or Mozilla), encrypted
end to end with the Web Push standard. The server creates its own signing keys on first use and
keeps them in the database.

## Browser smoke tests (Playwright)

```powershell
npm run test:e2e
```

This builds the app and runs 9 short browser tests at phone size: sign-in, sync status,
transactions, Manage, Plan (a budget, What if, recurring, forecast), Reports, dark mode and Lock.
They run against your **real Akahu account**, but safely:

- **Separate database:** fresh `data/e2e*.db` files on port 3002, with a random PIN generated
  for each run. Your `data/finance*.db` files are never opened.
- **Read-only:** one normal sync reads from Akahu. It never asks the bank for a refresh.
- **Not tied to your numbers:** the tests check that things work, not specific amounts.
- **No saved traces:** traces and videos are off. A failing test saves a screenshot to
  `test-results/`, which is gitignored but can show real balances. Delete it when you're done.

The first run downloads Playwright's Chromium (`npx playwright install chromium`).

## Transfers between your accounts

Money out of one of your accounts and **exactly the same amount** into another of your accounts
within **3 days** is paired as a transfer, so it doesn't count as spending or income. This runs
on every sync. For older data, use Rules → **Find transfers between my accounts…**, which
previews the pairs first. If several credits match, the one closest in date is used.

Your decision always wins: unticking "Transfer" on one side un-pairs both sides, and detection
won't pair them again. A pair is undone automatically if Akahu removes one side. Transfers to
accounts that aren't connected to Akahu, such as a partner's, can't be paired: mark those
yourself.

## Dashboard

- **How spending is counted:** refunds offset spending within the same category, so it's net
  spending. Transfers (marked, or in a Transfer-type category) never count. In the uncategorised
  bucket, only money out counts.
- **Home:** this month's spending and income, overall budget progress, the 3 budgets closest to
  their limit, a link to uncategorised transactions, what's coming up, recent transactions,
  balances and sync status.
- **How spending is counted:** refunds offset spending within the same category, so it's net
  spending. Transfers (marked, or in a Transfer-type category) never count. In the uncategorised
  bucket, only money out counts.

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
- Keep `HOST=127.0.0.1` and reach the app from other devices through `tailscale serve`.
