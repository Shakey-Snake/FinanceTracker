import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeRange, fromSignedRange, toSignedRange } from '@/lib/rule-range';
import { baseRoutes, mockApi, renderAt, rule } from '@/test/mock-api';

afterEach(() => vi.unstubAllGlobals());

describe('rule amount ranges', () => {
  it('maps money in/out ranges to signed cents and back', () => {
    expect(toSignedRange({ direction: 'out', from: '10', to: '50' })).toEqual({
      amountMinCents: -5000,
      amountMaxCents: -1000,
    });
    expect(toSignedRange({ direction: 'out', from: '', to: '' })).toEqual({
      amountMinCents: null,
      amountMaxCents: -1,
    });
    expect(toSignedRange({ direction: 'in', from: '', to: '99.5' })).toEqual({
      amountMinCents: 1,
      amountMaxCents: 9950,
    });
    expect(toSignedRange({ direction: '', from: '5', to: '' })).toEqual({
      amountMinCents: null,
      amountMaxCents: null,
    });

    expect(fromSignedRange(-5000, -1000)).toEqual({ direction: 'out', from: '10', to: '50' });
    expect(fromSignedRange(null, -1)).toEqual({ direction: 'out', from: '', to: '' });
    expect(fromSignedRange(1, 9950)).toEqual({ direction: 'in', from: '', to: '99.50' });
    expect(describeRange(-5000, -1000)).toBe('money out $10–$50');
    expect(describeRange(null, null)).toBeNull();
  });
});

describe('RulesPage', () => {
  it('lists rules in order as sentences', async () => {
    mockApi({
      ...baseRoutes(),
      'GET /rules': () => [
        rule({ id: 1, matchValue: 'countdown', matchCount: 12 }),
        rule({ id: 2, matchType: 'regex', matchValue: '^z ', categoryId: 3, amountMaxCents: -1 }),
      ],
    });
    renderAt('/rules');
    await screen.findByText(/12 transactions/);
    const items = within(screen.getByRole('main')).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(
      /Description contains “countdown” → Food & drink › Groceries/,
    );
    expect(items[0]).toHaveTextContent('12 transactions');
    expect(items[1]).toHaveTextContent(
      /matches regex “\^z ” · money out → Food & drink › Eating out/,
    );
  });

  it('reorders with the arrow buttons', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /rules': () => [rule({ id: 1 }), rule({ id: 2 })],
      'POST /rules/reorder': () => [],
    });
    renderAt('/rules');
    const down = await screen.findAllByRole('button', { name: 'Move down' });
    fireEvent.click(down[0]!);
    await waitFor(() => expect(api.find('POST', '/rules/reorder')).toHaveLength(1));
    expect(api.find('POST', '/rules/reorder')[0]!.body).toEqual({ ids: [2, 1] });
  });

  it('creates a rule with a live preview, then previews and applies it to existing data', async () => {
    let applied = false;
    const api = mockApi({
      ...baseRoutes(),
      'POST /rules/preview': () => ({
        matched: 2,
        manual: 1,
        alreadyInCategory: 0,
        sample: [
          {
            id: 9,
            postedOn: '2026-11-20',
            description: 'NEW WORLD',
            merchant: null,
            amountCents: -2500,
            categoryId: null,
            categorySource: null,
          },
        ],
      }),
      'POST /rules': ({ body }) => ({ status: 201, body: rule({ id: 5, ...(body as object) }) }),
      'POST /rules/apply': ({ body }) => {
        const dryRun = (body as { dryRun: boolean }).dryRun;
        if (!dryRun) applied = true;
        return {
          dryRun,
          examined: 10,
          changed: 1,
          changes: [
            {
              id: 9,
              postedOn: '2026-11-20',
              description: 'NEW WORLD',
              merchant: null,
              amountCents: -2500,
              categoryId: null,
              categorySource: null,
              toCategoryId: 2,
              toSource: 'rule',
              ruleId: 5,
            },
          ],
        };
      },
    });
    renderAt('/rules');

    fireEvent.click(await screen.findByRole('button', { name: 'New' }));
    const dialog = await screen.findByRole('dialog', { name: 'New rule' });
    expect(within(dialog).getByText(/enter text and a category/i)).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('Text'), { target: { value: 'new world' } });
    fireEvent.change(within(dialog).getByLabelText('Only for'), { target: { value: 'out' } });
    fireEvent.change(within(dialog).getByLabelText('Then categorise as'), {
      target: { value: '2' },
    });

    expect(await within(dialog).findByText('Matches 2 transactions')).toBeInTheDocument();
    expect(within(dialog).getByText(/1 set by you will be left alone/)).toBeInTheDocument();
    const preview = api.find('POST', '/rules/preview').at(-1)!;
    expect(preview.body).toMatchObject({
      matchValue: 'new world',
      categoryId: 2,
      amountMinCents: null,
      amountMaxCents: -1,
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Save rule' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: /preview changes/i }));

    const applyDialog = await screen.findByRole('dialog', { name: /apply rules/i });
    expect(
      await within(applyDialog).findByText('1 of 10 transactions would change:'),
    ).toBeInTheDocument();
    expect(within(applyDialog).getByText('Food & drink › Groceries')).toBeInTheDocument();
    expect(applied).toBe(false);

    fireEvent.click(within(applyDialog).getByRole('button', { name: 'Apply 1 changes' }));
    expect(
      await within(applyDialog).findByText(/1 transaction re-categorised/),
    ).toBeInTheDocument();
    expect(applied).toBe(true);
  });

  it('flags an invalid regex and blocks saving', async () => {
    mockApi(baseRoutes());
    renderAt('/rules');
    fireEvent.click(await screen.findByRole('button', { name: 'New' }));
    const dialog = await screen.findByRole('dialog', { name: 'New rule' });
    fireEvent.change(within(dialog).getByLabelText('Match'), { target: { value: 'regex' } });
    fireEvent.change(within(dialog).getByLabelText('Text'), { target: { value: '([' } });
    fireEvent.change(within(dialog).getByLabelText('Then categorise as'), {
      target: { value: '2' },
    });
    expect(within(dialog).getByLabelText('Text')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByRole('button', { name: 'Save rule' })).toBeDisabled();
  });
});
