import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { baseRoutes, mockApi, renderAt, transactionsFixture } from '@/test/mock-api';

afterEach(() => vi.unstubAllGlobals());

describe('TransactionsPage', () => {
  it('lists transactions grouped by day with categories and totals', async () => {
    mockApi(baseRoutes());
    renderAt('/transactions');

    expect(await screen.findByText('Countdown')).toBeInTheDocument();
    expect(screen.getByText(/3 transactions · net \+\$3,142\.80/)).toBeInTheDocument();
    const today = screen.getByRole('region', { name: 'Today' });
    expect(within(today).getByText('Groceries')).toBeInTheDocument();
    expect(within(today).getByText('Uncategorised')).toBeInTheDocument();
    expect(screen.getByText('+$3,200.00')).toBeInTheDocument();
    expect(screen.getByText('−$45.20')).toBeInTheDocument();
  });

  it('sends the search text and URL filters to the API', async () => {
    const api = mockApi(baseRoutes());
    renderAt('/transactions?categoryId=none&direction=out&minAbs=10');
    await screen.findByText('Countdown');

    const first = api.find('GET', '/transactions')[0]!;
    expect(first.query.get('categoryId')).toBe('none');
    expect(first.query.get('direction')).toBe('out');
    expect(first.query.get('minAbsCents')).toBe('1000');
    // Active filters show as removable chips.
    expect(
      screen.getByRole('button', { name: /remove filter uncategorised/i }),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox', { name: /search/i }), {
      target: { value: 'countdown' },
    });
    await waitFor(() =>
      expect(api.find('GET', '/transactions').some((c) => c.query.get('q') === 'countdown')).toBe(
        true,
      ),
    );
  });

  it('edits a transaction category manually', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'PATCH /transactions/2': ({ body }) => ({
        ...transactionsFixture[1],
        ...(body as object),
        categorySource: 'manual',
      }),
    });
    renderAt('/transactions');

    fireEvent.click(await screen.findByText('Z ENERGY NEWMARKET'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Category'), { target: { value: '3' } });
    fireEvent.change(within(dialog).getByLabelText('Notes'), { target: { value: 'road trip' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.find('PATCH', '/transactions/2')).toHaveLength(1));
    expect(api.find('PATCH', '/transactions/2')[0]!.body).toEqual({
      categoryId: 3,
      notes: 'road trip',
    });
  });

  it('“Automatic” on a manual transaction releases it back to rules', async () => {
    const manual = { ...transactionsFixture[0]!, categorySource: 'manual' as const };
    const api = mockApi({
      ...baseRoutes(),
      'GET /transactions': () => ({ items: [manual], nextCursor: null, total: 1, sumCents: -4520 }),
      'PATCH /transactions/1': () => manual,
    });
    renderAt('/transactions');

    fireEvent.click(await screen.findByText('Countdown'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Category')).toHaveValue('2');
    fireEvent.change(within(dialog).getByLabelText('Category'), { target: { value: 'auto' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.find('PATCH', '/transactions/1')).toHaveLength(1));
    expect(api.find('PATCH', '/transactions/1')[0]!.body).toEqual({ categoryId: null });
  });

  it('bulk-edits selected transactions', async () => {
    const api = mockApi({ ...baseRoutes(), 'POST /transactions/bulk': () => ({ updated: 2 }) });
    renderAt('/transactions');
    await screen.findByText('Countdown');

    fireEvent.click(screen.getByRole('button', { name: /select/i }));
    fireEvent.click(screen.getByText('Countdown'));
    fireEvent.click(screen.getByText('Z ENERGY NEWMARKET'));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit 2' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Category'), { target: { value: '3' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2' }));

    await waitFor(() => expect(api.find('POST', '/transactions/bulk')).toHaveLength(1));
    expect(api.find('POST', '/transactions/bulk')[0]!.body).toEqual({ ids: [1, 2], categoryId: 3 });
  });

  it('“Create rule…” opens the rule editor prefilled from the transaction', async () => {
    mockApi({
      ...baseRoutes(),
      'POST /rules/preview': () => ({ matched: 1, manual: 0, alreadyInCategory: 1, sample: [] }),
    });
    renderAt('/transactions');

    fireEvent.click(await screen.findByText('Countdown'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /create rule/i }));

    const ruleDialog = await screen.findByRole('dialog', { name: 'New rule' });
    expect(within(ruleDialog).getByLabelText('If')).toHaveValue('merchant');
    expect(within(ruleDialog).getByLabelText('Text')).toHaveValue('Countdown');
    expect(within(ruleDialog).getByLabelText('Only for')).toHaveValue('out');
    expect(within(ruleDialog).getByLabelText('Then categorise as')).toHaveValue('2');
  });

  it('loads more pages', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /transactions': ({ query }) =>
        query.get('cursor')
          ? { items: [transactionsFixture[2]], nextCursor: null, total: null, sumCents: null }
          : { items: transactionsFixture.slice(0, 2), nextCursor: 'abc', total: 3, sumCents: 0 },
    });
    renderAt('/transactions');
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('ACME LTD SALARY')).toBeInTheDocument();
    expect(api.find('GET', '/transactions').at(-1)!.query.get('cursor')).toBe('abc');
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });
});
