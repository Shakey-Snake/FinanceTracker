import type { FastifyPluginAsync } from 'fastify';
import { asc, count, eq } from 'drizzle-orm';
import type { Account } from '@finance/shared';
import { accounts, transactions } from '../db/schema';

export const accountRoutes: FastifyPluginAsync = async (app) => {
  app.get('/accounts', async (): Promise<Account[]> => {
    const db = app.dbHandle.db;
    return db
      .select({
        id: accounts.id,
        name: accounts.name,
        institution: accounts.institution,
        type: accounts.type,
        formattedAccount: accounts.formattedAccount,
        status: accounts.status,
        currency: accounts.currency,
        balanceCents: accounts.balanceCents,
        availableCents: accounts.availableCents,
        lastSyncedAt: accounts.lastSyncedAt,
        akahuRefreshedAt: accounts.akahuRefreshedAt,
        isHidden: accounts.isHidden,
        transactionCount: count(transactions.id),
      })
      .from(accounts)
      .leftJoin(transactions, eq(transactions.accountId, accounts.id))
      .groupBy(accounts.id)
      .orderBy(asc(accounts.institution), asc(accounts.name))
      .all();
  });
};
