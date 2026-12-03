import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { pinSchema, userNameSchema } from '@finance/shared';
import {
  FREE_ATTEMPTS,
  hashPin,
  MAX_LOCK_MS,
  newSessionToken,
  SESSION_IDLE_MS,
  SESSION_MAX_MS,
  sessionId,
  TOUCH_EVERY_MS,
  verifyPinHash,
} from '../auth/auth';

/**
 * The people who use this app, their PINs and their sessions. Everything else (accounts,
 * transactions, budgets, push subscriptions …) lives in each person's own database file, so one
 * person's data is never in a query that runs for another.
 *
 * Files, all next to DB_PATH (for the default ./data/finance.db):
 *   finance-users.db     this registry
 *   finance.db           the first person's data (whoever used the app before there were people)
 *   finance-user-2.db …  everyone added after that
 */

export interface User {
  id: number;
  name: string;
  /** File name relative to the data folder (or ':memory:'). */
  dbFile: string;
  akahuAppToken: string | null;
  akahuUserToken: string | null;
  createdAt: string;
}

interface UserRow {
  id: number;
  name: string;
  pin_hash: string;
  failed_count: number;
  locked_until: string | null;
  db_file: string;
  akahu_app_token: string | null;
  akahu_user_token: string | null;
  created_at: string;
}

export type LoginResult =
  | { ok: true; user: User }
  | {
      ok: false;
      reason: 'NO_PIN' | 'LOCKED' | 'WRONG_PIN' | 'NAME_REQUIRED';
      lockedUntil: string | null;
    };

export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

const SCHEMA_VERSION = 1;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pin_hash TEXT NOT NULL,
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  db_file TEXT NOT NULL UNIQUE,
  akahu_app_token TEXT,
  akahu_user_token TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);
