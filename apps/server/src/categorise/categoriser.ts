import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import type { CategoryChange } from '@finance/shared';
import type { Db } from '../db/client';
import { categories, categoryRules, transactions } from '../db/schema';
import { akahuSystemKey } from './akahu-map';
import { compileRules, firstMatch, type CompiledRule, type RuleDef } from './rules';

export interface AutoCategory {
  categoryId: number | null;
  source: 'rule' | 'akahu' | null;
  ruleId: number | null;
}

interface CandidateRow {
  id: number;
  postedOn: string;
  description: string;
  merchant: string | null;
  amountCents: number;
  akahuCategory: string | null;
  akahuCategoryGroup: string | null;
  categoryId: number | null;
  categorySource: 'manual' | 'rule' | 'akahu' | null;
  categoryRuleId: number | null;
}

/** Snapshot of the current rules + category keys, reusable for many transactions. */
export class Categoriser {
  constructor(
    private readonly rules: CompiledRule[],
    private readonly keyToId: Map<string, number>,
  ) {}

  static load(db: Db): Categoriser {
    const rules = db.select().from(categoryRules).all() as RuleDef[];
    const keys = db
      .select({ id: categories.id, key: categories.systemKey })
      .from(categories)
      .where(isNotNull(categories.systemKey))
      .all();
    return new Categoriser(compileRules(rules), new Map(keys.map((k) => [k.key!, k.id])));
  }

  categorise(t: {
    description: string;
    merchant: string | null;
    amountCents: number;
    akahuCategory: string | null;
    akahuCategoryGroup: string | null;
  }): AutoCategory {
    const rule = firstMatch(this.rules, t);
    if (rule) return { categoryId: rule.categoryId, source: 'rule', ruleId: rule.id };

    const key = akahuSystemKey(t.akahuCategory, t.akahuCategoryGroup);
    const id = key ? this.keyToId.get(key) : undefined;
    if (id !== undefined) return { categoryId: id, source: 'akahu', ruleId: null };

    return { categoryId: null, source: null, ruleId: null };
  }
}

const candidateColumns = {
  id: transactions.id,
  postedOn: transactions.postedOn,
  description: transactions.description,
  merchant: transactions.merchant,
  amountCents: transactions.amountCents,
  akahuCategory: transactions.akahuCategory,
  akahuCategoryGroup: transactions.akahuCategoryGroup,
  categoryId: transactions.categoryId,
  categorySource: transactions.categorySource,
  categoryRuleId: transactions.categoryRuleId,
};

const notManual = or(
  isNull(transactions.categorySource),
  ne(transactions.categorySource, 'manual'),
);

export interface RecategoriseOptions {
  /** Restrict to these transactions (e.g. the ones a sync just touched). */
  ids?: number[];
  dryRun?: boolean;
  /** Max changes to return in the result (all are applied regardless). */
  sampleLimit?: number;
}

export interface RecategoriseResult {
  examined: number;
  changed: number;
  changes: CategoryChange[];
}

/**
 * Re-runs automatic categorisation (rules, then Akahu mapping) over non-manual
 * transactions and writes the differences. Manual categories are never touched.
 */
export function recategorise(db: Db, opts: RecategoriseOptions = {}): RecategoriseResult {
  const categoriser = Categoriser.load(db);
  const sampleLimit = opts.sampleLimit ?? 200;

  let rows: CandidateRow[];
  if (opts.ids) {
    rows = [];
    for (let i = 0; i < opts.ids.length; i += 500) {
      const chunk = opts.ids.slice(i, i + 500);
      rows.push(
        ...db
          .select(candidateColumns)
          .from(transactions)
          .where(and(notManual, inArray(transactions.id, chunk)))
          .all(),
      );
    }
  } else {
    rows = db
      .select(candidateColumns)
      .from(transactions)
      .where(notManual)
      .orderBy(desc(transactions.date), asc(transactions.id))
      .all();
  }

  const changes: CategoryChange[] = [];
  let changed = 0;
  const apply = (row: CandidateRow, next: AutoCategory) => {
    if (opts.dryRun) return;
    db.update(transactions)
      .set({
        categoryId: next.categoryId,
        categorySource: next.source,
        categoryRuleId: next.ruleId,
      })
      .where(eq(transactions.id, row.id))
      .run();
  };

  for (const row of rows) {
    const next = categoriser.categorise(row);
    if (
      next.categoryId === row.categoryId &&
      next.source === row.categorySource &&
      next.ruleId === row.categoryRuleId
    ) {
      continue;
    }
    apply(row, next);
    // Only count/report changes the user would notice (a different category), not
    // bookkeeping such as which rule produced the same category.
    if (next.categoryId === row.categoryId) continue;
    changed++;
    if (changes.length < sampleLimit) {
      changes.push({
        id: row.id,
        postedOn: row.postedOn,
        description: row.description,
        merchant: row.merchant,
        amountCents: row.amountCents,
        categoryId: row.categoryId,
        categorySource: row.categorySource,
        toCategoryId: next.categoryId,
        toSource: next.source,
        ruleId: next.ruleId,
      });
    }
  }

  return { examined: rows.length, changed, changes };
}
