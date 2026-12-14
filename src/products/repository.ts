import type pg from 'pg';
import type { Db } from '../db.js';
import { conflict } from '../errors.js';
import { decodeCursor, encodeCursor } from './cursor.js';
import type { ListQuery, Product, ProductCreate, ProductPage, ProductUpdate } from './schema.js';

const COLUMNS = `id, sku, name, description, category, price_cents, currency, stock,
                 attributes, version, created_at, updated_at`;

// Whitelist of columns PATCH may touch; keys come from the validated schema,
// but building SQL from object keys warrants an explicit allow-list anyway.
const UPDATABLE = new Set<keyof ProductUpdate>([
  'sku', 'name', 'description', 'category', 'price_cents', 'currency', 'stock', 'attributes',
]);

const ORDER_BY = {
  newest: 'created_at DESC, id DESC',
  price_asc: 'price_cents ASC, id ASC',
  price_desc: 'price_cents DESC, id DESC',
} as const;

// Row-value comparison `(a, b) < (x, y)` lines up with the composite indexes,
// so Postgres seeks straight to the cursor position.
const AFTER_CURSOR = {
  newest: '(created_at, id) < ($K::timestamptz, $I::uuid)',
  price_asc: '(price_cents, id) > ($K::bigint, $I::uuid)',
  price_desc: '(price_cents, id) < ($K::bigint, $I::uuid)',
} as const;

function mapUniqueViolation(err: unknown): never {
  if ((err as { code?: string }).code === '23505') {
    throw conflict('A product with this SKU already exists');
  }
  throw err;
}

export class ProductRepository {
  constructor(private readonly db: Db) {}

  async findById(id: string): Promise<Product | null> {
    const { rows } = await this.db.reader.query<Product>(
      `SELECT ${COLUMNS} FROM products WHERE id = $1 AND deleted_at IS NULL`,
      [id],
    );
    return rows[0] ?? null;
  }

  async list(q: ListQuery): Promise<ProductPage> {
    const where = ['deleted_at IS NULL'];
    const params: unknown[] = [];
    const bind = (v: unknown) => `$${params.push(v)}`;

    if (q.category !== undefined) where.push(`category = ${bind(q.category)}`);
    if (q.min_price_cents !== undefined) where.push(`price_cents >= ${bind(q.min_price_cents)}`);
    if (q.max_price_cents !== undefined) where.push(`price_cents <= ${bind(q.max_price_cents)}`);
    if (q.cursor !== undefined) {
      const c = decodeCursor(q.cursor, q.sort);
      where.push(AFTER_CURSOR[q.sort].replace('$K', bind(c.key)).replace('$I', bind(c.id)));
    }

    // Fetch one extra row to know whether another page exists without COUNT(*).
    const sql = `SELECT ${COLUMNS} FROM products
                 WHERE ${where.join(' AND ')}
                 ORDER BY ${ORDER_BY[q.sort]}
                 LIMIT ${bind(q.limit + 1)}`;
    const { rows } = await this.db.reader.query<Product>(sql, params);

    const hasMore = rows.length > q.limit;
    const data = hasMore ? rows.slice(0, q.limit) : rows;
    const last = data[data.length - 1];
    return { data, next_cursor: hasMore && last ? encodeCursor(q.sort, last) : null };
  }

  async create(input: ProductCreate): Promise<Product> {
    try {
      const { rows } = await this.db.writer.query<Product>(
        `INSERT INTO products (sku, name, description, category, price_cents, currency, stock, attributes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${COLUMNS}`,
        [
          input.sku, input.name, input.description, input.category,
          input.price_cents, input.currency, input.stock, input.attributes,
        ],
      );
      return rows[0]!;
    } catch (err) {
      mapUniqueViolation(err);
    }
  }

  /**
   * Returns the updated row, or null if no live row matched (missing, deleted,
   * or `expectedVersion` given and stale). Callers disambiguate via `exists`.
   */
  async update(id: string, patch: ProductUpdate, expectedVersion?: number): Promise<Product | null> {
    const params: unknown[] = [];
    const bind = (v: unknown) => `$${params.push(v)}`;

    const sets = Object.entries(patch)
      .filter(([k, v]) => UPDATABLE.has(k as keyof ProductUpdate) && v !== undefined)
      .map(([k, v]) => `${k} = ${bind(v)}`);
    sets.push('version = version + 1', 'updated_at = now()');

    let sql = `UPDATE products SET ${sets.join(', ')}
               WHERE id = ${bind(id)} AND deleted_at IS NULL`;
    if (expectedVersion !== undefined) sql += ` AND version = ${bind(expectedVersion)}`;
    sql += ` RETURNING ${COLUMNS}`;

    try {
      const { rows } = await this.db.writer.query<Product>(sql, params);
      return rows[0] ?? null;
    } catch (err) {
      mapUniqueViolation(err);
    }
  }

  /** Soft delete. Returns false if no live row matched. */
  async softDelete(id: string, expectedVersion?: number): Promise<boolean> {
    const params: unknown[] = [id];
    let sql = `UPDATE products SET deleted_at = now(), version = version + 1, updated_at = now()
               WHERE id = $1 AND deleted_at IS NULL`;
    if (expectedVersion !== undefined) sql += ` AND version = $${params.push(expectedVersion)}`;
    const res: pg.QueryResult = await this.db.writer.query(sql, params);
    return (res.rowCount ?? 0) > 0;
  }

  /** Reads from the primary: used right after a write, so a lagging replica would mislead. */
  async exists(id: string): Promise<boolean> {
    const { rowCount } = await this.db.writer.query(
      'SELECT 1 FROM products WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    return (rowCount ?? 0) > 0;
  }
}
