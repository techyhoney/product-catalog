import { z } from 'zod';

export const SORTS = ['newest', 'price_asc', 'price_desc'] as const;
export type Sort = (typeof SORTS)[number];

const category = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'must be a lowercase slug (a-z, 0-9, -), max 63 chars');

// Upper bound keeps prices well inside Number.MAX_SAFE_INTEGER.
const priceCents = z.number().int().min(0).max(100_000_000_000);

export const productCreateSchema = z.strictObject({
  sku: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).default(''),
  category,
  price_cents: priceCents,
  currency: z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code').default('USD'),
  stock: z.number().int().min(0).max(2_147_483_647).default(0),
  attributes: z.record(z.string(), z.unknown()).default({}),
});
export type ProductCreate = z.infer<typeof productCreateSchema>;

// PATCH: every field optional, no defaults (absent means "leave unchanged").
export const productUpdateSchema = z
  .strictObject({
    sku: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(200),
    description: z.string().max(5000),
    category,
    price_cents: priceCents,
    currency: z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code'),
    stock: z.number().int().min(0).max(2_147_483_647),
    attributes: z.record(z.string(), z.unknown()),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'at least one field must be provided');
export type ProductUpdate = z.infer<typeof productUpdateSchema>;

const queryInt = z.coerce.number().int().min(0).max(100_000_000_000);

export const listQuerySchema = z
  .strictObject({
    category: category.optional(),
    min_price_cents: queryInt.optional(),
    max_price_cents: queryInt.optional(),
    sort: z.enum(SORTS).default('newest'),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().max(512).optional(),
  })
  .refine(
    (q) =>
      q.min_price_cents === undefined ||
      q.max_price_cents === undefined ||
      q.min_price_cents <= q.max_price_cents,
    { message: 'min_price_cents must be <= max_price_cents', path: ['min_price_cents'] },
  );
export type ListQuery = z.infer<typeof listQuerySchema>;

export const idParamSchema = z.object({ id: z.uuid() });

export interface Product {
  id: string;
  sku: string;
  name: string;
  description: string;
  category: string;
  price_cents: number;
  currency: string;
  stock: number;
  attributes: Record<string, unknown>;
  version: number;
  created_at: Date;
  updated_at: Date;
}

export interface ProductPage {
  data: Product[];
  next_cursor: string | null;
}
