import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import type { PushPayload } from '@finance/shared';
import { computeBudgetMonth, currentMonth } from '../budgets/budget-calc';
import type { Db } from '../db/client';
import { categories, transactions } from '../db/schema';
import { getSetting, setSetting } from '../db/settings';
import { buildForecast } from '../insights/forecast';
import { nzDate } from '../lib/dates';
import { addDays, daysBetween } from '../recurring/schedule';
import { getPushPrefs } from './service';

const SENT_KEY = 'push.sent';
const MAX_TRANSACTION_ALERTS = 3;
const LOW_BALANCE_HORIZON_DAYS = 14;
const LOW_BALANCE_REMIND_DAYS = 7;

interface SentState {
  /** budgetId → { month, level } last notified (85 or 100). */
  budgets: Record<string, { month: string; level: number }>;
  /** The low-balance date last warned about, and when. */
  lowBalance: { date: string; notifiedOn: string } | null;
}

function loadSent(db: Db): SentState {
  try {
    const v = JSON.parse(getSetting(db, SENT_KEY) ?? 'null') as SentState | null;
    return { budgets: v?.budgets ?? {}, lowBalance: v?.lowBalance ?? null };
  } catch {
    return { budgets: {}, lowBalance: null };
  }
}

function money(cents: number): string {
  return new Intl.NumberFormat('en-NZ', { style: 'currency', currency: 'NZD' }).format(cents / 100);
}

function friendlyDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-NZ', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/**
 * Works out which notifications a sync should trigger. Each alert fires once: large
 * transactions only for rows added by this sync, budget alerts once per level per month, and
 * the low-balance warning once per date (with a weekly reminder while it still applies).
 */
export function alertsAfterSync(db: Db, addedIds: number[], now = new Date()): PushPayload[] {
  const prefs = getPushPrefs(db);
  const out: PushPayload[] = [];
  const sent = loadSent(db);
  const today = nzDate(now);

  // 1. Large money out among the newly synced (settled) transactions.
  if (prefs.largeTransactionCents && addedIds.length > 0) {
    const big = db
      .select({
        id: transactions.id,
        description: transactions.description,
        merchant: transactions.merchant,
        amountCents: transactions.amountCents,
      })
      .from(transactions)
      .leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(
        and(
          inArray(transactions.id, addedIds),
          eq(transactions.isPending, false),
          eq(transactions.isTransfer, false),
          sql`coalesce(${categories.type}, 'expense') <> 'transfer'`,
          lte(transactions.amountCents, -prefs.largeTransactionCents),
        ),
      )
      .all()
      .sort((a, b) => a.amountCents - b.amountCents);
    for (const t of big.slice(0, MAX_TRANSACTION_ALERTS)) {
      out.push({
        title: 'Large transaction',
        body: prefs.showDetails
          ? `${money(-t.amountCents)} at ${t.merchant ?? t.description}`
          : `Over ${money(prefs.largeTransactionCents)} just went out of your account.`,
        url: '/transactions?direction=out',
        tag: `txn-${t.id}`,
      });
    }
    if (big.length > MAX_TRANSACTION_ALERTS) {
      out.push({
        title: 'More large transactions',
        body: `${big.length - MAX_TRANSACTION_ALERTS} more over ${money(prefs.largeTransactionCents)} in this sync.`,
        url: '/transactions?direction=out',
        tag: 'txn-more',
      });
    }
  }

  // 2. Budgets reaching 85% / 100% this month.
  if (prefs.budgetAlerts) {
    const month = currentMonth(now);
    const names = new Map(
      db
        .select({ id: categories.id, name: categories.name })
        .from(categories)
        .all()
        .map((c) => [c.id, c.name]),
    );
    for (const b of computeBudgetMonth(db, month, now).budgets) {
      const level = b.progress >= 1 ? 100 : b.progress >= 0.85 ? 85 : 0;
      const prev = sent.budgets[String(b.id)];
      const already = prev && prev.month === month ? prev.level : 0;
      if (level === 0 || level <= already) continue;
      const name = names.get(b.categoryId) ?? 'A';
      out.push({
        title:
          level === 100
            ? `${name} budget used up`
            : `${name} budget at ${Math.round(b.progress * 100)}%`,
        body: prefs.showDetails
          ? level === 100
            ? `${money(b.spentCents)} spent of ${money(b.availableCents)} this month.`
            : `${money(b.remainingCents)} left of ${money(b.availableCents)}.`
          : level === 100
            ? 'You’ve reached this month’s limit.'
            : 'You’re close to this month’s limit.',
        url: '/budgets',
        tag: `budget-${b.id}`,
      });
      sent.budgets[String(b.id)] = { month, level };
    }
  }

  // 3. Forecast low balance within the next two weeks.
  if (prefs.lowBalance) {
    const f = buildForecast(db, 1, now);
    // Earliest first; on the same day, name the specific account rather than "combined"
    // (accounts are listed first and the sort is stable).
    const candidates = [
      ...f.accounts
        .filter((a) => a.firstBelowThreshold)
        .map((a) => ({ date: a.firstBelowThreshold!, name: a.name })),
      ...(f.firstBelowThreshold
        ? [{ date: f.firstBelowThreshold, name: 'Your combined balance' }]
        : []),
    ].sort((a, b) => a.date.localeCompare(b.date));
    const first = candidates[0];
    if (first && first.date <= addDays(today, LOW_BALANCE_HORIZON_DAYS)) {
      const prev = sent.lowBalance;
      const due =
        !prev ||
        first.date < prev.date ||
        daysBetween(prev.notifiedOn, today) >= LOW_BALANCE_REMIND_DAYS;
      if (due) {
        out.push({
          title: 'Low balance ahead',
          body: prefs.showDetails
            ? `${first.name} is forecast to drop below ${money(f.thresholdCents)} on ${friendlyDate(first.date)}.`
            : `A balance is forecast to drop below your alert on ${friendlyDate(first.date)}.`,
          url: '/forecast',
          tag: 'low-balance',
        });
        sent.lowBalance = { date: first.date, notifiedOn: today };
      }
    } else {
      sent.lowBalance = null; // cleared: warn again if it comes back
    }
  }

  setSetting(db, SENT_KEY, JSON.stringify(sent));
  return out;
}
