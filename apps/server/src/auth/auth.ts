import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

// PIN hashing and session-token primitives. Who the people are, their lockouts and their
// sessions live in the user registry (src/users/registry.ts).

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

export const SESSION_COOKIE = 'ft_session';
export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000; // sliding: 30 days since last use
export const SESSION_MAX_MS = 90 * 24 * 60 * 60 * 1000; // absolute: re-enter PIN every 90 days
export const TOUCH_EVERY_MS = 60 * 60 * 1000;

/** Free attempts before lockouts start; then 1 min, 2, 4 … capped at 60 min. */
export const FREE_ATTEMPTS = 5;
export const MAX_LOCK_MS = 60 * 60 * 1000;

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

/** A new random session token (goes in the cookie; only its HMAC is stored). */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sessionId(secret: string, token: string): string {
  return createHmac('sha256', secret).update(token).digest('hex');
}
