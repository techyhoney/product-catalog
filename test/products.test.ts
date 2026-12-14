import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import type { Product, ProductPage } from '../src/products/schema.js';
import { freshApp, productInput, setupDb } from './helpers.js';

let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  db = await setupDb();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  app = await freshApp(db);
});
afterEach(async () => {
  await app.close();
});

async function create(overrides: Record<string, unknown> = {}): Promise<Product> {
  const res = await app.inject({ method: 'POST', url: '/products', payload: productInput(overrides) });
  expect(res.statusCode).toBe(201);
  return res.json();
}

async function list(query: string): Promise<ProductPage> {
  const res = await app.inject({ method: 'GET', url: `/products?${query}` });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

describe('POST /products', () => {
  it('creates a product with defaults, Location and ETag', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/products',
      payload: productInput({ sku: 'ABC-1', name: 'Headphones' }),
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      sku: 'ABC-1',
      name: 'Headphones',
      category: 'electronics',
      price_cents: 1999,
      currency: 'USD',
      stock: 0,
      description: '',
      attributes: {},
      version: 1,
    });
    expect(res.headers.location).toBe(`/products/${body.id}`);
    expect(res.headers.etag).toBe('"1"');
  });

  it.each([
    ['missing required fields', { name: 'x' }],
    ['negative price', productInput({ price_cents: -1 })],
    ['fractional price', productInput({ price_cents: 9.99 })],
    ['non-slug category', productInput({ category: 'Home & Garden' })],
    ['unknown field', productInput({ colour: 'red' })],
  ])('rejects %s with 400', async (_name, payload) => {
    const res = await app.inject({ method: 'POST', url: '/products', payload });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_error');
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/products',
      headers: { 'content-type': 'application/json' },
      payload: '{"sku":',
    });
    expect(res.statusCode).toBe(400);
  });

  it('returns 409 for a duplicate SKU, and allows reuse after delete', async () => {
    const first = await create({ sku: 'DUP' });
    const dup = await app.inject({ method: 'POST', url: '/products', payload: productInput({ sku: 'DUP' }) });
    expect(dup.statusCode).toBe(409);

    await app.inject({ method: 'DELETE', url: `/products/${first.id}` });
    await create({ sku: 'DUP' });
  });
});

