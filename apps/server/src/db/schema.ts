import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

// Money is stored as integer cents everywhere to avoid floating-point drift.
// Timestamps are ISO 8601 UTC strings. `*_on` columns are NZ-local calendar dates (YYYY-MM-DD).

const nowIso = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull().default(nowIso),
});

export const CATEGORY_TYPES = ['income', 'expense', 'transfer'] as const;

export const categories = sqliteTable(
  'categories',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    /** Two levels only: a parent must itself be top-level. */
    parentId: integer('parent_id').references((): AnySQLiteColumn => categories.id, {
      onDelete: 'restrict',
    }),
    type: text('type', { enum: CATEGORY_TYPES }).notNull(),
    colour: text('colour').notNull().default('#64748b'),
    icon: text('icon'),
    /** Stable key for seeded categories, used by the Akahu enrichment mapping. */
    systemKey: text('system_key').unique(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull().default(nowIso),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (t) => [index('categories_parent_idx').on(t.parentId)],
);

export const RULE_MATCH_FIELDS = ['description', 'merchant', 'any'] as const;
export const RULE_MATCH_TYPES = ['contains', 'equals', 'regex'] as const;

export const categoryRules = sqliteTable('category_rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** Lower runs first; the first matching active rule wins. */
  priority: integer('priority').notNull(),
  matchField: text('match_field', { enum: RULE_MATCH_FIELDS }).notNull(),
  matchType: text('match_type', { enum: RULE_MATCH_TYPES }).notNull(),
  matchValue: text('match_value').notNull(),
  /** Optional bounds on the signed amount (cents). Spending is negative. */
  amountMinCents: integer('amount_min_cents'),
  amountMaxCents: integer('amount_max_cents'),
  categoryId: integer('category_id')
    .notNull()
    .references(() => categories.id, { onDelete: 'cascade' }),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at').notNull().default(nowIso),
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
    categoryId: integer('category_id').references(() => categories.id, { onDelete: 'set null' }),
    /**
     * How category_id was set. 'manual' is user-owned: rules and sync never change it.
     * 'rule' / 'akahu' are automatic and get recomputed. null = uncategorised.
     */
    categorySource: text('category_source', { enum: ['manual', 'rule', 'akahu'] }),
    categoryRuleId: integer('category_rule_id').references(() => categoryRules.id, {
      onDelete: 'set null',
    }),
    // User-owned fields: sync never overwrites these.
    isTransfer: integer('is_transfer', { mode: 'boolean' }).notNull().default(false),
    /**
     * Who decided is_transfer: 'auto' (paired by transfer detection) or 'manual' (you).
     * Detection never overrides a manual decision either way.
     */
    transferSource: text('transfer_source', { enum: ['auto', 'manual'] }),
    /** The matching opposite transaction in your other account (no FK: cleaned up in code). */
    transferPairId: integer('transfer_pair_id'),
    notes: text('notes'),
    akahuUpdatedAt: text('akahu_updated_at'),
    rawJson: text('raw_json').notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (t) => [
    index('transactions_account_date_idx').on(t.accountId, t.date),
    index('transactions_posted_on_idx').on(t.postedOn),
    index('transactions_date_id_idx').on(t.date, t.id),
    index('transactions_category_idx').on(t.categoryId),
  ],
);

export const tags = sqliteTable(
  'tags',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    colour: text('colour').notNull().default('#64748b'),
    createdAt: text('created_at').notNull().default(nowIso),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  // Case-insensitive uniqueness ("Holiday" and "holiday" are the same tag).
  (t) => [uniqueIndex('tags_name_nocase_unique').on(sql`${t.name} COLLATE NOCASE`)],
);

export const transactionTags = sqliteTable(
  'transaction_tags',
  {
    transactionId: integer('transaction_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    tagId: integer('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.transactionId, t.tagId] }),
    index('transaction_tags_tag_idx').on(t.tagId),
  ],
);

export const BUDGET_PERIODS = ['monthly'] as const;

/**
 * Named sets of budgets ("Normal", "Christmas"…). The default plan applies to every month
 * unless a month picks another one (budget_plan_months).
 */
export const budgetPlans = sqliteTable('budget_plans', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull().default(nowIso),
});

/** A month (YYYY-MM) that uses a plan other than the default. */
export const budgetPlanMonths = sqliteTable('budget_plan_months', {
  month: text('month').primaryKey(),
  planId: integer('plan_id')
    .notNull()
    .references(() => budgetPlans.id, { onDelete: 'cascade' }),
});

export const budgets = sqliteTable(
  'budgets',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /**
     * The plan this budget belongs to (budget_plans.id). Not a database foreign key: SQLite can't
     * add one to an existing table in place, so deleting a plan deletes its budgets in code.
     */
    planId: integer('plan_id').notNull(),
    /** One budget per category per plan. A parent's budget covers its sub-categories too. */
    categoryId: integer('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
    period: text('period', { enum: BUDGET_PERIODS }).notNull().default('monthly'),
    /** Positive amount allowed per period. */
    amountCents: integer('amount_cents').notNull(),
    /** Carry unspent (or overspent) amounts into the next period. */
    rollover: integer('rollover', { mode: 'boolean' }).notNull().default(false),
    /** First period (YYYY-MM) the budget applies to; rollover accumulates from here. */
    startMonth: text('start_month').notNull(),
    createdAt: text('created_at').notNull().default(nowIso),
    updatedAt: text('updated_at').notNull().default(nowIso),
  },
  (t) => [uniqueIndex('budgets_plan_category_uq').on(t.planId, t.categoryId)],
);

/**
 * Amount history, so changing a budget takes effect from a given month without rewriting the
 * past (which would distort rollover). budgets.amount_cents mirrors the latest entry.
 */
export const budgetAmounts = sqliteTable(
  'budget_amounts',
  {
    budgetId: integer('budget_id')
      .notNull()
      .references(() => budgets.id, { onDelete: 'cascade' }),
    fromMonth: text('from_month').notNull(),
    amountCents: integer('amount_cents').notNull(),
  },
  (t) => [primaryKey({ columns: [t.budgetId, t.fromMonth] })],
);

export const RECURRING_FREQUENCIES = [
  'weekly',
  'fortnightly',
  'monthly',
  'quarterly',
  'yearly',
] as const;

export const recurringEvents = sqliteTable('recurring_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  /** Signed: bills are negative, income positive. */
  amountCents: integer('amount_cents').notNull(),
  frequency: text('frequency', { enum: RECURRING_FREQUENCIES }).notNull(),
  /** A known occurrence date (NZ, YYYY-MM-DD); later occurrences step from here. */
  anchorDate: text('anchor_date').notNull(),
  endDate: text('end_date'),
  categoryId: integer('category_id').references(() => categories.id, { onDelete: 'set null' }),
  accountId: integer('account_id').references(() => accounts.id, { onDelete: 'set null' }),
  /** Normalised merchant/description key used to link past transactions (from detection). */
  matchKey: text('match_key'),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  source: text('source', { enum: ['manual', 'detected'] })
    .notNull()
    .default('manual'),
  createdAt: text('created_at').notNull().default(nowIso),
  updatedAt: text('updated_at').notNull().default(nowIso),
});

/** Devices that asked for push notifications (one row per browser/phone). */
export const pushSubscriptions = sqliteTable('push_subscriptions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  userAgent: text('user_agent'),
  createdAt: text('created_at').notNull().default(nowIso),
  lastSuccessAt: text('last_success_at'),
});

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
