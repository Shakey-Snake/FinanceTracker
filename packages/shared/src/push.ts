import { z } from 'zod';

export const pushPrefsSchema = z.object({
  /** Notify for money out of at least this much (cents); null turns it off. */
  largeTransactionCents: z.number().int().positive().nullable(),
  /** Notify when a budget reaches 85% and again at 100% (once each per month). */
  budgetAlerts: z.boolean(),
  /** Notify when the forecast shows a balance dropping below your alert within 14 days. */
  lowBalance: z.boolean(),
  /**
   * Include merchants and amounts in the notification text. Notifications show on the lock
   * screen, so you may prefer just "New large transaction".
   */
  showDetails: z.boolean(),
});
export type PushPrefs = z.infer<typeof pushPrefsSchema>;

export const DEFAULT_PUSH_PREFS: PushPrefs = {
  largeTransactionCents: 20000,
  budgetAlerts: true,
  lowBalance: true,
  showDetails: true,
};

export const pushSubscribeSchema = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
export type PushSubscribe = z.infer<typeof pushSubscribeSchema>;

export const pushConfigSchema = z.object({
  /** VAPID public key the browser needs to subscribe. */
  publicKey: z.string(),
  prefs: pushPrefsSchema,
  /** Number of devices currently subscribed. */
  devices: z.number().int(),
});
export type PushConfig = z.infer<typeof pushConfigSchema>;

export const pushResultSchema = z.object({
  sent: z.number().int(),
  removed: z.number().int(),
});

/** What the service worker receives in a push message. */
export interface PushPayload {
  title: string;
  body: string;
  /** Page to open when the notification is tapped. */
  url: string;
  /** Notifications with the same tag replace each other instead of stacking. */
  tag: string;
}
