import { eq } from 'drizzle-orm';
import webpush from 'web-push';
import {
  DEFAULT_PUSH_PREFS,
  pushPrefsSchema,
  type PushPayload,
  type PushPrefs,
} from '@finance/shared';
import type { Db } from '../db/client';
import { pushSubscriptions } from '../db/schema';
import { getSetting, setSetting } from '../db/settings';

const VAPID_PUBLIC = 'push.vapid_public';
const VAPID_PRIVATE = 'push.vapid_private';
const PREFS_KEY = 'push.prefs';

export interface PushSubscriptionRow {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Sends one encrypted push message. Swappable in tests. */
export type PushSender = (
  subscription: PushSubscriptionRow,
  payload: string,
  vapid: { publicKey: string; privateKey: string; subject: string },
) => Promise<void>;

export const webPushSender: PushSender = async (subscription, payload, vapid) => {
  await webpush.sendNotification(subscription, payload, {
    vapidDetails: {
      subject: vapid.subject,
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
    },
    TTL: 60 * 60 * 24, // a phone that's off for a day still gets it
  });
};

/**
 * This server's VAPID key pair, created on first use and kept in the database (like the
 * session secret, it never leaves the server; only the public half goes to browsers).
 */
export function getVapidKeys(db: Db): { publicKey: string; privateKey: string } {
  const publicKey = getSetting(db, VAPID_PUBLIC);
  const privateKey = getSetting(db, VAPID_PRIVATE);
  if (publicKey && privateKey) return { publicKey, privateKey };
  const keys = webpush.generateVAPIDKeys();
  setSetting(db, VAPID_PUBLIC, keys.publicKey);
  setSetting(db, VAPID_PRIVATE, keys.privateKey);
  return keys;
}

export function getPushPrefs(db: Db): PushPrefs {
  try {
    const parsed = pushPrefsSchema.safeParse(JSON.parse(getSetting(db, PREFS_KEY) ?? 'null'));
    return parsed.success ? parsed.data : DEFAULT_PUSH_PREFS;
  } catch {
    return DEFAULT_PUSH_PREFS;
  }
}

export function setPushPrefs(db: Db, prefs: PushPrefs): void {
  setSetting(db, PREFS_KEY, JSON.stringify(prefs));
}

export class PushService {
  constructor(
    private readonly db: Db,
    private readonly sender: PushSender,
    private readonly subject: string,
  ) {}

  hasSubscribers(): boolean {
    return !!this.db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).get();
  }

  /** Sends to every subscribed device; drops subscriptions the push service says are gone. */
  async sendToAll(payload: PushPayload): Promise<{ sent: number; removed: number }> {
    const subs = this.db.select().from(pushSubscriptions).all();
    if (subs.length === 0) return { sent: 0, removed: 0 };
    const vapid = { ...getVapidKeys(this.db), subject: this.subject };
    const body = JSON.stringify(payload);
    let sent = 0;
    let removed = 0;
    for (const s of subs) {
      try {
        await this.sender(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          body,
          vapid,
        );
        sent++;
        this.db
          .update(pushSubscriptions)
          .set({ lastSuccessAt: new Date().toISOString() })
          .where(eq(pushSubscriptions.id, s.id))
          .run();
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        // 404/410: the browser unsubscribed or the subscription expired.
        if (status === 404 || status === 410) {
          this.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id)).run();
          removed++;
        }
      }
    }
    return { sent, removed };
  }
}
