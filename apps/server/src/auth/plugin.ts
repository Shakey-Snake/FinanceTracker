import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import { CSRF_HEADER, CSRF_VALUE, loginSchema, type AuthStatus } from '@finance/shared';
import { parse } from '../lib/http';
import {
  attemptLogin,
  createSession,
  destroySession,
  isPinSet,
  lockedUntil,
  SESSION_COOKIE,
  SESSION_IDLE_MS,
  validateSession,
} from './auth';

/** API paths reachable without a session. */
const PUBLIC_PATHS = new Set([
  '/api/health',
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/logout',
]);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function pathOf(req: FastifyRequest): string {
  return req.url.split('?')[0]!;
}

/**
 * CSRF: every state-changing API call must carry a custom header. Browsers can't add custom
 * headers cross-origin without a CORS preflight, which this server never approves. When an
 * Origin header is present it must also match the host we're served from.
 */
function csrfOk(req: FastifyRequest): boolean {
  if (req.headers[CSRF_HEADER] !== CSRF_VALUE) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function sessionToken(req: FastifyRequest): string | undefined {
  return req.cookies[SESSION_COOKIE];
}

function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    // Secure whenever we're reached over HTTPS (e.g. via `tailscale serve`).
    secure: req.protocol === 'https',
    maxAge: Math.floor(SESSION_IDLE_MS / 1000),
  });
}

export async function registerAuth(app: FastifyInstance, opts: { requireAuth: boolean }) {
  await app.register(fastifyCookie);
  const db = () => app.dbHandle.db;
  const secret = app.config.sessionSecret;

  const isAuthenticated = (req: FastifyRequest) => {
    if (!opts.requireAuth) return true;
    const token = sessionToken(req);
    return !!token && validateSession(db(), secret, token);
  };

  app.addHook('onRequest', async (req, reply) => {
    const path = pathOf(req);
    if (!path.startsWith('/api/') || !opts.requireAuth) return;

    if (!SAFE_METHODS.has(req.method) && !csrfOk(req)) {
      return reply.code(403).send({ error: 'Missing or invalid CSRF header', code: 'CSRF' });
    }
    if (PUBLIC_PATHS.has(path)) return;
    if (!isAuthenticated(req)) {
      return reply.code(401).send({ error: 'Not signed in', code: 'UNAUTHENTICATED' });
    }
  });

  app.get('/api/auth/status', async (req): Promise<AuthStatus> => ({
    authenticated: isAuthenticated(req),
    pinSet: !opts.requireAuth || isPinSet(db()),
    lockedUntil: lockedUntil(db()),
  }));

  app.post('/api/auth/login', async (req, reply) => {
    const { pin } = parse(loginSchema, req.body);
    const result = await attemptLogin(db(), pin);
    if (!result.ok) {
      const status = result.reason === 'LOCKED' ? 429 : result.reason === 'NO_PIN' ? 409 : 401;
      const error =
        result.reason === 'NO_PIN'
          ? 'No PIN has been set. Run `npm run set-pin` on the server.'
          : result.reason === 'LOCKED'
            ? 'Too many wrong attempts. Try again later.'
            : 'Wrong PIN';
      req.log.warn({ reason: result.reason }, 'login failed');
      return reply
        .code(status)
        .send({ error, code: result.reason, lockedUntil: result.lockedUntil });
    }
    const token = createSession(db(), secret, req.headers['user-agent']);
    setSessionCookie(req, reply, token);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = sessionToken(req);
    if (token) destroySession(db(), secret, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
}
