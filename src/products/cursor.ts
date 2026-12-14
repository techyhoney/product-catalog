import { badRequest } from '../errors.js';
import type { Product, Sort } from './schema.js';

/**
 * Opaque keyset-pagination cursor: the sort key and id of the last row on the
 * previous page. The next page is "rows strictly after (key, id)" in sort order,
 * which stays O(limit) at any depth and doesn't skip/duplicate rows when
 * products are inserted or deleted between page fetches (unlike OFFSET).
 */
export interface Cursor {
  sort: Sort;
  key: number | string; // price_cents, or created_at as an ISO string
  id: string;
}

export function encodeCursor(sort: Sort, last: Product): string {
  const key = sort === 'newest' ? last.created_at.toISOString() : last.price_cents;
  return Buffer.from(JSON.stringify({ s: sort, k: key, i: last.id })).toString('base64url');
}

export function decodeCursor(raw: string, expectedSort: Sort): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw badRequest('Invalid cursor');
  }
  const { s, k, i } = (parsed ?? {}) as Record<string, unknown>;
  if (typeof i !== 'string' || !/^[0-9a-f-]{36}$/i.test(i)) throw badRequest('Invalid cursor');
  if (s !== expectedSort) throw badRequest('Cursor was issued for a different sort order');

  if (s === 'newest') {
    if (typeof k !== 'string' || Number.isNaN(Date.parse(k))) throw badRequest('Invalid cursor');
  } else if (typeof k !== 'number' || !Number.isInteger(k)) {
    throw badRequest('Invalid cursor');
  }
  return { sort: expectedSort, key: k, id: i };
}