`;

/** A fixed hash to compare against for unknown names, so they take as long as a wrong PIN. */
let dummyHash: Promise<string> | undefined;

/** Where the registry and per-person databases live, derived from DB_PATH. */
export interface RegistryPaths {
  registry: string;
  /** The first person's database file name (DB_PATH itself). */
  primaryFile: string;
  /** Full path for a person's database file. */
  resolve: (dbFile: string) => string;
  /** File name for a newly added person. */
  fileFor: (id: number) => string;
}

export function registryPaths(dbPath: string): RegistryPaths {
  if (dbPath === ':memory:') {
    return {
      registry: ':memory:',
      primaryFile: ':memory:',
      resolve: () => ':memory:',
      fileFor: (id) => `memory-user-${id}`,
    };
  }
  const dir = path.dirname(dbPath);
  const base = path.basename(dbPath).replace(/\.db$/i, '');
  return {
    registry: path.join(dir, `${base}-users.db`),
    primaryFile: path.basename(dbPath),
    resolve: (file) => path.join(dir, file),
    fileFor: (id) => `${base}-user-${id}.db`,
  };
}

export class Registry {
  readonly sqlite: Database.Database;

  constructor(
    readonly paths: RegistryPaths,
    private readonly secret: string,
  ) {
    if (paths.registry !== ':memory:') {
      fs.mkdirSync(path.dirname(paths.registry), { recursive: true });
    }
    this.sqlite = new Database(paths.registry);
    this.sqlite.pragma('journal_mode = WAL');
    this.sqlite.pragma('foreign_keys = ON');
    if ((this.sqlite.pragma('user_version', { simple: true }) as number) < SCHEMA_VERSION) {
      this.sqlite.exec(SCHEMA);
      this.sqlite.pragma(`user_version = ${SCHEMA_VERSION}`);
    }
    migrateSingleUserAuth(this);
  }

  close(): void {
    this.sqlite.close();
  }

  // --- People ------------------------------------------------------------------------

  list(): User[] {
    return (this.sqlite.prepare('SELECT * FROM users ORDER BY id').all() as UserRow[]).map(toUser);
  }

  get(id: number): User | null {
    const row = this.sqlite.prepare('SELECT * FROM users WHERE id = ?').get(id) as
      UserRow | undefined;
    return row ? toUser(row) : null;
  }

  findByName(name: string): User | null {
    const row = this.row(name);
    return row ? toUser(row) : null;
  }

  /** Like findByName, but throws a friendly error listing who exists. */
  require(name: string): User {
    const user = this.findByName(name);
    if (!user) {
      const names = this.list().map((u) => u.name);
      throw new UserError(
        `No one called "${name}".${names.length ? ` People: ${names.join(', ')}.` : ''}`,
      );
    }
    return user;
  }

  /** The first person added uses DB_PATH itself; everyone after gets their own new file. */
  async add(name: string, pin: string, now = new Date()): Promise<User> {
    const validName = parseName(name);
    const hash = await hashPin(pinSchema.parse(pin));
    if (this.row(validName)) throw new UserError(`"${validName}" already exists.`);
    const id = this.sqlite.transaction(() => {
      const first = !this.sqlite.prepare('SELECT 1 FROM users LIMIT 1').get();
      // A placeholder file name, replaced once the id is known.
      const info = this.sqlite
        .prepare(
          'INSERT INTO users (name, pin_hash, db_file, created_at) VALUES (?, ?, ?, ?) RETURNING id',
        )
        .get(validName, hash, `pending-${now.getTime()}-${Math.random()}`, now.toISOString()) as {
        id: number;
      };
      const file = first ? this.paths.primaryFile : this.paths.fileFor(info.id);
      this.sqlite.prepare('UPDATE users SET db_file = ? WHERE id = ?').run(file, info.id);
      return info.id;
    })();
    return this.get(id)!;
  }

  rename(id: number, name: string): User {
    const validName = parseName(name);
    const clash = this.row(validName);
    if (clash && clash.id !== id) throw new UserError(`"${validName}" already exists.`);
    this.sqlite.prepare('UPDATE users SET name = ? WHERE id = ?').run(validName, id);
    return this.get(id)!;
  }

  /** Removes the person and signs them out everywhere. Their database file is kept. */
  remove(id: number): void {
    this.sqlite.prepare('DELETE FROM users WHERE id = ?').run(id);
  }

  /** Sets (or changes) a PIN, clears any lockout and signs that person out everywhere. */
  async setPin(id: number, pin: string): Promise<void> {
    const hash = await hashPin(pinSchema.parse(pin));
    this.sqlite.transaction(() => {
      this.sqlite
        .prepare(
          'UPDATE users SET pin_hash = ?, failed_count = 0, locked_until = NULL WHERE id = ?',
        )
        .run(hash, id);
      this.sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    })();
  }

  setAkahuTokens(id: number, tokens: { appToken: string; userToken: string } | null): void {
    this.sqlite
      .prepare('UPDATE users SET akahu_app_token = ?, akahu_user_token = ? WHERE id = ?')
      .run(tokens?.appToken ?? null, tokens?.userToken ?? null, id);
  }

  isPrimary(user: User): boolean {
    return user.dbFile === this.paths.primaryFile;
  }

  // --- Login -------------------------------------------------------------------------

  lockedUntil(id: number, now = new Date()): string | null {
    const row = this.sqlite.prepare('SELECT locked_until FROM users WHERE id = ?').get(id) as
      { locked_until: string | null } | undefined;
    const until = row?.locked_until;
    return until && Date.parse(until) > now.getTime() ? until : null;
  }

  /**
   * Checks a PIN with a per-person lockout: after FREE_ATTEMPTS consecutive failures each further
   * failure locks that person's login for an exponentially growing time. While only one person
   * uses the app the name can be left out.
   */
  async attemptLogin(
    name: string | undefined,
    pin: string,
    now = new Date(),
  ): Promise<LoginResult> {
    const all = this.sqlite.prepare('SELECT * FROM users ORDER BY id').all() as UserRow[];
    if (all.length === 0) return { ok: false, reason: 'NO_PIN', lockedUntil: null };
    let row: UserRow | undefined;
    if (name?.trim()) row = this.row(name);
    else if (all.length === 1) row = all[0];
    else return { ok: false, reason: 'NAME_REQUIRED', lockedUntil: null };

    if (!row) {
      // Same work and the same answer as a wrong PIN.
      await verifyPinHash(pin, await (dummyHash ??= hashPin('000000')));
      return { ok: false, reason: 'WRONG_PIN', lockedUntil: null };
    }
    const locked = this.lockedUntil(row.id, now);
    if (locked) return { ok: false, reason: 'LOCKED', lockedUntil: locked };

    if (await verifyPinHash(pin, row.pin_hash)) {
      this.sqlite
        .prepare('UPDATE users SET failed_count = 0, locked_until = NULL WHERE id = ?')
        .run(row.id);
      return { ok: true, user: toUser(row) };
    }

    const failed = row.failed_count + 1;
    let until: string | null = null;
    if (failed >= FREE_ATTEMPTS) {
      const ms = Math.min(60_000 * 2 ** (failed - FREE_ATTEMPTS), MAX_LOCK_MS);
      until = new Date(now.getTime() + ms).toISOString();
    }
    this.sqlite
      .prepare('UPDATE users SET failed_count = ?, locked_until = ? WHERE id = ?')
      .run(failed, until, row.id);
    return { ok: false, reason: until ? 'LOCKED' : 'WRONG_PIN', lockedUntil: until };
  }

  // --- Sessions ----------------------------------------------------------------------

  createSession(userId: number, userAgent: string | undefined, now = new Date()): string {
    const token = newSessionToken();
    this.sqlite
      .prepare(
        `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId(this.secret, token),
        userId,
        now.toISOString(),
        now.toISOString(),
        new Date(now.getTime() + SESSION_IDLE_MS).toISOString(),
        userAgent?.slice(0, 200) ?? null,
      );
    // Housekeeping: drop expired sessions.
    this.sqlite.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString());
    return token;
  }

  /** The signed-in person's id for a live session (extending its idle expiry), else null. */
  validateSession(token: string, now = new Date()): number | null {
    const id = sessionId(this.secret, token);
    const s = this.sqlite
      .prepare('SELECT user_id, created_at, last_seen_at, expires_at FROM sessions WHERE id = ?')
      .get(id) as
      { user_id: number; created_at: string; last_seen_at: string; expires_at: string } | undefined;
    if (!s) return null;
    const t = now.getTime();
    if (Date.parse(s.expires_at) <= t || t - Date.parse(s.created_at) > SESSION_MAX_MS) {
      this.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(id);
      return null;
    }
    if (t - Date.parse(s.last_seen_at) > TOUCH_EVERY_MS) {
      this.sqlite
        .prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
        .run(now.toISOString(), new Date(t + SESSION_IDLE_MS).toISOString(), id);
    }
    return s.user_id;
  }

  destroySession(token: string): void {
    this.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId(this.secret, token));
  }

  private row(name: string): UserRow | undefined {
    return this.sqlite.prepare('SELECT * FROM users WHERE name = ?').get(name.trim()) as
      UserRow | undefined;
  }
}

