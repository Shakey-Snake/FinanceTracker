import type { FastifyPluginAsync } from 'fastify';
import { eq } from 'drizzle-orm';
import {
  forecastQuerySchema,
  netWorthQuerySchema,
  reportsQuerySchema,
  thresholdSchema,
  type Forecast,
  type NetWorth,
  type Reports,
} from '@finance/shared';
import { currentMonth } from '../budgets/budget-calc';
import { settings } from '../db/schema';
import { setSetting } from '../db/settings';
import { buildForecast, THRESHOLD_KEY } from '../insights/forecast';
import { buildNetWorth } from '../insights/networth';
import { buildReports } from '../insights/reports';
import { parse } from '../lib/http';

export const insightRoutes: FastifyPluginAsync = async (app) => {
  const db = () => app.dbHandle.db;

  app.get('/forecast', async (req): Promise<Forecast> => {
    const { months } = parse(forecastQuerySchema, req.query);
    return buildForecast(db(), months);
  });

  /** Warn when a forecast balance drops below this (null resets to $0). */
  app.put('/forecast/threshold', async (req) => {
    const { amountCents } = parse(thresholdSchema, req.body);
    if (amountCents === null) db().delete(settings).where(eq(settings.key, THRESHOLD_KEY)).run();
    else setSetting(db(), THRESHOLD_KEY, String(amountCents));
    return { amountCents: amountCents ?? 0 };
  });

  app.get('/networth', async (req): Promise<NetWorth> => {
    const { months } = parse(netWorthQuerySchema, req.query);
    return buildNetWorth(db(), months);
  });

  app.get('/reports', async (req): Promise<Reports> => {
    const { month, months } = parse(reportsQuerySchema, req.query);
    return buildReports(db(), month ?? currentMonth(), months);
  });
};
