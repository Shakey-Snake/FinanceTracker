// Runs the built app against fake Akahu data so you can try every feature without real tokens.
// Usage: npm run demo   (builds first). Uses data/demo.db; your real data is untouched.
//
// 1. starts the fake Akahu API
// 2. sets up two people, Me (with the fake bank data) and Sam (empty), and syncs (via the CLIs)
// 3. seeds a few budgets/rules/tags through the real HTTP API (first run only)
// 4. serves the app at http://localhost:3001
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const demoEnv = Object.fromEntries(
  fs
    .readFileSync(path.join(root, 'scripts/demo/demo.env'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.trim().startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
);
const env = {
  ...process.env,
  ...demoEnv,
  NODE_ENV: 'production',
  AKAHU_BASE_URL: `http://127.0.0.1:${demoEnv.FAKE_AKAHU_PORT}/v1`,
};
const base = `http://localhost:${env.PORT}`;
const children = [];

function start(cmd, args, label) {
  const child = spawn(cmd, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const prefix = (chunk) =>
    chunk
      .toString()
      .split(/\r?\n/)
      .filter(Boolean)
      .forEach((line) => console.log(`[${label}] ${line}`));
  child.stdout.on('data', prefix);
  child.stderr.on('data', prefix);
  return child;
}

function run(args) {
  const res = spawnSync(`npm ${args.join(' ')}`, { cwd: root, env, stdio: 'inherit', shell: true });
  if (res.status !== 0) throw new Error(`npm ${args.join(' ')} failed`);
}

/** Polls until the URL answers. Any HTTP status counts as "up" unless `okOnly`. */
async function waitFor(url, { okOnly = true, tries = 50 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok || !okOnly) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${url} did not come up`);
}

async function seed() {
  const headers = { 'content-type': 'application/json', 'x-requested-with': 'finance-tracker' };
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Me', pin: env.DEMO_PIN }),
  });
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('demo login failed');
  const call = (method, p, body) =>
    fetch(`${base}/api${p}`, {
      method,
      headers: { ...headers, cookie },
      body: body && JSON.stringify(body),
    }).then((r) => r.json());

  const budgets = await call('GET', '/budgets');
  if (budgets.budgets.length > 0) return; // already seeded

  const cats = await call('GET', '/categories');
  const id = (name) => cats.find((c) => c.name === name).id;
  const month = budgets.month;
  // Start the groceries budget two months back so rollover has some history to show.
  const [y, m] = month.split('-').map(Number);
  const back = new Date(Date.UTC(y, m - 3, 1));
  const start = `${back.getUTCFullYear()}-${String(back.getUTCMonth() + 1).padStart(2, '0')}`;

  await call('POST', '/budgets', {
    categoryId: id('Groceries'),
    amountCents: 100000,
    rollover: true,
    startMonth: start,
  });
  await call('POST', '/budgets', { categoryId: id('Fuel'), amountCents: 30000 });
  await call('POST', '/budgets', { categoryId: id('Eating out'), amountCents: 15000 });
  await call('POST', '/budgets', {
    categoryId: id('Subscriptions & streaming'),
    amountCents: 5000,
  });
  await call('POST', '/rules', {
    matchField: 'description',
    matchType: 'regex',
    matchValue: '^(netflix|spotify)',
    categoryId: id('Subscriptions & streaming'),
  });
  await call('POST', '/rules', {
    matchField: 'description',
    matchType: 'contains',
    matchValue: 'salary',
    categoryId: id('Salary & wages'),
  });
  await call('POST', '/rules', {
    matchField: 'description',
    matchType: 'contains',
    matchValue: 'mercury energy',
    categoryId: id('Power & gas'),
  });
  await call('POST', '/rules', {
    matchField: 'description',
    matchType: 'regex',
    matchValue: '^transfer (to|from)',
    categoryId: id('Between my accounts'),
  });
  await call('POST', '/rules/apply', { dryRun: false });
  await call('POST', '/tags', { name: 'Tax deductible', colour: '#16a34a' });
  await call('POST', '/rules', {
    matchField: 'description',
    matchType: 'contains',
    matchValue: 'rent',
    categoryId: id('Rent'),
  });
  await call('POST', '/rules/apply', { dryRun: false });
  await call('POST', '/budgets', { categoryId: id('Rent'), amountCents: 280000 });
  await call('PUT', '/budgets/total', { amountCents: 400000 });
  // Accept what recurring detection finds in the fake history (rent, pay, subscriptions, power).
  // Only the genuine bills/income; frequent card spending (fuel, cafes) is also suggested as
  // "weekly", which is what the Dismiss button is for.
  const genuine = /rent|salary|netflix|spotify|mercury/;
  const suggestions = (await call('GET', '/recurring/suggestions')).filter((s) =>
    genuine.test(s.matchKey),
  );
  for (const s of suggestions) {
    // "RENT 12 SMITH ST AP" -> "Rent", "ACME LTD SALARY" -> "Acme Ltd Salary".
    const name = s.name
      .replace(/\s+\d.*$/, '')
      .toLowerCase()
      .replace(/(^|\s)\S/g, (c) => c.toUpperCase());
    await call('POST', '/recurring', {
      name,
      amountCents: s.amountCents,
      frequency: s.frequency,
      anchorDate: s.nextDate,
      categoryId: s.categoryId,
      accountId: s.accountId,
      matchKey: s.matchKey,
      source: 'detected',
    });
  }
  console.log('[demo] seeded budgets, a total budget, rules, recurring items and a tag');
}

const shutdown = () => {
  for (const c of children) c.kill();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  start(process.execPath, ['scripts/demo/fake-akahu.mjs'], 'akahu');
  // Without demo tokens the fake API answers 401, which still means it's up.
  await waitFor(`http://127.0.0.1:${env.FAKE_AKAHU_PORT}/v1/accounts`, { okOnly: false });
  run(['run', 'set-pin', '--silent', '--', '--user', 'Me', '--from-env', 'DEMO_PIN']);
  // A second person with separate (empty) finances, to try the name picker and connecting Akahu.
  run([
    'run',
    'users',
    '--silent',
    '--',
    'add',
    'Sam',
    '--pin-from-env',
    'DEMO_PIN',
    '--if-missing',
  ]);
  run(['run', 'sync', '--silent']);
  start(process.execPath, ['--enable-source-maps', 'apps/server/dist/index.js'], 'server');
  await waitFor(`${base}/api/health`);
  await seed();
  console.log(
    `\n  Demo running at ${base}  (sign in as Me or Sam; PIN is DEMO_PIN in scripts/demo/demo.env)\n  Ctrl+C to stop.\n`,
  );
} catch (err) {
  console.error(err);
  shutdown();
}
