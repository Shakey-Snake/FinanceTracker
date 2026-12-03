const nzd = new Intl.NumberFormat('en-NZ', { style: 'currency', currency: 'NZD' });

export function formatCents(cents: number | null, currency = 'NZD'): string {
  if (cents === null) return '—';
  const fmt =
    currency === 'NZD' ? nzd : new Intl.NumberFormat('en-NZ', { style: 'currency', currency });
  return fmt.format(cents / 100);
}

/** "+$3,200.00" / "−$12.50": explicit sign for transaction lists. */
export function formatSignedCents(cents: number): string {
  const abs = nzd.format(Math.abs(cents) / 100);
  return cents > 0 ? `+${abs}` : cents < 0 ? `−${abs}` : abs;
}

/** Parse a user-typed dollar amount ("12", "12.5", "$1,200.00") into cents, or null. */
export function parseDollarsToCents(input: string): number | null {
  const cleaned = input.replace(/[$,\s]/g, '');
  if (cleaned === '' || !/^\d+(\.\d{0,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

export function centsToDollarInput(cents: number | null): string {
  if (cents === null) return '';
  const abs = Math.abs(cents);
  return abs % 100 === 0 ? String(abs / 100) : (abs / 100).toFixed(2);
}

const nzDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Pacific/Auckland',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function nzToday(now = new Date()): string {
  return nzDay.format(now);
}

/** "Today", "Yesterday", "Mon 2 Dec", or "Mon 2 Dec 2024" for other years. */
export function dayLabel(isoDate: string, now = new Date()): string {
  const today = nzToday(now);
  const yesterday = nzToday(new Date(now.getTime() - 864e5));
  if (isoDate === today) return 'Today';
  if (isoDate === yesterday) return 'Yesterday';
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d, 12));
  const sameYear = isoDate.slice(0, 4) === today.slice(0, 4);
  return date.toLocaleDateString('en-NZ', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: sameYear ? undefined : 'numeric',
    timeZone: 'UTC',
  });
}

export function timeAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return 'never';
  const secs = Math.round((now - Date.parse(iso)) / 1000);
  if (secs < 60) return 'just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** "2026-12" → "December 2026" (or "December" in the current year when `short`). */
export function monthLabel(month: string, short = false): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1, 15));
  const sameYear = month.slice(0, 4) === nzToday().slice(0, 4);
  return d.toLocaleDateString('en-NZ', {
    month: 'long',
    year: short && sameYear ? undefined : 'numeric',
    timeZone: 'UTC',
  });
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function thisMonth(now = new Date()): string {
  return nzToday(now).slice(0, 7);
}

/** Short dollar labels for chart axes: "$950", "$1.2k", "$12k", "−$3.4k", "$1.1m". */
export function formatCompactCents(cents: number): string {
  const sign = cents < 0 ? '−' : '';
  const d = Math.abs(cents) / 100;
  const trim = (n: number) => n.toFixed(1).replace(/\.0$/, '');
  if (d >= 1_000_000) return `${sign}$${trim(d / 1_000_000)}m`;
  if (d >= 10_000) return `${sign}$${Math.round(d / 1000)}k`;
  if (d >= 1000) return `${sign}$${trim(d / 1000)}k`;
  return `${sign}$${Math.round(d)}`;
}

/** "12 Jan" (adds the year when it isn't this year). */
export function shortDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-NZ', {
    day: 'numeric',
    month: 'short',
    year: isoDate.slice(0, 4) === nzToday().slice(0, 4) ? undefined : '2-digit',
    timeZone: 'UTC',
  });
}
