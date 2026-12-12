import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { baseRoutes, emptyBudgetMonth, mockApi, renderAt, thisMonthNz } from '@/test/mock-api';

const plans = [
  { id: 1, name: 'Standard', isDefault: true, budgetCount: 3 },
  { id: 2, name: 'Christmas', isDefault: false, budgetCount: 4 },
];
const monthWith = (over: Record<string, unknown> = {}) => ({
  ...emptyBudgetMonth(thisMonthNz()),
  plans,
  allocatedCents: 250000,
  incomeReceivedCents: 120000,
  incomeStillDueCents: 200000,
  estimatedIncomeCents: 320000,
  ...over,
});

describe('Budgets: estimated income', () => {
  it('shows income for the month and what is left after budgets', async () => {
    mockApi({ ...baseRoutes(), 'GET /budgets': () => monthWith() });
    renderAt('/budgets');
    const card = (await screen.findByText('Estimated income')).closest('div')!;
    expect(card).toHaveTextContent('$3,200.00');
    expect(card).toHaveTextContent('$1,200.00 received · $2,000.00 still to come');
    expect(card).toHaveTextContent('Budgeted$2,500.00');
    expect(card).toHaveTextContent('Left after budgets$700.00');
  });

  it('says when budgets are more than the income', async () => {
    mockApi({
      ...baseRoutes(),
      'GET /budgets': () =>
        monthWith({ estimatedIncomeCents: 200000, incomeEstimateBasis: 'average' }),
    });
    renderAt('/budgets');
    expect(await screen.findByText('$500.00 short')).toBeInTheDocument();
    expect(screen.getByText(/average over the last 3 months/)).toBeInTheDocument();
  });
});

describe('Budgets: plans', () => {
  it('switches the plan this month uses', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /budgets': () => monthWith(),
      'PUT /budgets/plan-month': () => monthWith({ plan: plans[1], planChosen: true }),
    });
    renderAt('/budgets');
    fireEvent.change(await screen.findByLabelText('Budget plan'), { target: { value: '2' } });
    await waitFor(() => expect(api.find('PUT', '/budgets/plan-month')).toHaveLength(1));
    expect(api.find('PUT', '/budgets/plan-month')[0]!.body).toEqual({
      month: thisMonthNz(),
      planId: 2,
    });
  });

  it('creates a plan from a copy and uses it for this month', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /budgets': () => monthWith(),
      'POST /budgets/plans': () => ({
        status: 201,
        body: { id: 3, name: 'Saving hard', isDefault: false, budgetCount: 3 },
      }),
      'PUT /budgets/plan-month': () => monthWith(),
    });
    renderAt('/budgets');
    fireEvent.click(await screen.findByRole('button', { name: 'Manage plans' }));
    const dialog = await screen.findByRole('dialog', { name: 'Budget plans' });
    // The default can't be deleted; others can.
    expect(within(dialog).getAllByRole('button', { name: 'Delete' })).toHaveLength(1);

    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Saving hard' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create plan' }));
    await waitFor(() => expect(api.find('PUT', '/budgets/plan-month')).toHaveLength(1));
    expect(api.find('POST', '/budgets/plans')[0]!.body).toEqual({
      name: 'Saving hard',
      copyFromPlanId: 1,
    });
    expect(api.find('PUT', '/budgets/plan-month')[0]!.body).toEqual({
      month: thisMonthNz(),
      planId: 3,
    });
  });
});
