# Finance Tracker

A self-hosted personal finance tracker (PocketSmith-style) that pulls live ASB data through
[Akahu](https://developers.akahu.nz), runs on your PC, and works on your phone as a PWA.

The full plan and the build phases are in [FINANCE_TRACKER_PLAN.md](FINANCE_TRACKER_PLAN.md).
**Current status: Phase 0 (scaffold).**

## Stack

TypeScript everywhere · Fastify 5 · SQLite (better-sqlite3) + Drizzle ORM · React 19 + Vite 7 ·
Tailwind CSS 4 + shadcn/ui · TanStack Query · Zod · Vitest · ESLint + Prettier · npm workspaces.

```
apps/server     Fastify API, DB, (later) Akahu sync. Serves the built web app in production.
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
- `AKAHU_APP_TOKEN` / `AKAHU_USER_TOKEN`: from your Akahu personal app at my.akahu.nz. Not needed
  until Phase 1. The app shows "Akahu tokens: not set" until you fill them in.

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
