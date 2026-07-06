import { z } from 'zod';

export const PaginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
});

export type Paginated<T> = { data: T[]; nextCursor: string | null };

/**
 * Given rows fetched with `take: limit + 1` ordered by a stable key,
 * split off the extra row and expose its id as the next cursor.
 */
export function buildPage<T extends { id: string }>(rows: T[], limit: number): Paginated<T> {
  if (rows.length > limit) {
    const page = rows.slice(0, limit);
    return { data: page, nextCursor: page[page.length - 1]!.id };
  }
  return { data: rows, nextCursor: null };
}
