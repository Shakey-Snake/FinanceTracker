import { expect, test, type Page } from '@playwright/test';

// Smoke tests of the built app with your real Akahu data (synced into data/e2e.db by
// scripts/e2e/start.mjs). They check that each main flow works without asserting specific
// amounts or names, so they keep passing as your data changes. Anything they create (a budget,
// the theme) lives only in the throwaway e2e database / browser profile.

const PIN = process.env.E2E_PIN!;

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByLabel('Enter your PIN').fill(PIN);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

// Any uncaught error in the page fails the test.
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (err) => {
    throw err;
  });
});

test('the API refuses requests without a session', async ({ request }) => {
  expect((await request.get('/api/transactions')).status()).toBe(401);
  expect((await request.get('/api/accounts')).status()).toBe(401);
  const health = await (await request.get('/api/health')).json();
  expect(health).toMatchObject({ status: 'ok', database: 'ok', akahuConfigured: true });
});

test('sign in: a wrong PIN is refused, the right one unlocks', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Enter your PIN').fill('00000000');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByText('Wrong PIN. Try again.')).toBeVisible();
  await page.getByLabel('Enter your PIN').fill(PIN);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});

test('home shows a successful Akahu sync, accounts and the month summary', async ({ page }) => {
  await signIn(page);
  await expect(page.getByText(/Last successful sync: (just now|\d+ (min|h) ago)/)).toBeVisible();
  await expect(page.getByText(/Akahu rejected the connection/)).toHaveCount(0);
  await expect(page.getByText('This month', { exact: true })).toBeVisible();
  const accounts = page.locator('[data-slot=card]').filter({ hasText: 'Net position' });
  await expect(accounts.getByRole('listitem').first()).toBeVisible();
  await expect(page.getByText(/Server ok · database ok · Akahu configured/)).toBeVisible();
});

test('transactions: list, search and open one', async ({ page }) => {
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Transactions' })
    .click();
  const rows = page.getByRole('main').getByRole('listitem');
  await expect(rows.first()).toBeVisible();
  await expect(page.getByText(/[\d,]+ transactions · net/)).toBeVisible();

  // Search for the first row's name: it should still be there.
  const name = (await rows.first().locator('p').first().innerText()).trim();
  await page.getByRole('searchbox', { name: 'Search transactions' }).fill(name.slice(0, 20));
  await expect(page).toHaveURL(/q=/);
  await expect(rows.first()).toContainText(name.slice(0, 20), { ignoreCase: true });

  // Open the edit sheet and close it without saving.
  await rows.first().getByRole('button').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog').getByLabel('Category')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('manage: categories, tags, rules and settings pages', async ({ page }) => {
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Manage' })
    .click();
  await expect(page.getByRole('region', { name: 'Expenses' })).toContainText('Groceries');
  await expect(page.getByRole('region', { name: 'Tags' })).toBeVisible();
  await page.getByRole('link', { name: 'Rules' }).click();
  await expect(page.getByRole('heading', { name: 'Rules' })).toBeVisible();
  await page.getByRole('button', { name: /Apply rules to existing transactions/ }).click();
  await expect(page.getByRole('dialog')).toContainText(/would change|already up to date/);
  await page.keyboard.press('Escape');
});

test('plan: create a budget, try a what-if, view recurring and the forecast', async ({ page }) => {
  await signIn(page);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Plan' }).click();

  // Budgets are empty in the fresh e2e database: add one.
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New budget' });
  await dialog.getByLabel('Category').selectOption({ label: 'Groceries' });
  await dialog.getByLabel('Monthly amount ($)').fill('600');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('main').getByText('Groceries', { exact: true })).toBeVisible();

  // What-if: a change shows before → after and can be reset without saving.
  await page.getByRole('link', { name: 'What if' }).click();
  await page.getByRole('button', { name: 'Increase Groceries by $50' }).click();
  await expect(page.getByLabel('Groceries monthly amount')).toHaveValue('650');
  await expect(page.getByRole('button', { name: 'Apply 1 change' })).toBeEnabled();
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByRole('button', { name: 'No changes' })).toBeDisabled();

  await page.goto('/recurring');
  await expect(page.getByRole('navigation', { name: 'Plan' })).toBeVisible();

  await page.getByRole('link', { name: 'Forecast' }).click();
  await expect(page.getByRole('status').or(page.getByRole('alert')).first()).toContainText(
    /On track|Low balance ahead/,
  );
  await expect(
    page
      .getByRole('img', { name: /Projected balance/ })
      .locator('svg')
      .first(),
  ).toBeVisible();
  await expect(
    page
      .getByRole('heading', { name: 'Calendar' })
      .or(page.getByText('Calendar', { exact: true }))
      .first(),
  ).toBeVisible();
});

test('reports: categories, trend and net worth, with table views', async ({ page }) => {
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Reports' })
    .click();
  await expect(page.getByText('Spending by category')).toBeVisible();
  const trend = page.locator('[data-slot=card]').filter({ hasText: 'Income vs spending' });
  await expect(trend.locator('svg').first()).toBeVisible();
  await trend.getByRole('button', { name: 'Table' }).click();
  await expect(trend.getByRole('table')).toBeVisible();

  const netWorth = page.locator('[data-slot=card]').filter({ hasText: 'Net worth' }).last();
  await expect(netWorth.locator('svg').first()).toBeVisible();
  await expect(netWorth.getByRole('listitem').first()).toBeVisible();
});

test('settings: dark mode applies and is remembered', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await page.getByRole('radio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  // Applied before React starts (theme-init.js), and still selected.
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('Notifications', { exact: true })).toBeVisible();
  await page.getByRole('radio', { name: 'Light' }).click();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
});

test('lock signs out', async ({ page }) => {
  await signIn(page);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Home' }).click();
  await page.getByRole('button', { name: 'Lock' }).click();
  await expect(page.getByLabel('Enter your PIN')).toBeVisible();
  expect((await page.request.get('/api/transactions')).status()).toBe(401);
});
