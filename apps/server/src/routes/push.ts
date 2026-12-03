import type { FastifyPluginAsync } from 'fastify';
import { count, eq } from 'drizzle-orm';
import { z } from 'zod';
import { pushPrefsSchema, pushSubscribeSchema, type PushConfig } from '@finance/shared';
import { pushSubscriptions } from '../db/schema';
import { parse } from '../lib/http';
import { getPushPrefs, getVapidKeys, setPushPrefs } from '../push/service';

export const pushRoutes: FastifyPluginAsync = async (app) => {
  const db = () => app.dbHandle.db;
  const devices = () => db().select({ n: count() }).from(pushSubscriptions).get()?.n ?? 0;

  app.get('/push', async (): Promise<PushConfig> => ({
    publicKey: getVapidKeys(db()).publicKey,
    prefs: getPushPrefs(db()),
    devices: devices(),
  }));

  /** Register (or refresh) this device's push subscription. */
  app.post('/push/subscribe', async (req, reply) => {
    const sub = parse(pushSubscribeSchema, req.body);
    const values = {
      endpoint: sub.endpoint,
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
      userAgent: req.headers['user-agent']?.slice(0, 200) ?? null,
    };
    db()
      .insert(pushSubscriptions)
      .values(values)
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: values })
      .run();
    if (req.userId !== null) app.workspaces.forgetDeviceForOthers(req.userId, sub.endpoint);
    return reply.code(201).send({ devices: devices() });
  });

  app.post('/push/unsubscribe', async (req) => {
    const { endpoint } = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
    db().delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint)).run();
    return { devices: devices() };
  });

  /**
   * Called after signing in on a device that's subscribed to notifications: stop sending anyone
   * else's alerts to it (it may have been someone else's phone a moment ago).
   */
  app.post('/push/claim', async (req) => {
    const { endpoint } = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
    if (req.userId !== null) app.workspaces.forgetDeviceForOthers(req.userId, endpoint);
    // Whether it's subscribed to this person's alerts (if not, the browser drops the old one).
    const mine = !!db()
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, endpoint))
      .get();
    return { devices: devices(), mine };
  });

  app.put('/push/prefs', async (req) => {
    const prefs = parse(pushPrefsSchema, req.body);
    setPushPrefs(db(), prefs);
    return prefs;
  });

  /** Send a test notification to every subscribed device. */
  app.post('/push/test', async () =>
    app.pushService.sendToAll({
      title: 'Finance Tracker',
      body: 'Notifications are working on this device.',
      url: '/',
      tag: 'test',
    }),
  );
};