function parseName(name: string): string {
  const r = userNameSchema.safeParse(name);
  if (!r.success) throw new UserError(r.error.issues[0]!.message);
  return r.data;
}

function toUser(r: UserRow): User {
  return {
    id: r.id,
    name: r.name,
    dbFile: r.db_file,
    akahuAppToken: r.akahu_app_token,
    akahuUserToken: r.akahu_user_token,
    createdAt: r.created_at,
  };
}

/** The name given to whoever used the app before it had people. Rename with `npm run users`. */
export const FIRST_USER_NAME = 'Me';

/**
 * One-time upgrade from the single-PIN version: the PIN and signed-in sessions kept in DB_PATH
 * become the first person's, so nobody has to sign in again. Afterwards they're removed from
 * DB_PATH (migration 0007 drops its old sessions table).
 */
function migrateSingleUserAuth(registry: Registry): void {
  const { sqlite, paths } = registry;
  if (paths.registry === ':memory:') return;
  if (sqlite.prepare('SELECT 1 FROM users LIMIT 1').get()) return;
  const legacyPath = paths.resolve(paths.primaryFile);
  if (!fs.existsSync(legacyPath)) return;

  const legacy = new Database(legacyPath);
  try {
    const hasTable = (name: string) =>
      !!legacy.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
    if (!hasTable('settings')) return;
    const pin = legacy.prepare("SELECT value FROM settings WHERE key = 'auth.pin_hash'").get() as
      { value: string } | undefined;
    if (!pin?.value) return;
    const sessions = hasTable('sessions')
      ? (legacy
          .prepare('SELECT id, created_at, last_seen_at, expires_at, user_agent FROM sessions')
          .all() as Array<{
          id: string;
          created_at: string;
          last_seen_at: string;
          expires_at: string;
          user_agent: string | null;
        }>)
      : [];

    sqlite.transaction(() => {
      const { id } = sqlite
        .prepare(
          'INSERT INTO users (name, pin_hash, db_file, created_at) VALUES (?, ?, ?, ?) RETURNING id',
        )
        .get(FIRST_USER_NAME, pin.value, paths.primaryFile, new Date().toISOString()) as {
        id: number;
      };
      const insert = sqlite.prepare(
        `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const s of sessions) {
        insert.run(s.id, id, s.created_at, s.last_seen_at, s.expires_at, s.user_agent);
      }
    })();
    // The registry now owns these; don't leave a second copy of the PIN behind.
    legacy.prepare("DELETE FROM settings WHERE key LIKE 'auth.%'").run();
    if (hasTable('sessions')) legacy.prepare('DELETE FROM sessions').run();
  } finally {
    legacy.close();
  }
}
