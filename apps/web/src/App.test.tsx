import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { baseRoutes, mockApi, renderAt } from './test/mock-api';

const entry = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  startedAt: '2026-12-02T01:00:00.000Z',
  finishedAt: '2026-12-02T01:00:05.000Z',
  status: 'success',
  trigger: 'manual',
  kind: 'backfill',
  accounts: 1,
  added: 42,
  updated: 0,
  removed: 0,
  pending: 2,
  refreshRequested: false,
  errorCode: null,
  error: null,
  ...overrides,
});

const statusBody = (overrides: Record<string, unknown> = {}) => ({
  configured: true,
  running: false,
  needsReconnect: false,
  schedule: '15 */2 * * *',
  lastSuccessAt: null,
  recent: [],
  ...overrides,
});

const accountBody = {
  id: 1,
  name: 'Everyday',
  institution: 'ASB',
  type: 'CHECKING',
  formattedAccount: '12-3456-0000000-00',
  status: 'ACTIVE',
  currency: 'NZD',
  balanceCents: 123456,
  availableCents: 120000,
  lastSyncedAt: '2026-12-02T01:00:05.000Z',
  akahuRefreshedAt: null,
  isHidden: false,
  transactionCount: 42,
};

afterEach(() => vi.unstubAllGlobals());

describe('Home', () => {
  it('shows server health from the API', async () => {
    mockApi(baseRoutes());
    renderAt('/');
    expect(
      await screen.findByText(/Server ok · database ok · Akahu configured/),
    ).toBeInTheDocument();
  });

  it('shows an error when the server is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    renderAt('/');
    expect(await screen.findByText(/can’t reach the server/i)).toBeInTheDocument();
  });

  it('lists accounts with balances and net position', async () => {
    mockApi({ ...baseRoutes(), 'GET /accounts': () => [accountBody] });
    renderAt('/');
    expect(await screen.findByText('Everyday')).toBeInTheDocument();
    expect(screen.getByText('ASB · 42 transactions')).toBeInTheDocument();
    expect(screen.getByText(/Net position \$1,234\.56/)).toBeInTheDocument();
  });

  it('runs a sync when "Sync now" is pressed and shows the result', async () => {
    let synced = false;
    const api = mockApi({
      ...baseRoutes(),
      'GET /sync/status': () =>
        statusBody(synced ? { recent: [entry()], lastSuccessAt: entry().finishedAt } : {}),
      'GET /accounts': () => (synced ? [accountBody] : []),
      'POST /sync': () => {
        synced = true;
        return entry();
      },
    });
    renderAt('/');

    const button = await screen.findByRole('button', { name: /sync now/i });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(
      await screen.findByText(/Backfill .*: 42 new, 0 updated, 0 removed, 2 pending/),
    ).toBeInTheDocument();
    expect(await screen.findByText('Everyday')).toBeInTheDocument();
    expect(api.find('POST', '/sync')).toHaveLength(1);
  });

  it('shows a reconnect banner after an Akahu auth failure', async () => {
    mockApi({
      ...baseRoutes(),
      'GET /sync/status': () =>
        statusBody({
          needsReconnect: true,
          recent: [entry({ status: 'error', errorCode: 'AKAHU_AUTH', error: 'Unauthorized' })],
        }),
    });
    renderAt('/');
    expect(await screen.findByRole('alert')).toHaveTextContent(/reconnect asb/i);
  });

  it('disables sync when Akahu is not configured', async () => {
    mockApi({
      ...baseRoutes(),
      'GET /sync/status': () => statusBody({ configured: false, schedule: null }),
    });
    renderAt('/');
    expect(await screen.findByText(/connect your akahu account in/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sync now/i })).toBeDisabled();
  });
});

describe('navigation', () => {
  it('has a bottom nav that switches pages', async () => {
    mockApi(baseRoutes());
    renderAt('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(nav).toHaveTextContent(/Home.*Transactions.*Plan.*Reports.*Manage/);

    fireEvent.click(within(nav).getByRole('link', { name: 'Manage' }));
    expect(await screen.findByRole('heading', { name: 'Categories' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Manage' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // Rules sits in the same Manage section, so the tab stays highlighted there.
    fireEvent.click(screen.getByRole('link', { name: 'Rules' }));
    expect(await screen.findByRole('heading', { name: 'Rules' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Manage' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});
