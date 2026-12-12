import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BudgetStatus } from '@finance/shared';
import { AUTH_REQUIRED_EVENT } from '@/lib/api';
import {
  baseRoutes,
  emptyBudgetMonth,
  mockApi,
  renderAt,
  thisMonthNz,
  transactionsFixture,
} from '@/test/mock-api';

afterEach(() => vi.unstubAllGlobals());

const signedOut = (overrides: Record<string, unknown> = {}) => ({
  authenticated: false,
  pinSet: true,
  lockedUntil: null,
  ...overrides,
});

describe('PIN login', () => {
  it('shows the PIN screen instead of the app when signed out', async () => {
    const api = mockApi({ ...baseRoutes(), 'GET /auth/status': () => signedOut() });
    renderAt('/transactions');
    expect(await screen.findByLabelText('Enter your PIN')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    // No data requests are made while locked.
    expect(api.find('GET', '/transactions')).toHaveLength(0);
  });

  it('unlocks with the right PIN, sending the CSRF header', async () => {
    let authed = false;
    const api = mockApi({
      ...baseRoutes(),
      'GET /auth/status': () =>
        authed ? { authenticated: true, pinSet: true, lockedUntil: null } : signedOut(),
      'POST /auth/login': () => {
        authed = true;
        return { ok: true };
      },
    });
    renderAt('/');
    const input = await screen.findByLabelText('Enter your PIN');
    const unlock = screen.getByRole('button', { name: 'Unlock' });
    fireEvent.change(input, { target: { value: '12a345' } });
    expect(input).toHaveValue('12345'); // digits only
    expect(unlock).toBeDisabled(); // needs 6+
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.click(unlock);

    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(api.find('POST', '/auth/login')[0]!.body).toEqual({ pin: '123456' });
    const [, init] = api.fetchMock.mock.calls.find(([u]) => String(u) === '/api/auth/login')!;
    expect((init!.headers as Record<string, string>)['x-requested-with']).toBe('finance-tracker');
  });

  it('says when the PIN is wrong and counts down a lockout', async () => {
    let attempts = 0;
    mockApi({
      ...baseRoutes(),
      'GET /auth/status': () => signedOut(),
      'POST /auth/login': () => {
        attempts++;
        return attempts === 1
          ? { status: 401, body: { error: 'Wrong PIN', code: 'WRONG_PIN', lockedUntil: null } }
          : {
              status: 429,
              body: {
                error: 'Too many',
                code: 'LOCKED',
                lockedUntil: new Date(Date.now() + 90_000).toISOString(),
              },
            };
      },
    });
    renderAt('/');
    const input = await screen.findByLabelText('Enter your PIN');
    fireEvent.change(input, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(await screen.findByText('Wrong PIN. Try again.')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(
      await screen.findByText(/Too many attempts. Try again in 1m 3\ds|1m 2\ds/),
    ).toBeInTheDocument();
    expect(input).toBeDisabled();
  });

  it('explains how to set a PIN on first run', async () => {
    mockApi({ ...baseRoutes(), 'GET /auth/status': () => signedOut({ pinSet: false }) });
    renderAt('/');
    expect(await screen.findByText('npm run set-pin')).toBeInTheDocument();
  });

  it('returns to the PIN screen when the session expires mid-use', async () => {
    let authed = true;
    mockApi({
      ...baseRoutes(),
      'GET /auth/status': () =>
        authed ? { authenticated: true, pinSet: true, lockedUntil: null } : signedOut(),
    });
    renderAt('/');
    await screen.findByRole('navigation', { name: 'Main' });
    authed = false;
    act(() => {
      window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
    });
    expect(await screen.findByLabelText('Enter your PIN')).toBeInTheDocument();
  });

  it('Lock signs out', async () => {
    let authed = true;
    const api = mockApi({
      ...baseRoutes(),
      'GET /auth/status': () =>
        authed ? { authenticated: true, pinSet: true, lockedUntil: null } : signedOut(),
      'POST /auth/logout': () => {
        authed = false;
        return { ok: true };
      },
    });
    renderAt('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Lock' }));
    expect(await screen.findByLabelText('Enter your PIN')).toBeInTheDocument();
    expect(api.find('POST', '/auth/logout')).toHaveLength(1);
  });
});

const budget = (
  overrides: Partial<BudgetStatus> & Pick<BudgetStatus, 'id' | 'categoryId'>,
): BudgetStatus => ({
  period: 'monthly',
  amountCents: 60000,
  rollover: false,
  startMonth: thisMonthNz(),
  carriedCents: 0,
  availableCents: 60000,
  spentCents: 30000,
  remainingCents: 30000,
  progress: 0.5,
  ...overrides,
});

describe('Budgets page', () => {
  it('shows totals and per-category progress, most-used first', async () => {
    mockApi({
      ...baseRoutes(),
      'GET /budgets': ({ query }) => ({
        ...emptyBudgetMonth(query.get('month') ?? thisMonthNz()),
        budgets: [
          budget({ id: 1, categoryId: 2 }),
          budget({
            id: 2,
            categoryId: 3,
            amountCents: 10000,
            availableCents: 8000,
            carriedCents: -2000,
            spentCents: 12000,
            remainingCents: -4000,
            progress: 1.5,
            rollover: true,
          }),
        ],
        totalAvailableCents: 68000,
        totalSpentCents: 42000,
        unbudgetedSpentCents: 5000,
      }),
    });
    renderAt('/budgets');
    expect(await screen.findByText(/of \$680\.00/)).toBeInTheDocument();
    expect(screen.getByText('$260.00 left')).toBeInTheDocument();
    expect(screen.getByText(/Plus \$50\.00 spent outside any budget/)).toBeInTheDocument();

    const rows = within(screen.getByRole('main')).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Eating out');
    expect(rows[0]).toHaveTextContent('$40.00 over');
    expect(rows[0]).toHaveTextContent('(incl. −$20.00 carried)');
    expect(rows[1]).toHaveTextContent('Groceries');
    expect(within(rows[0]!).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '150');
  });

  it('switches months', async () => {
    const api = mockApi(baseRoutes());
    renderAt('/budgets');
    await screen.findByText(/No budgets in Standard for/);
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    await waitFor(() =>
      expect(api.find('GET', '/budgets').some((c) => c.query.get('month') !== thisMonthNz())).toBe(
        true,
      ),
    );
    expect(screen.getByRole('button', { name: 'Back to this month' })).toBeInTheDocument();
  });

  it('creates a budget for an expense category', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'POST /budgets': ({ body }) => ({
        status: 201,
        body: budget({ id: 9, ...(body as object) } as never),
      }),
    });
    renderAt('/budgets');
    fireEvent.click(await screen.findByRole('button', { name: 'New' }));
    const dialog = await screen.findByRole('dialog', { name: 'New budget' });
    const select = within(dialog).getByLabelText('Category');
    // Income categories aren't offered.
    expect(within(select).queryByText('Salary & wages')).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: '2' } });
    fireEvent.change(within(dialog).getByLabelText('Monthly amount ($)'), {
      target: { value: '650.50' },
    });
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.find('POST', '/budgets')).toHaveLength(1));
    expect(api.find('POST', '/budgets')[0]!.body).toEqual({
      categoryId: 2,
      amountCents: 65050,
      rollover: true,
      startMonth: thisMonthNz(),
      planId: 1,
    });
  });
});

describe('Home dashboard', () => {
  it('shows month totals, budgets, recent transactions and an uncategorised prompt', async () => {
    mockApi({
      ...baseRoutes(),
      'GET /dashboard': () => ({
        month: thisMonthNz(),
        incomeCents: 345000,
        spendingCents: 123456,
        budgets: {
          ...emptyBudgetMonth(thisMonthNz()),
          budgets: [budget({ id: 1, categoryId: 2 })],
          totalAvailableCents: 60000,
          totalSpentCents: 30000,
        },
        recent: transactionsFixture,
        uncategorisedCount: 3,
      }),
    });
    renderAt('/');
    expect(await screen.findByText('$1,234.56')).toBeInTheDocument();
    expect(screen.getByText('$3,450.00')).toBeInTheDocument();
    expect(screen.getByText(/Budgets: \$300\.00/)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /3 transactions this month need a category/ }),
    ).toHaveAttribute('href', expect.stringContaining('/transactions?categoryId=none&from='));
    expect(screen.getByText('Countdown')).toBeInTheDocument();
  });
});
