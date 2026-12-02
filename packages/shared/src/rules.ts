import { z } from 'zod';

export const ruleMatchFieldSchema = z.enum(['description', 'merchant', 'any']);
export const ruleMatchTypeSchema = z.enum(['contains', 'equals', 'regex']);
export type RuleMatchField = z.infer<typeof ruleMatchFieldSchema>;
export type RuleMatchType = z.infer<typeof ruleMatchTypeSchema>;

const ruleFields = z.object({
  matchField: ruleMatchFieldSchema,
  matchType: ruleMatchTypeSchema,
  matchValue: z.string().trim().min(1).max(200),
  /** Bounds on the signed amount in cents (spending is negative). */
  amountMinCents: z.number().int().nullable().optional(),
  amountMaxCents: z.number().int().nullable().optional(),
  categoryId: z.number().int(),
  isActive: z.boolean().optional(),
});

function validRegex(r: { matchType: string; matchValue: string }) {
  if (r.matchType !== 'regex') return true;
  try {
    new RegExp(r.matchValue, 'i');
    return true;
  } catch {
    return false;
  }
}

function validRange(r: { amountMinCents?: number | null; amountMaxCents?: number | null }) {
  return (
    r.amountMinCents === null ||
    r.amountMinCents === undefined ||
    r.amountMaxCents === null ||
    r.amountMaxCents === undefined ||
    r.amountMinCents <= r.amountMaxCents
  );
}

export const ruleInputSchema = ruleFields
  .refine(validRegex, { message: 'Invalid regular expression', path: ['matchValue'] })
  .refine(validRange, { message: 'Minimum must not exceed maximum', path: ['amountMaxCents'] });
export type RuleInput = z.input<typeof ruleInputSchema>;

export const ruleUpdateSchema = ruleFields
  .partial()
  .refine(
    (r) =>
      r.matchType && r.matchValue
        ? validRegex({ matchType: r.matchType, matchValue: r.matchValue })
        : true,
    {
      message: 'Invalid regular expression',
      path: ['matchValue'],
    },
  )
  .refine(validRange, { message: 'Minimum must not exceed maximum', path: ['amountMaxCents'] });
export type RuleUpdate = z.input<typeof ruleUpdateSchema>;

export const ruleSchema = z.object({
  id: z.number().int(),
  priority: z.number().int(),
  matchField: ruleMatchFieldSchema,
  matchType: ruleMatchTypeSchema,
  matchValue: z.string(),
  amountMinCents: z.number().int().nullable(),
  amountMaxCents: z.number().int().nullable(),
  categoryId: z.number().int(),
  isActive: z.boolean(),
  /** Transactions currently categorised by this rule. */
  matchCount: z.number().int(),
});
export type Rule = z.infer<typeof ruleSchema>;

export const reorderRulesSchema = z.object({ ids: z.array(z.number().int()).min(1) });

export const previewTransactionSchema = z.object({
  id: z.number().int(),
  postedOn: z.string(),
  description: z.string(),
  merchant: z.string().nullable(),
  amountCents: z.number().int(),
  categoryId: z.number().int().nullable(),
  categorySource: z.enum(['manual', 'rule', 'akahu']).nullable(),
});

/** What an unsaved rule would match. */
export const rulePreviewSchema = z.object({
  matched: z.number().int(),
  /** Matches that are manually categorised and would be left alone. */
  manual: z.number().int(),
  /** Matches already in the rule's category. */
  alreadyInCategory: z.number().int(),
  sample: z.array(previewTransactionSchema),
});
export type RulePreview = z.infer<typeof rulePreviewSchema>;

export const applyRulesRequestSchema = z.object({ dryRun: z.boolean().default(true) });

export const categoryChangeSchema = previewTransactionSchema.extend({
  toCategoryId: z.number().int().nullable(),
  toSource: z.enum(['rule', 'akahu']).nullable(),
  ruleId: z.number().int().nullable(),
});
export type CategoryChange = z.infer<typeof categoryChangeSchema>;

export const applyRulesResultSchema = z.object({
  dryRun: z.boolean(),
  examined: z.number().int(),
  changed: z.number().int(),
  /** Up to 200 changes, for preview. */
  changes: z.array(categoryChangeSchema),
});
export type ApplyRulesResult = z.infer<typeof applyRulesResultSchema>;
