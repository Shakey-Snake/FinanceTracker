import { z } from 'zod';

export const categoryTypeSchema = z.enum(['income', 'expense', 'transfer']);
export type CategoryType = z.infer<typeof categoryTypeSchema>;

const colourSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be a hex value like #1a2b3c');

export const categorySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  parentId: z.number().int().nullable(),
  type: categoryTypeSchema,
  colour: z.string(),
  icon: z.string().nullable(),
  systemKey: z.string().nullable(),
  sortOrder: z.number().int(),
  transactionCount: z.number().int(),
  ruleCount: z.number().int(),
});
export type Category = z.infer<typeof categorySchema>;

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(60),
  parentId: z.number().int().nullable().optional(),
  type: categoryTypeSchema,
  colour: colourSchema.optional(),
  icon: z.string().max(40).nullable().optional(),
});
export type CreateCategory = z.input<typeof createCategorySchema>;

export const updateCategorySchema = createCategorySchema.partial();
export type UpdateCategory = z.input<typeof updateCategorySchema>;

export const mergeCategorySchema = z.object({ targetId: z.number().int() });
