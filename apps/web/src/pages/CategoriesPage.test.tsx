import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { baseRoutes, categoriesFixture, mockApi, renderAt } from '@/test/mock-api';

afterEach(() => vi.unstubAllGlobals());

describe('CategoriesPage', () => {
  it('groups categories by type with sub-categories under their parent', async () => {
    mockApi(baseRoutes());
    renderAt('/categories');
    const expenses = await screen.findByRole('region', { name: 'Expenses' });
    expect(within(expenses).getByText('Food & drink')).toBeInTheDocument();
    expect(within(expenses).getByText('Groceries')).toBeInTheDocument();
    const income = screen.getByRole('region', { name: 'Income' });
    expect(within(income).getByText('Salary & wages')).toBeInTheDocument();
  });

  it('adds a sub-category under a parent', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'POST /categories': ({ body }) => ({
        status: 201,
        body: { ...categoriesFixture[1], id: 50, ...(body as object) },
      }),
    });
    renderAt('/categories');
    fireEvent.click(await screen.findByRole('button', { name: 'Add to Food & drink' }));
    const dialog = await screen.findByRole('dialog', { name: 'New category' });
    expect(within(dialog).getByLabelText('Parent')).toHaveValue('1');
    expect(within(dialog).getByLabelText('Type')).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Bakery' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.find('POST', '/categories')).toHaveLength(1));
    expect(api.find('POST', '/categories')[0]!.body).toMatchObject({
      name: 'Bakery',
      parentId: 1,
      type: 'expense',
    });
  });

  it('merges a category after a confirm step', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'POST /categories/3/merge': () => categoriesFixture[1],
    });
    renderAt('/categories');
    fireEvent.click(await screen.findByText('Eating out'));
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });

    fireEvent.change(within(dialog).getByLabelText('Merge target'), { target: { value: '2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));
    expect(api.find('POST', '/categories/3/merge')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.find('POST', '/categories/3/merge')).toHaveLength(1));
    expect(api.find('POST', '/categories/3/merge')[0]!.body).toEqual({ targetId: 2 });
  });

  it('does not allow deleting a parent with sub-categories', async () => {
    mockApi(baseRoutes());
    renderAt('/categories');
    fireEvent.click(await screen.findByText('Food & drink'));
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeDisabled();
  });
});
