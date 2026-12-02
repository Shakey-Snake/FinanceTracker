import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { eq, lt } from 'drizzle-orm';
import { pinSchema } from '@finance/shared';
import type { Db } from '../db/client';
import { sessions } from '../db/schema';
import { getSetting, setSetting } from '../db/settings';

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

const PIN_KEY = 'auth.pin_hash';
const FAILED_KEY = 'auth.failed_count';
const LOCKED_KEY = 'auth.locked_until';

export const SESSION_COOKIE = 'ft_session';
export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000; // sliding: 30 days since last use
export const SESSION_MAX_MS = 90 * 24 * 60 * 60 * 1000; // absolute: re-enter PIN every 90 days
const TOUCH_EVERY_MS = 60 * 60 * 1000;

/** Free attempts before lockouts start; then 1 min, 2, 4 … capped at 60 min. */
export const FREE_ATTEMPTS = 5;
const MAX_LOCK_MS = 60 * 60 * 1000;

// --- PIN -------------------------------------------------------------------

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(pin, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPinHash(pin: string, stored: string): Promise<boolean> {
  const [scheme, saltB64, hashB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scryptAsync(pin, Buffer.from(saltB64, 'base64'), expected.length);
  return timingSafeEqual(actual, expected);
}

export function isPinSet(db: Db): boolean {
  return !!getSetting(db, PIN_KEY);
}

/** Sets (or changes) the PIN and signs out every existing session. */
export async function setPin(db: Db, pin: string): Promise<void> {
  const valid = pinSchema.parse(pin);
  const hash = await hashPin(valid);
  db.transaction((tx) => {
    setSetting(tx as unknown as Db, PIN_KEY, hash);
    setSetting(tx as unknown as Db, FAILED_KEY, '0');
    setSetting(tx as unknown as Db, LOCKED_KEY, '');
    tx.delete(sessions).run();
  });
}

export function lockedUntil(db: Db, now = new Date()): string | null {
  const until = getSetting(db, LOCKED_KEY);
  return until && Date.parse(until) > now.getTime() ? until : null;
}

export type LoginResult =
  | { ok: true }
  | { ok: false; reason: 'NO_PIN' | 'LOCKED' | 'WRONG_PIN'; lockedUntil: string | null };

/**
 * Checks a PIN with lockout. One user, so the counter is global: after FREE_ATTEMPTS
 * consecutive failures each further failure locks login for an exponentially growing time.
 */
export async function attemptLogin(db: Db, pin: string, now = new Date()): Promise<LoginResult> {
  const stored = getSetting(db, PIN_KEY);
  if (!stored) return { ok: false, reason: 'NO_PIN', lockedUntil: null };
  const locked = lockedUntil(db, now);
  if (locked) return { ok: false, reason: 'LOCKED', lockedUntil: locked };

  if (await verifyPinHash(pin, stored)) {
    setSetting(db, FAILED_KEY, '0');
    setSetting(db, LOCKED_KEY, '');
    return { ok: true };
  }

  const failed = Number(getSetting(db, FAILED_KEY) ?? 0) + 1;
  setSetting(db, FAILED_KEY, String(failed));
  let until: string | null = null;
  if (failed >= FREE_ATTEMPTS) {
    const ms = Math.min(60_000 * 2 ** (failed - FREE_ATTEMPTS), MAX_LOCK_MS);
    until = new Date(now.getTime() + ms).toISOString();
    setSetting(db, LOCKED_KEY, until);
  }
  return { ok: false, reason: until ? 'LOCKED' : 'WRONG_PIN', lockedUntil: until };
}

// --- Sessions ----------------------------------------------------------------

function sessionId(secret: string, token: string): string {
  return createHmac('sha256', secret).update(token).digest('hex');
}

export function createSession(
  db: Db,
  secret: string,
  userAgent: string | undefined,
  now = new Date(),
): string {
  const token = randomBytes(32).toString('base64url');
  db.insert(sessions)
    .values({
      id: sessionId(secret, token),
      createdAt: now.toISOString(),
      lastSeenAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_IDLE_MS).toISOString(),
      userAgent: userAgent?.slice(0, 200) ?? null,
    })
    .run();
  // Housekeeping: drop expired sessions.
  db.delete(sessions).where(lt(sessions.expiresAt, now.toISOString())).run();
  return token;
}

/** Returns true if the token is a live session, extending its idle expiry. */
export function validateSession(db: Db, secret: string, token: string, now = new Date()): boolean {
  const id = sessionId(secret, token);
  const s = db.select().from(sessions).where(eq(sessions.id, id)).get();
  if (!s) return false;
  const t = now.getTime();
  if (Date.parse(s.expiresAt) <= t || t - Date.parse(s.createdAt) > SESSION_MAX_MS) {
    db.delete(sessions).where(eq(sessions.id, id)).run();
    return false;
  }
  if (t - Date.parse(s.lastSeenAt) > TOUCH_EVERY_MS) {
    db.update(sessions)
      .set({
        lastSeenAt: now.toISOString(),
        expiresAt: new Date(t + SESSION_IDLE_MS).toISOString(),
      })
      .where(eq(sessions.id, id))
      .run();
  }
  return true;
}

export function destroySession(db: Db, secret: string, token: string): void {
  db.delete(sessions)
    .where(eq(sessions.id, sessionId(secret, token)))
    .run();
}
