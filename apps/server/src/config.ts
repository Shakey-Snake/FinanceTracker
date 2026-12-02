import path from 'node:path';
import dotenv from 'dotenv';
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
});

export interface AppConfig {
  env: 'development' | 'production' | 'test';
  port: number;
  host: string;
  /** Absolute path to the SQLite file, or ':memory:'. */
  dbPath: string;
  sessionSecret: string;
  akahu: { appToken: string; userToken: string } | null;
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

  const dbPath = env.DB_PATH === ':memory:' ? env.DB_PATH : path.resolve(repoRoot, env.DB_PATH);

  return {
    env: env.NODE_ENV,
    port: env.PORT,
    host: env.HOST,
    dbPath,
    sessionSecret,
    akahu:
      isReal(env.AKAHU_APP_TOKEN) && isReal(env.AKAHU_USER_TOKEN)
        ? { appToken: env.AKAHU_APP_TOKEN, userToken: env.AKAHU_USER_TOKEN }
        : null,
  };
}

/** Load .env from the repo root into process.env (existing env vars win). */
export function loadDotenv(): void {
  dotenv.config({ path: path.join(repoRoot, '.env'), quiet: true });
}
