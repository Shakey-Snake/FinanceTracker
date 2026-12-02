import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Money is stored as integer cents everywhere to avoid floating-point drift.
// Timestamps are ISO 8601 UTC strings. `*_on` columns are NZ-local calendar dates (YYYY-MM-DD).

const nowIso = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull().default(nowIso),
});

export const accounts = sqliteTable('accounts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  akahuId: text('akahu_id').notNull().unique(),
  name: text('name').notNull(),
  institution: text('institution').notNull(),
  type: text('type').notNull(),
  formattedAccount: text('formatted_account'),
  status: text('status').notNull(),
  currency: text('currency').notNull().default('NZD'),
  balanceCents: integer('balance_cents'),
  availableCents: integer('available_cents'),
  /** When Akahu last pulled transactions for this account from the bank. */
  akahuRefreshedAt: text('akahu_refreshed_at'),
  lastSyncedAt: text('last_synced_at'),
  isHidden: integer('is_hidden', { mode: 'boolean' }).notNull().default(false),
  rawJson: text('raw_json').notNull(),
  createdAt: text('created_at').notNull().default(nowIso),
  updatedAt: text('updated_at').notNull().default(nowIso),
});

export const transactions = sqliteTable(
  'transactions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** Akahu `_id` for settled transactions; a synthetic `pending:<hash>` for pending ones. */
    akahuId: text('akahu_id').notNull().unique(),
    accountId: integer('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** Akahu timestamp (UTC ISO). */
    date: text('date').notNull(),
    /** NZ-local calendar date, for grouping by day/month. */
    postedOn: text('posted_on').notNull(),
    description: text('description').notNull(),
    amountCents: integer('amount_cents').notNull(),
    balanceAfterCents: integer('balance_after_cents'),
    type: text('type'),
    merchant: text('merchant'),
    akahuCategory: text('akahu_category'),
    akahuCategoryGroup: text('akahu_category_group'),
    isPending: integer('is_pending', { mode: 'boolean' }).notNull().default(false),
    // User-owned fields: sync never overwrites these.
    isTransfer: integer('is_transfer', { mode: 'boolean' }).notNull().default(false),
    notes: text('notes'),
    akahuUpdatedAt: text('akahu_updated_at'),
    rawJson: text('raw_json').notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (t) => [
    index('transactions_account_date_idx').on(t.accountId, t.date),
    index('transactions_posted_on_idx').on(t.postedOn),
  ],
);

export const balanceSnapshots = sqliteTable(
  'balance_snapshots',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** NZ-local date. One row per account per day; the latest sync that day wins. */
    snapshotOn: text('snapshot_on').notNull(),
    balanceCents: integer('balance_cents').notNull(),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.snapshotOn] })],
);

export const syncLog = sqliteTable(
  'sync_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    status: text('status', { enum: ['running', 'success', 'error'] }).notNull(),
    trigger: text('trigger', { enum: ['manual', 'schedule', 'cli'] }).notNull(),
    kind: text('kind', { enum: ['backfill', 'incremental'] }),
    /** Exclusive lower bound used for the transactions query. */
    windowStart: text('window_start'),
    accounts: integer('accounts').notNull().default(0),
    added: integer('added').notNull().default(0),
    updated: integer('updated').notNull().default(0),
    removed: integer('removed').notNull().default(0),
    pending: integer('pending').notNull().default(0),
    refreshRequested: integer('refresh_requested', { mode: 'boolean' }).notNull().default(false),
    errorCode: text('error_code'),
    error: text('error'),
  },
  (t) => [index('sync_log_started_idx').on(t.startedAt)],
);
