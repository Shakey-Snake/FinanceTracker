import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { baseRoutes, mockApi, renderAt, tagsFixture, transactionsFixture } from '@/test/mock-api';

afterEach(() => vi.unstubAllGlobals());

const withTaggedTxn = () => ({
  ...baseRoutes(),
  'GET /transactions': () => ({
    items: [{ ...transactionsFixture[0]!, tagIds: [1] }, transactionsFixture[1]],
    nextCursor: null,
    total: 2,
    sumCents: -5720,
  }),
});

describe('tags on transactions', () => {
  it('shows tag chips on tagged rows', async () => {
    mockApi(withTaggedTxn());
    renderAt('/transactions');
    const row = (await screen.findByText('Countdown')).closest('li')!;
    expect(within(row).getByText('Holiday')).toBeInTheDocument();
    const other = screen.getByText('Z ENERGY NEWMARKET').closest('li')!;
    expect(within(other).queryByText('Holiday')).not.toBeInTheDocument();
  });

  it('toggles tags in the edit sheet and saves the new set', async () => {
    const api = mockApi({
      ...withTaggedTxn(),
      'PATCH /transactions/1': ({ body }) => ({ ...transactionsFixture[0], ...(body as object) }),
    });
    renderAt('/transactions');
    fireEvent.click(await screen.findByText('Countdown'));
    const dialog = await screen.findByRole('dialog');
    const holiday = within(dialog).getByRole('button', { name: 'Holiday' });
    const work = within(dialog).getByRole('button', { name: 'Work' });
    expect(holiday).toHaveAttribute('aria-pressed', 'true');
    expect(work).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(holiday);
    fireEvent.click(work);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('PATCH', '/transactions/1')).toHaveLength(1));
    expect(api.find('PATCH', '/transactions/1')[0]!.body).toEqual({ tagIds: [2] });
  });

  it('does not send tags when they are unchanged', async () => {
    const api = mockApi({
      ...withTaggedTxn(),
      'PATCH /transactions/1': () => transactionsFixture[0],
    });
    renderAt('/transactions');
    fireEvent.click(await screen.findByText('Countdown'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Notes'), { target: { value: 'weekly shop' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('PATCH', '/transactions/1')).toHaveLength(1));
    expect(api.find('PATCH', '/transactions/1')[0]!.body).toEqual({ notes: 'weekly shop' });
  });

  it('creates a new tag inline and selects it', async () => {
    const created = { id: 7, name: 'Tax deductible', colour: '#64748b', transactionCount: 0 };
    const api = mockApi({
      ...withTaggedTxn(),
      'POST /tags': () => ({ status: 201, body: created }),
      'PATCH /transactions/2': ({ body }) => ({ ...transactionsFixture[1], ...(body as object) }),
    });
    renderAt('/transactions');
    fireEvent.click(await screen.findByText('Z ENERGY NEWMARKET'));
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText('New tag name'), {
      target: { value: 'Tax deductible' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add tag' }));
    await waitFor(() => expect(api.find('POST', '/tags')).toHaveLength(1));
    expect(api.find('POST', '/tags')[0]!.body).toEqual({ name: 'Tax deductible' });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('PATCH', '/transactions/2')).toHaveLength(1));
    expect(api.find('PATCH', '/transactions/2')[0]!.body).toEqual({ tagIds: [7] });
  });

  it('typing an existing tag name selects it instead of creating a duplicate', async () => {
    const api = mockApi(withTaggedTxn());
    renderAt('/transactions');
    fireEvent.click(await screen.findByText('Z ENERGY NEWMARKET'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('New tag name'), {
      target: { value: 'work' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add tag' }));
    expect(within(dialog).getByRole('button', { name: 'Work' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(api.find('POST', '/tags')).toHaveLength(0);
  });

  it('filters by tag from the URL and shows a chip', async () => {
    const api = mockApi(baseRoutes());
    renderAt('/transactions?tagId=1');
    await screen.findByText('Countdown');
    expect(api.find('GET', '/transactions')[0]!.query.get('tagId')).toBe('1');
    expect(
      await screen.findByRole('button', { name: /remove filter tag: holiday/i }),
    ).toBeInTheDocument();
  });

  it('bulk adds a tag to the selection', async () => {
    const api = mockApi({ ...baseRoutes(), 'POST /transactions/bulk': () => ({ updated: 2 }) });
    renderAt('/transactions');
    await screen.findByText('Countdown');
    fireEvent.click(screen.getByRole('button', { name: /select/i }));
    fireEvent.click(screen.getByText('Countdown'));
    fireEvent.click(screen.getByText('Z ENERGY NEWMARKET'));
    fireEvent.click(screen.getByRole('button', { name: 'Edit 2' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Add tag'), { target: { value: '1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply to 2' }));
    await waitFor(() => expect(api.find('POST', '/transactions/bulk')).toHaveLength(1));
    expect(api.find('POST', '/transactions/bulk')[0]!.body).toEqual({
      ids: [1, 2],
      addTagIds: [1],
    });
  });
});

describe('Tags section on the Categories page', () => {
  it('lists tags with counts and renames one', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'PATCH /tags/1': ({ body }) => ({ ...tagsFixture[0], ...(body as object) }),
    });
    renderAt('/categories');
    const section = await screen.findByRole('region', { name: 'Tags' });
    fireEvent.click(await within(section).findByText('Holiday'));

    const dialog = await screen.findByRole('dialog', { name: 'Edit tag' });
    expect(within(dialog).getByRole('link', { name: 'View 1 transactions' })).toHaveAttribute(
      'href',
      '/transactions?tagId=1',
    );
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'Queenstown 2026' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Colour #16a34a' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('PATCH', '/tags/1')).toHaveLength(1));
    expect(api.find('PATCH', '/tags/1')[0]!.body).toEqual({
      name: 'Queenstown 2026',
      colour: '#16a34a',
    });
  });

  it('deletes a tag after confirming', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'DELETE /tags/2': () => ({ status: 204, body: undefined }),
    });
    renderAt('/categories');
    const section = await screen.findByRole('region', { name: 'Tags' });
    fireEvent.click(await within(section).findByText('Work'));
    const dialog = await screen.findByRole('dialog', { name: 'Edit tag' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(api.find('DELETE', '/tags/2')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(api.find('DELETE', '/tags/2')).toHaveLength(1));
  });
});
