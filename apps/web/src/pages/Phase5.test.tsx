import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Forecast, NetWorth, Reports } from '@finance/shared';
import { baseRoutes, mockApi, renderAt } from '@/test/mock-api';

afterEach(() => vi.unstubAllGlobals());

// The pages are lazy-loaded in the app; warm the modules so the first test isn't timing the import.
beforeAll(async () => {
  await Promise.all([import('./ForecastPage'), import('./ReportsPage')]);
});

// Recharts measures its container; jsdom has no layout, so give it a size.
vi.mock('recharts', async (orig) => {
  const actual = await orig<typeof import('recharts')>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div style={{ width: 400, height: 200 }}>{children}</div>
    ),
  };
});

const day = (offset: number) => {
  const d = new Date(Date.UTC(2027, 0, 1 + offset));
  return d.toISOString().slice(0, 10);
};

function forecast(over: Partial<Forecast> = {}): Forecast {
  // Everyday (1) starts at $1,000; rent of $600 on day 2; pay of $2,000 on day 4. Savings (2) $5,000.
  const days = Array.from({ length: 10 }, (_, i) => {
    const date = day(i + 1);
    const everyday = 100000 - (i >= 1 ? 60000 : 0) + (i >= 3 ? 200000 : 0) - (i + 1) * 1000;
    return {
      date,
      balanceCents: everyday + 500000,
      byAccount: { '1': everyday, '2': 500000 },
      events:
        i === 1
          ? [{ name: 'Rent', amountCents: -60000, accountId: 1, recurringId: 1 }]
          : i === 3
            ? [{ name: 'Pay', amountCents: 200000, accountId: 1, recurringId: 2 }]
            : [],
    };
  });
  return {
    from: day(1),
    to: day(10),
    thresholdCents: 50000,
    startBalanceCents: 600000,
    accounts: [
      {
        id: 1,
        name: 'Everyday',
        startBalanceCents: 100000,
        isDefault: true,
        lowest: { date: day(3), balanceCents: 37000 },
        firstBelowThreshold: day(2),
      },
      {
        id: 2,
        name: 'Savings',
        startBalanceCents: 500000,
        isDefault: false,
        lowest: { date: day(0), balanceCents: 500000 },
        firstBelowThreshold: null,
      },
    ],
    days,
    lowest: { date: day(3), balanceCents: 537000 },
    firstBelowThreshold: null,
    endBalanceCents: days.at(-1)!.balanceCents,
    assumptions: {
      dailyVariableSpendCents: 1000,
      recurringItems: 2,
      defaultAccountName: 'Everyday',
    },
    ...over,
  };
}

