const nzDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Pacific/Auckland',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Calendar date (YYYY-MM-DD) in New Zealand for the given instant. */
export function nzDate(d: Date): string {
  return nzDateFormat.format(d);
}

/** Normalise any ISO-ish timestamp to canonical UTC ISO (so string comparison is valid). */
export function toIso(value: string): string {
  return new Date(value).toISOString();
}

export const DAY_MS = 24 * 60 * 60 * 1000;
