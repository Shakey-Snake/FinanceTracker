import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BudgetStatus, Recurring } from '@finance/shared';
import {
  baseRoutes,
  emptyBudgetMonth,
  mockApi,
  renderAt,
  thisMonthNz,
  transactionsFixture,
} from '@/test/mock-api';

afterEach(() => vi.unstubAllGlobals());

const budget = (
  o: Partial<BudgetStatus> & Pick<BudgetStatus, 'id' | 'categoryId'>,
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
  ...o,
});

// Groceries (2) budget $600, spent $300; Eating out (3) budget $150, spent $160 (over).
const month = (over: Record<string, unknown> = {}) => ({
  ...emptyBudgetMonth(thisMonthNz()),
  budgets: [
    budget({ id: 1, categoryId: 2 }),
    budget({
      id: 2,
      categoryId: 3,
      amountCents: 15000,
      availableCents: 15000,
      spentCents: 16000,
      remainingCents: -1000,
      progress: 1.07,
    }),
  ],
  totalAvailableCents: 75000,
  totalSpentCents: 46000,
  unbudgetedSpentCents: 4000,
  totalBudgetCents: 100000,
  allocatedCents: 75000,
  totalMonthSpentCents: 50000,
  spendByCategory: { '2': 30000, '3': 16000, none: 4000 },
  upcomingBillsCents: 20000,
  projectedMonthSpendCents: 120000,
  dailyVariableSpendCents: 2000,
  elapsed: 0.5,
  plan: { id: 1, name: 'Standard', isDefault: true },
  planChosen: false,
  plans: [{ id: 1, name: 'Standard', isDefault: true, budgetCount: 2 }],
  incomeReceivedCents: 0,
  incomeStillDueCents: 0,
  estimatedIncomeCents: 0,
  incomeEstimateBasis: 'recurring',
  ...over,
});

