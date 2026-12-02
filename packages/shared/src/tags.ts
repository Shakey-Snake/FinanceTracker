import { z } from 'zod';

export const tagSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  colour: z.string(),
  transactionCount: z.number().int(),
});
export type Tag = z.infer<typeof tagSchema>;

export const createTagSchema = z.object({
  name: z.string().trim().min(1).max(40),
  colour: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be a hex value like #1a2b3c')
    .optional(),
});
export type CreateTag = z.input<typeof createTagSchema>;

export const updateTagSchema = createTagSchema.partial();
export type UpdateTag = z.input<typeof updateTagSchema>;