describe('Forecast page', () => {
  it('shows the outlook, chart, scheduled items and assumptions', async () => {
    const api = mockApi({ ...baseRoutes(), 'GET /forecast': () => forecast() });
    renderAt('/forecast');

    expect(await screen.findByRole('status')).toHaveTextContent(
      'On track. Your combined balance stays above $500.00',
    );
    expect(
      screen.getByRole('img', { name: /Projected balance for All accounts/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('Now').nextSibling).toHaveTextContent('$6,000.00');

    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(3); // header + rent + pay
    expect(within(table).getByText('Rent').closest('tr')).toHaveTextContent('−$600.00');
    expect(screen.getByText(/usual day-to-day spending: \$10\.00 a day/)).toBeInTheDocument();
    expect(api.find('GET', '/forecast')[0]!.query.get('months')).toBe('3');

    fireEvent.click(screen.getByRole('button', { name: '6 mo' }));
    await waitFor(() => expect(api.find('GET', '/forecast').at(-1)!.query.get('months')).toBe('6'));
  });

  it('warns when an account will drop below the threshold', async () => {
    mockApi({ ...baseRoutes(), 'GET /forecast': () => forecast() });
    renderAt('/forecast');
    fireEvent.change(await screen.findByLabelText('Account'), { target: { value: '1' } });
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Low balance ahead\. Everyday is forecast to drop below \$500\.00 on .* reaching \$370\.00/,
    );
    // Calendar days below the threshold are flagged; tapping a day lists its items.
    const rentDay = screen.getByRole('button', { name: /: \$380\.00, 1 scheduled/ });
    fireEvent.click(rentDay);
    expect(screen.getByText(/at end of day/).parentElement).toHaveTextContent('Rent−$600.00');
  });

  it('saves the low-balance threshold', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /forecast': () => forecast(),
      'PUT /forecast/threshold': () => ({ amountCents: 100000 }),
    });
    renderAt('/forecast');
    const input = await screen.findByLabelText('Warn me below ($)');
    expect(input).toHaveValue('500');
    fireEvent.change(input, { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('PUT', '/forecast/threshold')).toHaveLength(1));
    expect(api.find('PUT', '/forecast/threshold')[0]!.body).toEqual({ amountCents: 100000 });
  });

  it('is reachable from the Plan tabs', async () => {
    mockApi({ ...baseRoutes(), 'GET /forecast': () => forecast() });
    renderAt('/budgets');
    fireEvent.click(await screen.findByRole('link', { name: 'Forecast' }));
    expect(await screen.findByRole('group', { name: 'Forecast period' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Plan' })).toHaveAttribute('aria-current', 'page');
  });
});

const reports = (month: string): Reports => ({
  month,
  trend: [
    { month: '2026-11', incomeCents: 690000, spendingCents: 320000, netCents: 370000 },
    { month, incomeCents: 345000, spendingCents: 120000, netCents: 225000 },
  ],
  byCategory: [
    { categoryId: 1, spentCents: 90000, share: 0.75 },
    { categoryId: null, spentCents: 30000, share: 0.25 },
  ],
  compare: [
    { categoryId: 1, thisMonthCents: 90000, lastMonthCents: 70000, changeCents: 20000 },
    { categoryId: null, thisMonthCents: 30000, lastMonthCents: 40000, changeCents: -10000 },
  ],
  merchants: [
    { name: 'Countdown', spentCents: 60000, count: 7 },
    { name: 'Z Energy', spentCents: 20000, count: 2 },
  ],
  totals: {
    spentCents: 120000,
    lastMonthSpentCents: 110000,
    incomeCents: 345000,
    compareThroughDay: 3,
  },
});

const netWorth: NetWorth = {
  points: [
    {
      date: '2026-11-25',
      totalCents: 900000,
      assetsCents: 950000,
      liabilitiesCents: 50000,
      byAccount: {},
    },
    {
      date: '2026-12-02',
      totalCents: 1000000,
      assetsCents: 1030000,
      liabilitiesCents: 30000,
      byAccount: {},
    },
  ],
  accounts: [
    { id: 1, name: 'Everyday', balanceCents: 230000 },
    { id: 2, name: 'Visa', balanceCents: -30000 },
  ],
  currentCents: 1000000,
  changeCents: 100000,
};

describe('Reports page', () => {
  it('shows totals, categories, comparison and merchants', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /reports': ({ query }) => reports(query.get('month')!),
      'GET /networth': () => netWorth,
    });
    renderAt('/reports');

    expect(await screen.findByText(/\$100\.00 more than 1–3 \w{3}/)).toBeInTheDocument();
    expect(screen.getByText('Spent').nextSibling).toHaveTextContent('$1,200.00');

    const food = screen.getByRole('link', { name: /Food & drink/ });
    expect(food).toHaveTextContent('$900.00 75%');
    expect(food.getAttribute('href')).toMatch(
      /^\/transactions\?categoryId=1&from=\d{4}-\d{2}-01&to=/,
    );
    expect(screen.getByRole('link', { name: /Uncategorised/ })).toHaveAttribute(
      'href',
      expect.stringContaining('categoryId=none'),
    );

    const compare = screen
      .getByText('Compared with', { exact: false })
      .closest('[data-slot=card]')!;
    expect(within(compare as HTMLElement).getByText('▲ $200.00')).toBeInTheDocument();
    expect(within(compare as HTMLElement).getByText('▼ $100.00')).toBeInTheDocument();
    expect(screen.getByText('Countdown').closest('li')).toHaveTextContent('×7');

    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    await waitFor(() => expect(api.find('GET', '/reports').length).toBeGreaterThan(1));
    expect(screen.getByRole('button', { name: 'Back to this month' })).toBeInTheDocument();
  });

  it('every chart has a table view', async () => {
    mockApi({
      ...baseRoutes(),
      'GET /reports': ({ query }) => reports(query.get('month')!),
      'GET /networth': () => netWorth,
    });
    renderAt('/reports');
    const trend = (await screen.findByText('Income vs spending')).closest(
      '[data-slot=card]',
    ) as HTMLElement;
    fireEvent.click(within(trend).getByRole('button', { name: 'Table' }));
    expect(within(trend).getByRole('table')).toHaveTextContent(
      /\$6,900\.00.*\$3,200\.00.*\$3,700\.00/,
    );

    const nw = (await screen.findByText('Net worth')).closest('[data-slot=card]') as HTMLElement;
    expect(nw).toHaveTextContent('$10,000.00 · +$1,000.00 over 12 months');
    fireEvent.click(within(nw).getByRole('button', { name: 'Table' }));
    expect(within(nw).getByRole('table')).toHaveTextContent('$300.00');
    expect(within(nw).getByText('Visa').nextSibling).toHaveTextContent('-$300.00');
  });
});
