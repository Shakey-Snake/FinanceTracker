import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { baseRoutes, mockApi, renderAt } from '@/test/mock-api';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const signedOut = {
  authenticated: false,
  pinSet: true,
  lockedUntil: null,
  users: ['Me', 'Sam'],
  user: null,
};
const signedInAs = (name: string) => ({
  ...signedOut,
  authenticated: true,
  user: { name },
});

describe('signing in when more than one person uses the app', () => {
  it('asks who you are, then sends the name with the PIN', async () => {
    let who: string | null = null;
    const api = mockApi({
      ...baseRoutes(),
      'GET /auth/status': () => (who ? signedInAs(who) : signedOut),
      'POST /auth/login': ({ body }) => {
        who = (body as { name: string }).name;
        return { ok: true };
      },
    });
    renderAt('/');
    expect(await screen.findByText('Who’s signing in?')).toBeInTheDocument();
    const input = screen.getByLabelText('Enter your PIN');
    expect(input).toBeDisabled(); // choose a name first

    fireEvent.click(screen.getByRole('button', { name: 'Sam' }));
    expect(screen.getByRole('button', { name: 'Sam' })).toHaveAttribute('aria-pressed', 'true');
    const pin = screen.getByLabelText('Enter Sam’s PIN');
    fireEvent.change(pin, { target: { value: '135791' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));

    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(api.find('POST', '/auth/login')[0]!.body).toEqual({ name: 'Sam', pin: '135791' });
    expect(localStorage.getItem('finance-tracker.user')).toBe('Sam');
  });

  it('starts on the name last used on this device', async () => {
    localStorage.setItem('finance-tracker.user', 'Sam');
    mockApi({ ...baseRoutes(), 'GET /auth/status': () => signedOut });
    renderAt('/');
    expect(await screen.findByLabelText('Enter Sam’s PIN')).toBeEnabled();
  });

  it('keeps the single-person screen when only one person is set up', async () => {
    mockApi({
      ...baseRoutes(),
      'GET /auth/status': () => ({ ...signedOut, users: ['Me'] }),
    });
    renderAt('/');
    expect(await screen.findByLabelText('Enter your PIN')).toBeEnabled();
    expect(screen.queryByText('Who’s signing in?')).not.toBeInTheDocument();
  });
});

describe('Account settings', () => {
  it('shows who is signed in and connects their own Akahu account', async () => {
    let connected = false;
    const api = mockApi({
      ...baseRoutes(),
      'GET /auth/status': () => signedInAs('Sam'),
      'GET /account': () => ({
        name: 'Sam',
        akahu: { connected, source: connected ? 'saved' : null },
      }),
      'PUT /account/akahu': ({ body }) => {
        if ((body as { appToken: string }).appToken !== 'app_token_good') {
          return {
            status: 400,
            body: { error: 'Akahu didn’t accept these tokens.', code: 'AKAHU_AUTH' },
          };
        }
        connected = true;
        return { name: 'Sam', akahu: { connected: true, source: 'saved' } };
      },
      'POST /sync': () => ({ status: 'success' }),
    });
    renderAt('/settings');
    expect(await screen.findByText('Sam')).toBeInTheDocument();
    expect(screen.getByText(/Not connected/)).toBeInTheDocument();

    const app = screen.getByLabelText('App ID Token');
    const user = screen.getByLabelText('User Access Token');
    fireEvent.change(app, { target: { value: 'app_token_bad' } });
    fireEvent.change(user, { target: { value: 'user_token_xyz' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('didn’t accept');

    fireEvent.change(app, { target: { value: 'app_token_good' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('Connected with your own Akahu tokens.')).toBeInTheDocument();
    expect(api.find('PUT', '/account/akahu').at(-1)!.body).toEqual({
      appToken: 'app_token_good',
      userToken: 'user_token_xyz',
    });
    // The first sync starts straight away.
    await waitFor(() => expect(api.find('POST', '/sync')).toHaveLength(1));
    expect(screen.queryByLabelText('App ID Token')).not.toBeInTheDocument();
  });

  it('signs out from Settings', async () => {
    let authed = true;
    const api = mockApi({
      ...baseRoutes(),
      'GET /auth/status': () => (authed ? signedInAs('Me') : signedOut),
      'GET /account': () => ({ name: 'Me', akahu: { connected: true, source: 'env' } }),
      'POST /auth/logout': () => {
        authed = false;
        return { ok: true };
      },
    });
    renderAt('/settings');
    expect(
      await screen.findByText('Connected with the Akahu tokens in the server’s .env file.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Who’s signing in?')).toBeInTheDocument();
    expect(api.find('POST', '/auth/logout')).toHaveLength(1);
  });

  it('is hidden when the server has sign-in turned off', async () => {
    mockApi(baseRoutes()); // no /account route: 404
    renderAt('/settings');
    expect(await screen.findByText('Appearance')).toBeInTheDocument();
    expect(screen.queryByText('Account')).not.toBeInTheDocument();
  });
});
