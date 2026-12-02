import type { RuleMatchField, RuleMatchType } from '@finance/shared';

export interface RuleDef {
  id: number;
  priority: number;
  matchField: RuleMatchField;
  matchType: RuleMatchType;
  matchValue: string;
  amountMinCents: number | null;
  amountMaxCents: number | null;
  categoryId: number;
  isActive: boolean;
}

export interface MatchableTransaction {
  description: string;
  merchant: string | null;
  amountCents: number;
}

export type CompiledRule = RuleDef & { test: (t: MatchableTransaction) => boolean };

/** Lowercase and collapse whitespace; bank descriptions are full of double spaces. */
export function normalise(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function compileRule(rule: RuleDef): CompiledRule {
  const textTest = compileText(rule.matchType, rule.matchValue);
  const fields = (t: MatchableTransaction): string[] => {
    switch (rule.matchField) {
      case 'description':
        return [t.description];
      case 'merchant':
        return t.merchant ? [t.merchant] : [];
      case 'any':
        return t.merchant ? [t.description, t.merchant] : [t.description];
    }
  };

  return {
    ...rule,
    test: (t) => {
      if (rule.amountMinCents !== null && t.amountCents < rule.amountMinCents) return false;
      if (rule.amountMaxCents !== null && t.amountCents > rule.amountMaxCents) return false;
      return fields(t).some(textTest);
    },
  };
}

function compileText(type: RuleMatchType, value: string): (text: string) => boolean {
  if (type === 'regex') {
    let re: RegExp;
    try {
      re = new RegExp(value, 'i');
    } catch {
      return () => false; // validated on save; never match if a bad one slips through
    }
    return (text) => re.test(text);
  }
  const needle = normalise(value);
  if (type === 'equals') return (text) => normalise(text) === needle;
  return (text) => normalise(text).includes(needle);
}

/** Active rules in evaluation order: priority ascending, then oldest first. */
export function compileRules(rules: RuleDef[]): CompiledRule[] {
  return rules
    .filter((r) => r.isActive)
    .sort((a, b) => a.priority - b.priority || a.id - b.id)
    .map(compileRule);
}

export function firstMatch(
  rules: CompiledRule[],
  t: MatchableTransaction,
): CompiledRule | undefined {
  return rules.find((r) => r.test(t));
}
