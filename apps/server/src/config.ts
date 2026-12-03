import path from 'node:path';
import dotenv from 'dotenv';
import cron from 'node-cron';
import { z } from 'zod';
import { repoRoot } from './paths';

const PLACEHOLDER = /x{8,}|change-me/i;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('127.0.0.1'),
  DB_PATH: z.string().default('./data/finance.db'),
  SESSION_SECRET: z.string().optional(),
  AKAHU_APP_TOKEN: z.string().optional(),
  AKAHU_USER_TOKEN: z.string().optional(),
  AKAHU_BASE_URL: z.string().url().default('https://api.akahu.io/v1'),
  /** Cron expression (NZ time) for scheduled syncs, or "off". Default: every 2 hours at :15. */
  SYNC_CRON: z.string().default('15 */2 * * *'),
  SYNC_BACKFILL_DAYS: z.coerce.number().int().min(1).max(3650).default(730),
  SYNC_OVERLAP_DAYS: z.coerce.number().int().min(0).max(365).default(14),
  /** Contact for push services (Apple requires a mailto: or https: URL). */
  VAPID_SUBJECT: z.string().default('mailto:noreply@example.com'),
});

export interface AppConfig {
  env: 'development' | 'production' | 'test';
  port: number;
  host: string;
  /** Absolute path to the SQLite file, or ':memory:'. */
  dbPath: string;
  sessionSecret: string;
  /** The tokens in .env (used by the first person only), or null. */
  akahu: { appToken: string; userToken: string; baseUrl: string } | null;
  /** Akahu API base for everyone, including tokens people save in the app. */
  akahuBaseUrl: string;
  vapidSubject: string;
  sync: {
    /** null = scheduled sync disabled. */
    cron: string | null;
    backfillDays: number;
    overlapDays: number;
  };
}

function isReal(value: string | undefined): value is string {
  return !!value && !PLACEHOLDER.test(value);
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const env = envSchema.parse(source);

  let sessionSecret = env.SESSION_SECRET;
  if (!isReal(sessionSecret) || sessionSecret.length < 32) {
    if (env.NODE_ENV === 'production') {
      throw new Error('SESSION_SECRET must be set to a random string of at least 32 characters.');
    }
    sessionSecret = 'dev-only-insecure-session-secret-do-not-use-in-prod';
  }

  const syncCron = env.SYNC_CRON.trim().toLowerCase() === 'off' ? null : env.SYNC_CRON.trim();
  if (syncCron && !cron.validate(syncCron)) {
    throw new Error(`SYNC_CRON is not a valid cron expression: "${syncCron}"`);
  }

  const dbPath = env.DB_PATH === ':memory:' ? env.DB_PATH : path.resolve(repoRoot, env.DB_PATH);

  return {
    env: env.NODE_ENV,
    port: env.PORT,
    host: env.HOST,
    dbPath,
    sessionSecret,
    akahu:
      isReal(env.AKAHU_APP_TOKEN) && isReal(env.AKAHU_USER_TOKEN)
        ? {
            appToken: env.AKAHU_APP_TOKEN,
            userToken: env.AKAHU_USER_TOKEN,
            baseUrl: env.AKAHU_BASE_URL,
          }
        : null,
    akahuBaseUrl: env.AKAHU_BASE_URL,
    vapidSubject: env.VAPID_SUBJECT,
    sync: {
      cron: syncCron,
      backfillDays: env.SYNC_BACKFILL_DAYS,
      overlapDays: env.SYNC_OVERLAP_DAYS,
    },
  };
}

/** Load .env from the repo root into process.env (existing env vars win). */
export function loadDotenv(): void {
  dotenv.config({ path: path.join(repoRoot, '.env'), quiet: true });
}