describe('GET /products/:id', () => {
  it('returns the product with caching headers', async () => {
    const p = await create();
    const res = await app.inject({ method: 'GET', url: `/products/${p.id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(p.id);
    expect(res.headers.etag).toBe('"1"');
    expect(res.headers['cache-control']).toMatch(/max-age=\d+/);
  });

  it('returns 304 when If-None-Match matches', async () => {
    const p = await create();
    const res = await app.inject({
      method: 'GET',
      url: `/products/${p.id}`,
      headers: { 'if-none-match': '"1"' },
    });
    expect(res.statusCode).toBe(304);
    expect(res.body).toBe('');
  });

  it('returns 404 for unknown id and 400 for malformed id', async () => {
    const missing = await app.inject({ method: 'GET', url: '/products/7d1c1c7e-1111-4c2b-9a3f-000000000000' });
    expect(missing.statusCode).toBe(404);
    const bad = await app.inject({ method: 'GET', url: '/products/not-a-uuid' });
    expect(bad.statusCode).toBe(400);
  });
});

describe('PATCH /products/:id', () => {
  it('partially updates, bumps version, and invalidates the cache', async () => {
    const p = await create({ price_cents: 1000, stock: 5 });
    await app.inject({ method: 'GET', url: `/products/${p.id}` }); // warm cache

    const res = await app.inject({
      method: 'PATCH',
      url: `/products/${p.id}`,
      payload: { price_cents: 800 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ price_cents: 800, stock: 5, version: 2 });
    expect(res.headers.etag).toBe('"2"');

    const after = await app.inject({ method: 'GET', url: `/products/${p.id}` });
    expect(after.json().price_cents).toBe(800);
  });

  it('enforces optimistic concurrency via If-Match', async () => {
    const p = await create();
    const ok = await app.inject({
      method: 'PATCH',
      url: `/products/${p.id}`,
      headers: { 'if-match': '"1"' },
      payload: { name: 'first writer' },
    });
    expect(ok.statusCode).toBe(200);

    const stale = await app.inject({
      method: 'PATCH',
      url: `/products/${p.id}`,
      headers: { 'if-match': '"1"' },
      payload: { name: 'second writer' },
    });
    expect(stale.statusCode).toBe(412);

    const current = await app.inject({ method: 'GET', url: `/products/${p.id}` });
    expect(current.json().name).toBe('first writer');
  });

  it('returns 400 for an empty patch and 404 for unknown id', async () => {
    const p = await create();
    const empty = await app.inject({ method: 'PATCH', url: `/products/${p.id}`, payload: {} });
    expect(empty.statusCode).toBe(400);

    const missing = await app.inject({
      method: 'PATCH',
      url: '/products/7d1c1c7e-1111-4c2b-9a3f-000000000000',
      headers: { 'if-match': '"1"' },
      payload: { name: 'x' },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('returns 409 when changing SKU to one in use', async () => {
    await create({ sku: 'TAKEN' });
    const p = await create();
    const res = await app.inject({ method: 'PATCH', url: `/products/${p.id}`, payload: { sku: 'TAKEN' } });
    expect(res.statusCode).toBe(409);
  });
});

describe('DELETE /products/:id', () => {
  it('soft-deletes: subsequent reads and lists exclude it', async () => {
    const p = await create();
    expect((await list('')).data).toHaveLength(1); // warm list cache

    const del = await app.inject({ method: 'DELETE', url: `/products/${p.id}` });
    expect(del.statusCode).toBe(204);

    expect((await app.inject({ method: 'GET', url: `/products/${p.id}` })).statusCode).toBe(404);
    expect((await list('')).data).toHaveLength(0);
    expect((await app.inject({ method: 'DELETE', url: `/products/${p.id}` })).statusCode).toBe(404);

    const { rows } = await db.writer.query('SELECT deleted_at FROM products WHERE id = $1', [p.id]);
    expect(rows[0].deleted_at).not.toBeNull();
  });
});

describe('GET /products (list)', () => {
  it('filters by category and price range', async () => {
    await create({ category: 'books', price_cents: 500 });
    await create({ category: 'books', price_cents: 1500 });
    await create({ category: 'books', price_cents: 2500 });
    await create({ category: 'toys', price_cents: 1500 });

    const page = await list('category=books&min_price_cents=1000&max_price_cents=2500');
    expect(page.data.map((p) => p.price_cents).sort()).toEqual([1500, 2500]);
    expect(page.data.every((p) => p.category === 'books')).toBe(true);
    expect(page.next_cursor).toBeNull();
  });

  it('sees newly created products despite the list cache', async () => {
    expect((await list('category=books')).data).toHaveLength(0);
    await create({ category: 'books' });
    expect((await list('category=books')).data).toHaveLength(1);
  });

  it.each([
    'min_price_cents=500&max_price_cents=100',
    'limit=0',
    'limit=101',
    'sort=popularity',
    'cursor=garbage',
    'unknown=1',
  ])('rejects invalid query %s with 400', async (query) => {
    const res = await app.inject({ method: 'GET', url: `/products?${query}` });
    expect(res.statusCode).toBe(400);
  });

  describe('keyset pagination', () => {
    // 23 rows with deliberate ties on both price and created_at, so correctness
    // depends on the id tie-breaker.
    beforeEach(async () => {
      await db.writer.query(`
        INSERT INTO products (sku, name, category, price_cents, created_at)
        SELECT 'PG-' || g, 'P' || g, CASE WHEN g % 2 = 0 THEN 'books' ELSE 'toys' END,
               (g % 5) * 100,
               timestamptz '2026-01-01' + ((g % 4) * interval '1 hour')
        FROM generate_series(1, 23) g`);
    });

    async function walk(query: string, limit: number): Promise<Product[]> {
      const all: Product[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const qs: string = `${query}&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`;
        const page = await list(qs);
        expect(page.data.length).toBeLessThanOrEqual(limit);
        all.push(...page.data);
        cursor = page.next_cursor;
        pages += 1;
        expect(pages).toBeLessThan(50);
      } while (cursor);
      return all;
    }

    const cmp = {
      newest: (a: Product, b: Product) =>
        +new Date(b.created_at) - +new Date(a.created_at) || (b.id > a.id ? 1 : -1),
      price_asc: (a: Product, b: Product) => a.price_cents - b.price_cents || (a.id > b.id ? 1 : -1),
      price_desc: (a: Product, b: Product) => b.price_cents - a.price_cents || (b.id > a.id ? 1 : -1),
    };

    it.each(['newest', 'price_asc', 'price_desc'] as const)(
      'visits every row exactly once in %s order',
      async (sort) => {
        const rows = await walk(`sort=${sort}`, 4);
        expect(rows).toHaveLength(23);
        expect(new Set(rows.map((r) => r.id)).size).toBe(23);
        expect(rows).toEqual([...rows].sort(cmp[sort]));
      },
    );

    it('combines pagination with filters', async () => {
      const rows = await walk('sort=price_asc&category=books&min_price_cents=100', 3);
      const { rows: expected } = await db.writer.query(
        `SELECT id FROM products WHERE category = 'books' AND price_cents >= 100 ORDER BY price_cents, id`,
      );
      expect(rows.map((r) => r.id)).toEqual(expected.map((r) => r.id));
    });

    it('rejects a cursor from a different sort order', async () => {
      const page = await list('sort=price_asc&limit=2');
      const res = await app.inject({
        method: 'GET',
        url: `/products?sort=newest&cursor=${page.next_cursor}`,
      });
      expect(res.statusCode).toBe(400);
    });
  });
});

describe('admin API key', () => {
  it('protects writes but not reads when configured', async () => {
    await app.close();
    app = await freshApp(db, { adminApiKey: 'secret' });

    const denied = await app.inject({ method: 'POST', url: '/products', payload: productInput() });
    expect(denied.statusCode).toBe(401);

    const allowed = await app.inject({
      method: 'POST',
      url: '/products',
      headers: { authorization: 'Bearer secret' },
      payload: productInput(),
    });
    expect(allowed.statusCode).toBe(201);

    expect((await app.inject({ method: 'GET', url: `/products/${allowed.json().id}` })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/products' })).statusCode).toBe(200);
  });
});

describe('GET /health', () => {
  it('reports ok when the database is reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.json()).toEqual({ status: 'ok' });
  });
});