describe('What-if planner', () => {
  it('shows the effect of raising a budget before anything is saved', async () => {
    const api = mockApi({ ...baseRoutes(), 'GET /budgets': () => month() });
    renderAt('/budgets/what-if');

    fireEvent.click(await screen.findByRole('button', { name: 'Increase Eating out by $50' }));
    expect(screen.getByLabelText('Eating out monthly amount')).toHaveValue('200');

    const summary = screen.getByText('Allocated to categories').closest('div')!;
    expect(summary).toHaveTextContent('$750.00');
    expect(summary).toHaveTextContent('$800.00');
    // $1,000 total − $800 allocated.
    expect(screen.getByText('Not yet allocated').closest('div')).toHaveTextContent('$200.00');
    // Row: was $10 over, now $40 left.
    const row = screen.getByText('Eating out').closest('li')!;
    expect(row).toHaveTextContent('$10.00 over');
    expect(row).toHaveTextContent('$40.00 left');
    // The server's month-end estimate ($1,200) against the $1,000 total, with its breakdown.
    const estimate = screen.getByText(/Expected by month end: about \$1,200\.00/);
    expect(estimate).toHaveTextContent('$200.00 over your total');
    expect(estimate).toHaveTextContent('$200.00 of bills still due');
    expect(estimate).toHaveTextContent('your usual $20.00/day for the days left');

    expect(api.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Apply 1 change' })).toBeEnabled();
  });

  it('applies changes: updated amount from this month, new budget, removal and total', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /budgets': () => month(),
      'PATCH /budgets/2': () => budget({ id: 2, categoryId: 3 }),
      'POST /budgets': () => ({ status: 201, body: budget({ id: 9, categoryId: 1 }) }),
      'DELETE /budgets/1': () => ({ status: 204, body: undefined }),
      'PUT /budgets/total': () => ({ amountCents: 120000 }),
    });
    renderAt('/budgets/what-if');

    fireEvent.change(await screen.findByLabelText('Eating out monthly amount'), {
      target: { value: '250' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Groceries budget' }));
    fireEvent.change(screen.getByLabelText('Add a budget for'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByLabelText('Food & drink monthly amount')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Total monthly budget'), { target: { value: '1200' } });

    fireEvent.click(screen.getByRole('button', { name: 'Apply 4 changes' }));
    await waitFor(() => expect(api.find('PUT', '/budgets/total')).toHaveLength(1));
    expect(api.find('PATCH', '/budgets/2')[0]!.body).toEqual({
      amountCents: 25000,
      fromMonth: thisMonthNz(),
    });
    expect(api.find('DELETE', '/budgets/1')).toHaveLength(1);
    expect(api.find('POST', '/budgets')[0]!.body).toMatchObject({
      categoryId: 1,
      startMonth: thisMonthNz(),
    });
    expect(api.find('PUT', '/budgets/total')[0]!.body).toEqual({ amountCents: 120000 });
  });

  it('Reset discards everything', async () => {
    mockApi({ ...baseRoutes(), 'GET /budgets': () => month() });
    renderAt('/budgets/what-if');
    fireEvent.click(await screen.findByRole('button', { name: 'Increase Groceries by $50' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByLabelText('Groceries monthly amount')).toHaveValue('600');
    expect(screen.getByRole('button', { name: 'No changes' })).toBeDisabled();
  });
});

describe('Total budget on the Budgets page', () => {
  it('shows spending against the total and allocation, and saves a new total', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /budgets': () => month({ allocatedCents: 110000 }),
      'PUT /budgets/total': () => ({ amountCents: 150000 }),
    });
    renderAt('/budgets');
    const card = (await screen.findByText('Total budget')).closest('[data-slot=card]')!;
    expect(card).toHaveTextContent('$500.00 of $1,000.00');
    expect(card).toHaveTextContent('Over-allocated by$100.00');
    expect(card).toHaveTextContent('Bills still due this month$200.00');

    fireEvent.click(within(card as HTMLElement).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Total budget' });
    fireEvent.change(within(dialog).getByLabelText('Monthly total ($)'), {
      target: { value: '1500' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('PUT', '/budgets/total')).toHaveLength(1));
    expect(api.find('PUT', '/budgets/total')[0]!.body).toEqual({ amountCents: 150000 });
  });
});

const recurring = (o: Partial<Recurring> & Pick<Recurring, 'id' | 'name'>): Recurring => ({
  amountCents: -2299,
  frequency: 'monthly',
  anchorDate: '2026-11-15',
  endDate: null,
  categoryId: null,
  accountId: null,
  matchKey: null,
  isActive: true,
  source: 'manual',
  nextDate: '2026-12-15',
  monthlyEquivalentCents: -2299,
  lastSeen: null,
  ...o,
});

describe('Recurring page', () => {
  it('lists bills and income with monthly totals', async () => {
    mockApi({
      ...baseRoutes(),
      'GET /recurring': () => [
        recurring({ id: 1, name: 'Netflix' }),
        recurring({
          id: 2,
          name: 'Rent',
          amountCents: -60000,
          frequency: 'weekly',
          monthlyEquivalentCents: -260000,
        }),
        recurring({
          id: 3,
          name: 'Salary',
          amountCents: 345000,
          frequency: 'fortnightly',
          monthlyEquivalentCents: 747500,
        }),
      ],
    });
    renderAt('/recurring');
    expect(await screen.findByText('$2,622.99')).toBeInTheDocument(); // bills / month
    expect(screen.getByText('$7,475.00')).toBeInTheDocument(); // income / month
    const bills = screen.getByRole('region', { name: 'Bills' });
    expect(within(bills).getByText('Rent').closest('button')).toHaveTextContent('≈ $2,600.00/mo');
    expect(screen.getByRole('region', { name: 'Income' })).toHaveTextContent('Salary');
    expect(screen.getByRole('link', { name: 'Recurring' })).toHaveAttribute('aria-current', 'page');
  });

  it('adds a detected suggestion, keeping its match key', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /recurring/suggestions': () => [
        {
          matchKey: 'netflix com',
          name: 'NETFLIX.COM',
          amountCents: -2299,
          frequency: 'monthly',
          lastDate: '2026-11-27',
          nextDate: '2026-12-27',
          occurrences: 6,
          confidence: 1,
          categoryId: null,
          accountId: null,
        },
      ],
      'POST /recurring': ({ body }) => ({
        status: 201,
        body: recurring({ id: 5, ...(body as object) } as never),
      }),
      'POST /recurring/suggestions/dismiss': () => ({ ok: true }),
    });
    renderAt('/recurring');
    const s = await screen.findByRole('region', { name: 'Suggestions' });
    expect(s).toHaveTextContent('Monthly −$22.99 · seen 6×');
    fireEvent.click(within(s).getByRole('button', { name: 'Add' }));

    const dialog = await screen.findByRole('dialog', { name: 'New recurring item' });
    expect(within(dialog).getByLabelText('Amount ($)')).toHaveValue('22.99');
    expect(within(dialog).getByLabelText('Next due')).toHaveValue('2026-12-27');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Netflix' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('POST', '/recurring')).toHaveLength(1));
    expect(api.find('POST', '/recurring')[0]!.body).toMatchObject({
      name: 'Netflix',
      amountCents: -2299,
      frequency: 'monthly',
      anchorDate: '2026-12-27',
      matchKey: 'netflix com',
      source: 'detected',
    });

    fireEvent.click(within(s).getByRole('button', { name: 'Dismiss NETFLIX.COM' }));
    await waitFor(() => expect(api.find('POST', '/recurring/suggestions/dismiss')).toHaveLength(1));
  });

  it('creates income with a positive amount', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'POST /recurring': ({ body }) => ({
        status: 201,
        body: recurring({ id: 6, ...(body as object) } as never),
      }),
    });
    renderAt('/recurring');
    fireEvent.click(await screen.findByRole('button', { name: 'New' }));
    const dialog = await screen.findByRole('dialog', { name: 'New recurring item' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Pay' } });
    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'in' } });
    fireEvent.change(within(dialog).getByLabelText('Amount ($)'), { target: { value: '3450' } });
    fireEvent.change(within(dialog).getByLabelText('How often'), {
      target: { value: 'fortnightly' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('POST', '/recurring')).toHaveLength(1));
    expect(api.find('POST', '/recurring')[0]!.body).toMatchObject({
      amountCents: 345000,
      frequency: 'fortnightly',
    });
  });
});

