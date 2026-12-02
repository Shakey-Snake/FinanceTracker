import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
}

const health = {
  status: 'ok',
  version: '0.1.0',
  uptimeSeconds: 12,
  database: 'ok',
  akahuConfigured: true,
  time: '2026-12-02T01:00:00.000Z',
};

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

type Routes = Record<string, () => { status?: number; body: unknown }>;

function mockApi(routes: Routes) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    const handler = routes[key];
    if (!handler) return new Response('{}', { status: 404 });
    const { status = 200, body } = handler();
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('App', () => {
  it('shows server health from the API', async () => {
    mockApi({
      'GET /api/health': () => ({ body: health }),
      'GET /api/sync/status': () => ({ body: statusBody() }),
      'GET /api/accounts': () => ({ body: [] }),
    });
    renderApp();
    expect(await screen.findByText('configured')).toBeInTheDocument();
    expect(screen.getAllByText('ok')).toHaveLength(2);
  });

  it('shows an error when the server is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    renderApp();
    expect(await screen.findByText(/can’t reach the server/i)).toBeInTheDocument();
  });

  it('lists accounts with balances and net position', async () => {
    mockApi({
      'GET /api/health': () => ({ body: health }),
      'GET /api/sync/status': () => ({ body: statusBody() }),
      'GET /api/accounts': () => ({ body: [accountBody] }),
    });
    renderApp();
    expect(await screen.findByText('Everyday')).toBeInTheDocument();
    expect(screen.getByText('ASB · 42 transactions')).toBeInTheDocument();
    expect(screen.getByText(/Net position \$1,234\.56/)).toBeInTheDocument();
  });

  it('runs a sync when "Sync now" is pressed and shows the result', async () => {
    let synced = false;
    const fetchMock = mockApi({
      'GET /api/health': () => ({ body: health }),
      'GET /api/sync/status': () => ({
        body: statusBody(synced ? { recent: [entry()], lastSuccessAt: entry().finishedAt } : {}),
      }),
      'GET /api/accounts': () => ({ body: synced ? [accountBody] : [] }),
      'POST /api/sync': () => {
        synced = true;
        return { body: entry() };
      },
    });
    renderApp();

    const button = await screen.findByRole('button', { name: /sync now/i });
    await waitFor(() => expect(button).toBeEnabled()); // enabled once status has loaded
    fireEvent.click(button);
    expect(
      await screen.findByText(/Backfill .*: 42 new, 0 updated, 0 removed, 2 pending/),
    ).toBeInTheDocument();
    expect(await screen.findByText('Everyday')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sync',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('shows a reconnect banner after an Akahu auth failure', async () => {
    mockApi({
      'GET /api/health': () => ({ body: health }),
      'GET /api/sync/status': () => ({
        body: statusBody({
          needsReconnect: true,
          recent: [entry({ status: 'error', errorCode: 'AKAHU_AUTH', error: 'Unauthorized' })],
        }),
      }),
      'GET /api/accounts': () => ({ body: [] }),
    });
    renderApp();
    expect(await screen.findByRole('alert')).toHaveTextContent(/reconnect asb/i);
  });

  it('disables sync when Akahu is not configured', async () => {
    mockApi({
      'GET /api/health': () => ({ body: { ...health, akahuConfigured: false } }),
      'GET /api/sync/status': () => ({ body: statusBody({ configured: false, schedule: null }) }),
      'GET /api/accounts': () => ({ body: [] }),
    });
    renderApp();
    expect(await screen.findByText(/add your akahu tokens/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sync now/i })).toBeDisabled();
  });
});
