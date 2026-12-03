import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import {
  akahuTokensSchema,
  CSRF_HEADER,
  CSRF_VALUE,
  loginSchema,
  type AccountInfo,
  type AuthStatus,
} from '@finance/shared';
import { AkahuAuthError, AkahuError } from '../akahu/client';
import { parse } from '../lib/http';
import type { Registry } from '../users/registry';
import type { Workspaces } from '../users/workspaces';
import { SESSION_COOKIE, SESSION_IDLE_MS } from './auth';

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in person, or null. */
    userId: number | null;
  }
}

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

const LOGIN_ERRORS = {
  NO_PIN: [409, 'No one has been set up yet. Run `npm run set-pin` on the server.'],
  LOCKED: [429, 'Too many wrong attempts. Try again later.'],
  WRONG_PIN: [401, 'Wrong PIN'],
  NAME_REQUIRED: [400, 'Choose who you are first.'],
} as const;

export async function registerAuth(app: FastifyInstance, opts: { requireAuth: boolean }) {
  await app.register(fastifyCookie);
  app.decorateRequest('userId', null);

  const registry = app.registry;
  const workspaces = app.workspaces;
  if (!opts.requireAuth || !registry) {
    // Sign-in turned off (tests): everything runs on the one database at DB_PATH.
    app.get('/api/auth/status', async (): Promise<AuthStatus> => ({
      authenticated: true,
      pinSet: true,
      lockedUntil: null,
      users: [],
      user: null,
    }));
    return;
  }

  app.addHook('onRequest', async (req, reply) => {
    const path = pathOf(req);
    if (!path.startsWith('/api/')) return;

    if (!SAFE_METHODS.has(req.method) && !csrfOk(req)) {
      return reply.code(403).send({ error: 'Missing or invalid CSRF header', code: 'CSRF' });
    }
    const token = sessionToken(req);
    req.userId = token ? registry.validateSession(token) : null;
    if (PUBLIC_PATHS.has(path)) return;
    if (req.userId === null) {
      return reply.code(401).send({ error: 'Not signed in', code: 'UNAUTHENTICATED' });
    }
  });

  // Run the handler (after the body is parsed) as the signed-in person, so app.dbHandle etc.
  // are theirs. Callback style: the handler runs inside `done`, within the context.
  app.addHook('preHandler', (req, _reply, done) => {
    if (req.userId === null) return done();
    workspaces.run(workspaces.forUser(req.userId), done);
  });

  app.get('/api/auth/status', async (req): Promise<AuthStatus> => {
    const users = registry.list();
    const me = req.userId === null ? null : registry.get(req.userId);
    return {
      authenticated: !!me,
      pinSet: users.length > 0,
      lockedUntil: users.length === 1 ? registry.lockedUntil(users[0]!.id) : null,
      users: users.map((u) => u.name),
      user: me ? { name: me.name } : null,
    };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const { name, pin } = parse(loginSchema, req.body);
    const result = await registry.attemptLogin(name, pin);
    if (!result.ok) {
      const [status, error] = LOGIN_ERRORS[result.reason];
      req.log.warn({ reason: result.reason }, 'login failed');
      return reply
        .code(status)
        .send({ error, code: result.reason, lockedUntil: result.lockedUntil });
    }
    const token = registry.createSession(result.user.id, req.headers['user-agent']);
    setSessionCookie(req, reply, token);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = sessionToken(req);
    if (token) registry.destroySession(token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  registerAccountRoutes(app, registry, workspaces);
}

/** Who you are, and your own Akahu connection. */
function registerAccountRoutes(app: FastifyInstance, registry: Registry, workspaces: Workspaces) {
  const info = (userId: number): AccountInfo => {
    const user = registry.get(userId)!;
    const creds = workspaces.credentials(user);
    return {
      name: user.name,
      akahu: { connected: !!creds, source: creds?.source ?? null },
    };
  };

  app.get('/api/account', async (req) => info(req.userId!));

  /** Save this person's Akahu tokens, after checking Akahu accepts them. */
  app.put('/api/account/akahu', async (req, reply) => {
    const tokens = parse(akahuTokensSchema, req.body);
    const client = workspaces.clientFor({ ...tokens, baseUrl: app.config.akahuBaseUrl });
    try {
      await client.getAccounts();
    } catch (err) {
      if (err instanceof AkahuAuthError) {
        return reply.code(400).send({
          error: 'Akahu didn’t accept these tokens. Copy both again from your Akahu personal app.',
          code: 'AKAHU_AUTH',
        });
      }
      if (err instanceof AkahuError) {
        return reply
          .code(502)
          .send({ error: `Couldn’t check the tokens with Akahu: ${err.message}`, code: err.code });
      }
      throw err;
    }
    registry.setAkahuTokens(req.userId!, tokens);
    return info(req.userId!);
  });

  app.delete('/api/account/akahu', async (req) => {
    registry.setAkahuTokens(req.userId!, null);
    return info(req.userId!);
  });
}
