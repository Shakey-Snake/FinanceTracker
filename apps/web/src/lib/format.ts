const nzd = new Intl.NumberFormat('en-NZ', { style: 'currency', currency: 'NZD' });

export function formatCents(cents: number | null, currency = 'NZD'): string {
  if (cents === null) return '—';
  const fmt =
    currency === 'NZD' ? nzd : new Intl.NumberFormat('en-NZ', { style: 'currency', currency });
  return fmt.format(cents / 100);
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
