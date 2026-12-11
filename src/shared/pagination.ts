import { z } from 'zod';

// Digits only: `1.5`, `1e2`, `+1`, ` 1`, `0x10` and an empty value are refused before conversion.
const digits = z
  .string()
  .regex(/^[0-9]{1,9}$/)
  .transform(Number);

/** Routes add their own fields with `pagedQuerySchema.extend({ ... })`. No ordering is offered. */
export const pagedQuerySchema = z.strictObject({
  page: digits.pipe(z.number().int().min(1)).default(1).describe('Page number, from 1. Default 1.'),
  pageSize: digits
    .pipe(z.number().int().min(1).max(100))
    .default(25)
    .describe('Items per page, 1 to 100. Default 25.'),
});

export function pagedResponseSchema<
  T extends z.ZodType,
  E extends z.ZodRawShape = Record<never, never>,
>(item: T, extra?: E) {
  return z.object({
    items: z.array(item),
    page: z.number().int(),
    pageSize: z.number().int(),
    totalItems: z.number().int(),
    totalPages: z.number().int(),
    ...(extra ?? ({} as E)),
  });
}

export function listResponseSchema<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item) });
}

/** `totalPages` is 0 when there are no items. */
export function pageInfo(page: number, pageSize: number, totalItems: number) {
  return { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) };
}
