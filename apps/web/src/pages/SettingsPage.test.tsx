import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { urlBase64ToUint8Array } from '@/lib/push';
import { baseRoutes, mockApi, renderAt } from '@/test/mock-api';

const pushConfig = (over: Record<string, unknown> = {}) => ({
  publicKey:
    'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
  prefs: { largeTransactionCents: 20000, budgetAlerts: true, lowBalance: true, showDetails: true },
  devices: 0,
  ...over,
});

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove('dark');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('theme', () => {
  it('switches to dark and back, remembering the choice on this device', async () => {
    mockApi({ ...baseRoutes(), 'GET /push': () => pushConfig() });
    renderAt('/settings');
    const dark = await screen.findByRole('radio', { name: 'Dark' });
    expect(screen.getByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(dark);
    expect(dark).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement).toHaveClass('dark');
    expect(localStorage.getItem('finance-tracker.theme')).toBe('dark');

    fireEvent.click(screen.getByRole('radio', { name: 'Light' }));
    expect(document.documentElement).not.toHaveClass('dark');

    fireEvent.click(screen.getByRole('radio', { name: 'System' }));
    expect(localStorage.getItem('finance-tracker.theme')).toBeNull();
  });
});

describe('notifications', () => {
  it('explains when the page is not on HTTPS', async () => {
    vi.stubGlobal('isSecureContext', false);
    mockApi({ ...baseRoutes(), 'GET /push': () => pushConfig() });
    renderAt('/settings');
    expect(await screen.findByText(/need a secure \(HTTPS\) address/)).toBeInTheDocument();
  });

  it('saves preferences as you change them', async () => {
    const api = mockApi({
      ...baseRoutes(),
      'GET /push': () => pushConfig(),
      'PUT /push/prefs': ({ body }) => body,
    });
    renderAt('/settings');
    fireEvent.click(await screen.findByLabelText(/Show amounts and merchants/));
    await waitFor(() => expect(api.find('PUT', '/push/prefs')).toHaveLength(1));
    expect(api.find('PUT', '/push/prefs')[0]!.body).toMatchObject({
      showDetails: false,
      largeTransactionCents: 20000,
    });

    fireEvent.change(screen.getByLabelText('Over $'), { target: { value: '350' } });
    fireEvent.blur(screen.getByLabelText('Over $'));
    await waitFor(() => expect(api.find('PUT', '/push/prefs')).toHaveLength(2));
    expect(api.find('PUT', '/push/prefs')[1]!.body).toMatchObject({ largeTransactionCents: 35000 });

    fireEvent.click(screen.getByLabelText('Large purchases'));
    await waitFor(() => expect(api.find('PUT', '/push/prefs')).toHaveLength(3));
    expect(api.find('PUT', '/push/prefs')[2]!.body).toMatchObject({ largeTransactionCents: null });
  });

  it('subscribes this device when you turn notifications on', async () => {
    // Simulate a browser with push support.
    const subscription = {
      endpoint: 'https://push.example.com/abc',
      toJSON: () => ({
        endpoint: 'https://push.example.com/abc',
        keys: { p256dh: 'pk', auth: 'au' },
      }),
    };
    const subscribe = vi.fn().mockResolvedValue(subscription);
    const reg = { pushManager: { getSubscription: vi.fn().mockResolvedValue(null), subscribe } };
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('PushManager', function PushManager() {});
    vi.stubGlobal('Notification', {
      permission: 'default',
      requestPermission: vi.fn().mockResolvedValue('granted'),
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue(reg),
        register: vi.fn(),
        ready: Promise.resolve(reg),
      },
    });

    const api = mockApi({
      ...baseRoutes(),
      'GET /push': () => pushConfig(),
      'POST /push/subscribe': () => ({ status: 201, body: { devices: 1 } }),
    });
    renderAt('/settings');
    const on = await screen.findByRole('button', { name: 'Turn on for this device' });
    await waitFor(() => expect(on).toBeEnabled());
    fireEvent.click(on);

    expect(await screen.findByText('On for this device')).toBeInTheDocument();
    expect(subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }));
    expect(api.find('POST', '/push/subscribe')[0]!.body).toEqual({
      endpoint: 'https://push.example.com/abc',
      keys: { p256dh: 'pk', auth: 'au' },
    });
    // Clean up the stub.
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  });

  it('decodes VAPID keys', () => {
    const bytes = urlBase64ToUint8Array(pushConfig().publicKey);
    expect(bytes.length).toBe(65); // uncompressed P-256 public key
    expect(bytes[0]).toBe(4);
  });
});

describe('navigation', () => {
  it('Settings sits under Manage', async () => {
    mockApi({ ...baseRoutes(), 'GET /push': () => pushConfig() });
    renderAt('/settings');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(nav.querySelector('a[aria-current="page"]')).toHaveTextContent('Manage');
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  });
});
