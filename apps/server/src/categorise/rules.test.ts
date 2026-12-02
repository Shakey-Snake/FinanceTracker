import { describe, expect, it } from 'vitest';
import { akahuSystemKey } from './akahu-map';
import { compileRule, compileRules, firstMatch, type RuleDef } from './rules';

const rule = (overrides: Partial<RuleDef>): RuleDef => ({
  id: 1,
  priority: 10,
  matchField: 'description',
  matchType: 'contains',
  matchValue: 'countdown',
  amountMinCents: null,
  amountMaxCents: null,
  categoryId: 100,
  isActive: true,
  ...overrides,
});

const t = (description: string, amountCents = -1000, merchant: string | null = null) => ({
  description,
  merchant,
  amountCents,
});

describe('compileRule', () => {
  it('contains: case-insensitive and whitespace-tolerant', () => {
    const r = compileRule(rule({ matchValue: 'Count  Down' }));
    expect(r.test(t('EFTPOS COUNT DOWN  PONSONBY'))).toBe(true);
    expect(r.test(t('NEW WORLD'))).toBe(false);
  });

  it('equals: whole value only', () => {
    const r = compileRule(rule({ matchType: 'equals', matchValue: 'netflix.com' }));
    expect(r.test(t('NETFLIX.COM'))).toBe(true);
    expect(r.test(t('NETFLIX.COM AMSTERDAM'))).toBe(false);
  });

  it('regex: case-insensitive', () => {
    const r = compileRule(rule({ matchType: 'regex', matchValue: '^(z|bp|mobil) ' }));
    expect(r.test(t('Z ENERGY NEWMARKET'))).toBe(true);
    expect(r.test(t('BP CONNECT'))).toBe(true);
    expect(r.test(t('AMAZON BPX'))).toBe(false);
  });

  it('invalid regex never matches instead of throwing', () => {
    const r = compileRule(rule({ matchType: 'regex', matchValue: '([' }));
    expect(r.test(t('anything'))).toBe(false);
  });

  it('merchant and any fields', () => {
    const merchant = compileRule(rule({ matchField: 'merchant', matchValue: 'countdown' }));
    expect(merchant.test(t('POS 1234', -500, 'Countdown'))).toBe(true);
    expect(merchant.test(t('COUNTDOWN', -500, null))).toBe(false);

    const any = compileRule(rule({ matchField: 'any', matchValue: 'countdown' }));
    expect(any.test(t('POS 1234', -500, 'Countdown'))).toBe(true);
    expect(any.test(t('COUNTDOWN', -500, null))).toBe(true);
  });

  it('amount range is inclusive on the signed amount', () => {
    // "spending between $10 and $50" = -5000..-1000
    const r = compileRule(rule({ amountMinCents: -5000, amountMaxCents: -1000 }));
    expect(r.test(t('countdown', -1000))).toBe(true);
    expect(r.test(t('countdown', -5000))).toBe(true);
    expect(r.test(t('countdown', -999))).toBe(false);
    expect(r.test(t('countdown', 2000))).toBe(false);
  });
});

describe('compileRules / firstMatch', () => {
  it('evaluates by priority, then id, skipping inactive rules', () => {
    const rules = compileRules([
      rule({ id: 1, priority: 20, categoryId: 1 }),
      rule({ id: 2, priority: 10, categoryId: 2, isActive: false }),
      rule({ id: 3, priority: 10, categoryId: 3 }),
      rule({ id: 4, priority: 10, categoryId: 4 }),
    ]);
    expect(rules.map((r) => r.id)).toEqual([3, 4, 1]);
    expect(firstMatch(rules, t('COUNTDOWN'))?.categoryId).toBe(3);
  });
});

describe('akahuSystemKey', () => {
  it('prefers the specific category name, then the group', () => {
    expect(akahuSystemKey('Supermarkets and grocery stores', 'Food')).toBe('food.groceries');
    expect(akahuSystemKey('Cafes and restaurants', 'Food')).toBe('food.coffee');
    expect(akahuSystemKey('Something new', 'Transport')).toBe('transport');
    expect(akahuSystemKey(null, null)).toBeNull();
    expect(akahuSystemKey('Unknown', 'Unknown group')).toBeNull();
  });
});
