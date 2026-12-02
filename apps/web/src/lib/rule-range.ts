import { centsToDollarInput, parseDollarsToCents } from './format';

/**
 * The API stores a rule's amount bounds on the *signed* amount (spending is negative).
 * The UI instead asks "money in / out" plus a positive "$from – $to" range.
 */
export type RuleDirection = '' | 'in' | 'out';

export interface RangeInput {
  direction: RuleDirection;
  from: string;
  to: string;
}

export function toSignedRange({ direction, from, to }: RangeInput): {
  amountMinCents: number | null;
  amountMaxCents: number | null;
} {
  const a = parseDollarsToCents(from);
  const b = parseDollarsToCents(to);
  if (direction === 'out') {
    return { amountMinCents: b !== null ? -b : null, amountMaxCents: a ? -a : -1 };
  }
  if (direction === 'in') {
    return { amountMinCents: a ? a : 1, amountMaxCents: b };
  }
  return { amountMinCents: null, amountMaxCents: null };
}

export function fromSignedRange(min: number | null, max: number | null): RangeInput {
  if (max !== null && max < 0) {
    return {
      direction: 'out',
      from: max === -1 ? '' : centsToDollarInput(max),
      to: min !== null ? centsToDollarInput(min) : '',
    };
  }
  if (min !== null && min > 0) {
    return {
      direction: 'in',
      from: min === 1 ? '' : centsToDollarInput(min),
      to: max !== null ? centsToDollarInput(max) : '',
    };
  }
  return { direction: '', from: '', to: '' };
}

export function describeRange(min: number | null, max: number | null): string | null {
  const r = fromSignedRange(min, max);
  if (!r.direction) return null;
  const what = r.direction === 'out' ? 'money out' : 'money in';
  if (r.from && r.to) return `${what} $${r.from}–$${r.to}`;
  if (r.from) return `${what} ≥ $${r.from}`;
  if (r.to) return `${what} ≤ $${r.to}`;
  return what;
}
