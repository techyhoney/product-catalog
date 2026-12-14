import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from '../src/products/cursor.js';
import type { Product } from '../src/products/schema.js';

const product = {
  id: '0b5f3f5e-8a52-4a52-9a3f-2f1d4b6c7e8f',
  price_cents: 1234,
  created_at: new Date('2026-01-02T03:04:05.678Z'),
} as Product;

describe('cursor', () => {
  it('round-trips for each sort', () => {
    expect(decodeCursor(encodeCursor('newest', product), 'newest')).toEqual({
      sort: 'newest',
      key: '2026-01-02T03:04:05.678Z',
      id: product.id,
    });
    expect(decodeCursor(encodeCursor('price_asc', product), 'price_asc')).toEqual({
      sort: 'price_asc',
      key: 1234,
      id: product.id,
    });
  });

  it('rejects a cursor used with a different sort', () => {
    const c = encodeCursor('price_asc', product);
    expect(() => decodeCursor(c, 'price_desc')).toThrow(/different sort/);
  });

  it.each([
    'not-base64-json',
    Buffer.from('{"s":"newest","k":"yesterday","i":"x"}').toString('base64url'),
    Buffer.from(`{"s":"price_asc","k":"1; DROP TABLE","i":"${product.id}"}`).toString('base64url'),
    Buffer.from('null').toString('base64url'),
  ])('rejects malformed cursor %s', (raw) => {
    expect(() => decodeCursor(raw, 'newest')).toThrow();
    expect(() => decodeCursor(raw, 'price_asc')).toThrow();
  });
});
