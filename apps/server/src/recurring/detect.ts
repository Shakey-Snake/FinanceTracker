import { and, eq, gte } from 'drizzle-orm';
import type { RecurringFrequency, RecurringSuggestion } from '@finance/shared';
import type { Db } from '../db/client';
import { recurringEvents, transactions } from '../db/schema';
import { getSetting, setSetting } from '../db/settings';
import { addDays, daysBetween, nextOccurrence, PERIOD_DAYS } from './schedule';

const DISMISSED_KEY = 'recurring.dismissed_keys';

/**
 * A stable key for "the same payee": the merchant name when Akahu knows it, otherwise the
 * description without reference numbers ("SPOTIFY P1234" and "SPOTIFY P9876" → "spotify").
 */
export function matchKeyFor(description: string, merchant: string | null): string {
  const source = merchant ?? description;
  const words = source
    .toLowerCase()
    .replace(/[^a-z0-9&\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !/\d/.test(w));
  return words.slice(0, 4).join(' ') || source.toLowerCase().trim();
}

/** Accepted gaps (days) between occurrences for each frequency. */
const WINDOWS: Array<[RecurringFrequency, number, number]> = [
  ['weekly', 5, 9],
  ['fortnightly', 12, 16],
  ['monthly', 25, 36],
  ['quarterly', 80, 100],
  ['yearly', 345, 385],
];

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function mostCommon<T>(xs: T[]): T | null {
  const counts = new Map<T, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  let best: T | null = null;
  let n = 0;
  for (const [x, c] of counts) if (c > n) [best, n] = [x, c];
  return best;
}

export function dismissedKeys(db: Db): Set<string> {
  try {
    return new Set(JSON.parse(getSetting(db, DISMISSED_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

export function dismissSuggestion(db: Db, matchKey: string): void {
  const keys = dismissedKeys(db);
  keys.add(matchKey);
  setSetting(db, DISMISSED_KEY, JSON.stringify([...keys]));
}

/**
 * Looks through the last ~13 months for payees that recur: the same key, the same sign, a
 * regular gap (≥75% of gaps within the frequency's window) and a similar amount (≥75% within
 * 25% of the median). Skips transfers, payees already tracked, dismissed suggestions, and
 * series that have stopped.
 */
export function suggestRecurring(db: Db, today: string): RecurringSuggestion[] {
  const since = addDays(today, -400);
  const rows = db
    .select({
      postedOn: transactions.postedOn,
      description: transactions.description,
      merchant: transactions.merchant,
      amountCents: transactions.amountCents,
      categoryId: transactions.categoryId,
      accountId: transactions.accountId,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.isPending, false),
        eq(transactions.isTransfer, false),
        gte(transactions.postedOn, since),
      ),
    )
    .all();

  const tracked = new Set(
    db
      .select({ k: recurringEvents.matchKey })
      .from(recurringEvents)
      .all()
      .map((r) => r.k)
      .filter(Boolean),
  );
  const dismissed = dismissedKeys(db);

  const groups = new Map<string, { name: string; rows: typeof rows }>();
  for (const r of rows) {
    // Bills and income are separate series even for the same payee.
    const key = `${matchKeyFor(r.description, r.merchant)}|${r.amountCents < 0 ? 'out' : 'in'}`;
    const g = groups.get(key) ?? { name: r.merchant ?? r.description, rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }

  const out: RecurringSuggestion[] = [];
  for (const [groupKey, g] of groups) {
    const matchKey = groupKey.slice(0, groupKey.lastIndexOf('|'));
    if (tracked.has(matchKey) || dismissed.has(matchKey)) continue;
    // One occurrence per day: same-day duplicates (e.g. two coffees) aren't a schedule.
    const byDay = new Map<string, number>();
    for (const r of g.rows) byDay.set(r.postedOn, (byDay.get(r.postedOn) ?? 0) + r.amountCents);
    const days = [...byDay.keys()].sort();
    if (days.length < 2) continue;

    const gaps = days.slice(1).map((d, i) => daysBetween(days[i]!, d));
    const typical = median(gaps);
    const window = WINDOWS.find(([, lo, hi]) => typical >= lo && typical <= hi);
    if (!window) continue;
    const [frequency, lo, hi] = window;
    const minCount = frequency === 'yearly' ? 2 : 3;
    if (days.length < minCount) continue;

    const timing = gaps.filter((x) => x >= lo && x <= hi).length / gaps.length;
    const amounts = days.map((d) => byDay.get(d)!);
    const typicalAmount = Math.round(median(amounts));
    const similar =
      amounts.filter((a) => Math.abs(a - typicalAmount) <= Math.abs(typicalAmount) * 0.25).length /
      amounts.length;
    if (timing < 0.75 || similar < 0.75) continue;

    const lastDate = days[days.length - 1]!;
    // Stopped? No occurrence for 1.5 periods.
    if (daysBetween(lastDate, today) > PERIOD_DAYS[frequency] * 1.5) continue;

    out.push({
      matchKey,
      name: g.name,
      amountCents: typicalAmount,
      frequency,
      lastDate,
      nextDate: nextOccurrence(lastDate, frequency, today) ?? lastDate,
      occurrences: days.length,
      confidence: Math.round(((timing + similar) / 2) * 100) / 100,
      categoryId: mostCommon(g.rows.map((r) => r.categoryId)),
      accountId: mostCommon(g.rows.map((r) => r.accountId)),
    });
  }
  return out.sort((a, b) => b.confidence - a.confidence || a.name.localeCompare(b.name));
}
