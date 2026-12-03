import { z } from 'zod';

/** Header every mutating request must carry (CSRF defence: forces a CORS preflight). */
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'finance-tracker';

export const pinSchema = z.string().regex(/^\d{6,12}$/, 'PIN must be 6–12 digits');

/** A person's display name: what they pick on the login screen. */
export const userNameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(40, 'Name must be 40 characters or fewer')
  .regex(/^[\p{L}\p{N} .'-]+$/u, 'Use letters, numbers, spaces, dots, hyphens or apostrophes');

/** `name` may be left out while only one person uses the app. */
export const loginSchema = z.object({
  name: z.string().max(80).optional(),
  pin: z.string().max(64),
});

export const authStatusSchema = z.object({
  authenticated: z.boolean(),
  /** False until someone has been set up with `npm run set-pin` or `npm run users -- add`. */
  pinSet: z.boolean(),
  /** While locked out after failed attempts (only reported when one person uses the app). */
  lockedUntil: z.string().nullable(),
  /** Everyone who can sign in, for the login screen's name picker. */
  users: z.array(z.string()).default([]),
  /** Who is signed in (null when signed out, or when auth is turned off). */
  user: z.object({ name: z.string() }).nullable().default(null),
});
export type AuthStatus = z.infer<typeof authStatusSchema>;

export const akahuTokensSchema = z.object({
  appToken: z.string().trim().min(1, 'Paste the App ID Token').max(500),
  userToken: z.string().trim().min(1, 'Paste the User Access Token').max(500),
});
export type AkahuTokens = z.infer<typeof akahuTokensSchema>;

export const accountInfoSchema = z.object({
  name: z.string(),
  akahu: z.object({
    connected: z.boolean(),
    /** "env": the tokens in the server's .env file; "saved": tokens this person entered. */
    source: z.enum(['env', 'saved']).nullable(),
  }),
});
export type AccountInfo = z.infer<typeof accountInfoSchema>;