describe('Home and transfers', () => {
  it('Home shows what’s coming up', async () => {
    mockApi({
      ...baseRoutes(),
      'GET /recurring/upcoming': () => [
        { recurringId: 1, name: 'Rent', date: '2026-12-09', amountCents: -60000, categoryId: null },
        { recurringId: 2, name: 'Pay', date: '2026-12-10', amountCents: 345000, categoryId: null },
      ],
    });
    renderAt('/');
    expect(await screen.findByText('Next 14 days · $600.00 of bills')).toBeInTheDocument();
    expect(screen.getByText('Rent')).toBeInTheDocument();
  });

  it('the edit sheet explains an automatic transfer pair', async () => {
    const out = {
      ...transactionsFixture[1]!,
      isTransfer: true,
      transferSource: 'auto' as const,
      transferPairId: 77,
    };
    mockApi({
      ...baseRoutes(),
      'GET /transactions': () => ({
        items: [out],
        nextCursor: null,
        total: 1,
        sumCents: out.amountCents,
      }),
      'GET /transactions/77': () => ({
        ...transactionsFixture[1],
        id: 77,
        amountCents: 1200,
        accountName: 'Savings',
      }),
    });
    renderAt('/transactions');
    fireEvent.click(await screen.findByText('Z ENERGY NEWMARKET'));
    expect(
      await screen.findByText(/Matched automatically with \+\$12\.00 in Savings/),
    ).toBeInTheDocument();
  });

  it('finds transfers with a preview before marking', async () => {
    const pair = {
      outId: 1,
      inId: 2,
      amountCents: 50000,
      outDate: '2026-11-20',
      inDate: '2026-11-21',
      outAccount: 'Everyday',
      inAccount: 'Savings',
      description: 'TO SAVINGS',
    };
    const api = mockApi({
      ...baseRoutes(),
      'POST /transfers/detect': ({ body }) => ({
        dryRun: (body as { dryRun: boolean }).dryRun,
        pairs: [pair],
      }),
    });
    renderAt('/rules');
    fireEvent.click(await screen.findByRole('button', { name: /find transfers/i }));
    const dialog = await screen.findByRole('dialog', { name: /transfers between your accounts/i });
    expect(await within(dialog).findByText('Everyday → Savings')).toBeInTheDocument();
    expect(
      api.find('POST', '/transfers/detect').every((c) => (c.body as { dryRun: boolean }).dryRun),
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark 1 as transfers' }));
    expect(await within(dialog).findByText('Marked 1 pair as transfers.')).toBeInTheDocument();
  });
});

describe('Budget suggestions', () => {
  const suggestions = {
    months: ['2026-09', '2026-10', '2026-11'],
    suggestions: [
      // Groceries already budgeted at $600; average says $650.
      {
        categoryId: 2,
        monthlyCents: [64000, 66000, 64500],
        averageCents: 64833,
        suggestedCents: 65000,
        currentBudgetCents: 60000,
      },
      // Food & drink (1) has regular spending but no budget yet.
      {
        categoryId: 1,
        monthlyCents: [9000, 11000, 10000],
        averageCents: 10000,
        suggestedCents: 10000,
        currentBudgetCents: null,
      },
    ],
  };

  it('fills in suggested amounts as unsaved changes, with each average shown', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /budgets': () => month(),
      'GET /budgets/suggestions': () => suggestions,
      'PATCH /budgets/1': () => budget({ id: 1, categoryId: 2 }),
      'POST /budgets': () => ({ status: 201, body: budget({ id: 9, categoryId: 1 }) }),
    });
    renderAt('/budgets/what-if');
    const panel = await screen.findByRole('region', { name: 'Suggest budgets' });
    fireEvent.click(within(panel).getByRole('button', { name: '3 mo' }));

    expect(
      await within(panel).findByText(/Filled in 2 budgets from your average monthly spending/),
    ).toBeInTheDocument();
    expect(api.find('GET', '/budgets/suggestions')[0]!.query.get('months')).toBe('3');
    expect(screen.getByLabelText('Groceries monthly amount')).toHaveValue('650');
    expect(screen.getByLabelText('Food & drink monthly amount')).toHaveValue('100');
    expect(screen.getByText('Groceries').closest('li')).toHaveTextContent(
      'Averaged $648.33/month over the last 3 months',
    );
    // Nothing saved yet.
    expect(api.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Apply 2 changes' }));
    await waitFor(() => expect(api.find('POST', '/budgets')).toHaveLength(1));
    expect(api.find('PATCH', '/budgets/1')[0]!.body).toEqual({
      amountCents: 65000,
      fromMonth: thisMonthNz(),
    });
    expect(api.find('POST', '/budgets')[0]!.body).toMatchObject({
      categoryId: 1,
      amountCents: 10000,
    });
  });

  it('runs automatically when opened from the Budgets page', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /budgets': () => month(),
      'GET /budgets/suggestions': () => suggestions,
    });
    renderAt('/budgets/what-if?suggest=6');
    expect(await screen.findByText(/Filled in 2 budgets/)).toBeInTheDocument();
    expect(api.find('GET', '/budgets/suggestions')[0]!.query.get('months')).toBe('6');
  });

  it('the empty Budgets page links to suggestions', async () => {
    mockApi(baseRoutes());
    renderAt('/budgets');
    expect(
      await screen.findByRole('link', { name: 'Suggest budgets from my spending' }),
    ).toHaveAttribute('href', '/budgets/what-if?suggest=3');
  });
});
