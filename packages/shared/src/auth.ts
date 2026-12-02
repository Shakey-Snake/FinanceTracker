import { z } from 'zod';

/** Header every mutating request must carry (CSRF defence: forces a CORS preflight). */
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'finance-tracker';

export const pinSchema = z.string().regex(/^\d{6,12}$/, 'PIN must be 6–12 digits');

export const loginSchema = z.object({ pin: z.string().max(64) });

export const authStatusSchema = z.object({
  authenticated: z.boolean(),
  /** False until a PIN is set with `npm run set-pin`. */
  pinSet: z.boolean(),
  /** While locked out after failed attempts. */
  lockedUntil: z.string().nullable(),
});
export type AuthStatus = z.infer<typeof authStatusSchema>;
