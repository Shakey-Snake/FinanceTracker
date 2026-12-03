// Starts the built app for the Playwright smoke tests, against your REAL Akahu account but in a
// separate, throwaway database. Your real data/finance.db is never touched.
//
//   - Akahu tokens come from your .env (read-only: one normal sync, never a bank refresh)
//   - database: data/e2e.db, recreated on every run
//   - port 3002, a random session secret, no scheduled sync
//   - PIN: E2E_PIN from the environment (playwright.config.ts generates a random one per run)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dbPath = path.join(root, 'data', 'e2e.db');

if (!process.env.E2E_PIN) {
  console.error('E2E_PIN is not set (run through `npm run test:e2e`).');
  process.exit(1);
}

const env = {
  ...process.env,
  NODE_ENV: 'production',
  DB_PATH: './data/e2e.db',
  PORT: process.env.E2E_PORT ?? '3002',
  SYNC_CRON: 'off',
  SESSION_SECRET: randomBytes(32).toString('hex'),
};

// Fresh databases each run: only the throwaway e2e copies (e2e.db, e2e-users.db, e2e-user-N.db)
// and their WAL files.
const dataDir = path.dirname(dbPath);
fs.mkdirSync(dataDir, { recursive: true });
for (const file of fs.readdirSync(dataDir)) {
  if (/^e2e(-users|-user-\d+)?\.db(-wal|-shm)?$/.test(file)) {
    fs.rmSync(path.join(dataDir, file), { force: true });
  }
}

function run(cmd) {
  const res = spawnSync(cmd, { cwd: root, env, stdio: 'inherit', shell: true });
  if (res.status !== 0) {
    console.error(`[e2e] "${cmd}" failed`);
    process.exit(1);
  }
}

run('npm run set-pin --silent -- --from-env E2E_PIN');
// One real, read-only sync so the tests see your actual accounts and transactions.
run('npm run sync --silent');

const server = spawn(process.execPath, ['apps/server/dist/index.js'], {
  cwd: root,
  env,
  stdio: 'inherit',
});
const stop = () => server.kill();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', (code) => process.exit(code ?? 0));
